#include "product_platform.h"
#include "pixel_assets.h"
#include "flash_io.h"
#include "om_driver.h"
#include <string.h>

enum {
    STORAGE_BASE = 0x82000, REMINDER_END = 0x92000, STORAGE_END = 0xB1000,
    STORAGE_MARKER = 0xB0000, SECTOR = 4096
};
static const u8 storage_owner[] = {'E','L','2','1','S','T','O','1'};
static u8 storage_state;
static bool storage_error;
static u8 frames[2][EL_FRAME_BYTES]
    __attribute__((section(".ram_data_nonret_noninit"), aligned(4)));
volatile u8 S[32] __attribute__((aligned(4)));
volatile u32 E[16], G[16];
volatile struct Ui product_ui_state;
u8 *BW, *RR;
static u8 front, display_mode, mac[6];
static u32 now, minute = UINT32_MAX, last_report;
static bool wave, splash;
#ifdef EL_ZKC21B
void product_clock_battery_hold(bool same_clock) { (void)same_clock; }
unsigned product_display_battery(void) { return product_battery_percent(); }
#elif defined(EL_CLOCK_PARTIAL_TEST)
static bool partial_failed, clock_trial_wave, clock_reference_valid;
static bool use_clock_percent;
static u8 clock_percent, last_clock_wave;

/* Keep the displayed label from the committed base across minute-only updates.
   The ADC and waveform voltage guards always use the current measurement. */
void product_clock_battery_hold(bool same_clock)
{
    use_clock_percent = S[7]==EL_CLOCK && S[5]==2 && same_clock && clock_reference_valid &&
                        U->count < 5 && U->count+1 < S[6];
}

unsigned product_display_battery(void)
{
    if (use_clock_percent) {
        use_clock_percent = false;
        return clock_percent;
    }
    unsigned percent = product_battery_percent();
    if (S[7]==EL_CLOCK)
        clock_percent = percent;
    return percent;
}
#endif
static u8 reply[128];
static size_t reply_length;
static struct { u32 deadline; void (*run)(unsigned); } timers[2];

static unsigned u16_read(const volatile u8 *p) { return p[0] | ((unsigned)p[1] << 8); }
static void u16_write(volatile u8 *p, unsigned value) { p[0] = value; p[1] = value >> 8; }
bool product_storage_available(bool claim)
{
    if (!storage_state) {
        if (product_flash_layout(STORAGE_BASE, STORAGE_END, 0) != OTA_OK) {
            storage_state = 3;
            return false;
        }
        u8 owner[sizeof(storage_owner)];
        el213_sf_read(STORAGE_MARKER, owner, sizeof(owner));
        storage_state = !memcmp(owner, storage_owner, sizeof(owner)) ? 2 :
                        product_flash_blank(STORAGE_BASE, STORAGE_END) ? 1 : 3;
    }
    if (claim && storage_state == 1 && board_battery() >= 2800) {
        u8 owner[sizeof(storage_owner)];
        el213_sf_write(STORAGE_MARKER, storage_owner, sizeof(storage_owner));
        el213_sf_read(STORAGE_MARKER, owner, sizeof(owner));
        storage_state = memcmp(owner, storage_owner, sizeof(owner)) ? 3 : 2;
    }
    return storage_state == 2 || (!claim && storage_state == 1);
}

static bool storage_translate(u32 *address, size_t bytes)
{
    u32 a = *address;
    if (a == 0x7fffc && bytes == 4) {
        *address = STORAGE_END - 4;
        return true;
    }
    if (a >= 0x26000 && a < 0x36000 && bytes <= 0x36000 - a) {
        *address = STORAGE_BASE + a - 0x26000;
        return true;
    }
    if (a >= 0x40000 && a < 0x5e000 && bytes <= 0x5e000 - a) {
        *address = REMINDER_END + a - 0x40000;
        return true;
    }
    return false;
}

unsigned product_storage_id(void) { return product_storage_available(false) ? 0xa112 : 0; }

unsigned product_storage_read(u32 address, unsigned length, void *out)
{
    if (!storage_translate(&address, length) || !product_storage_available(false)) {
        memset(out, 255, length);
        return 0;
    }
    el213_sf_read(address, out, length);
    return length;
}

void product_storage_write(u32 address, const void *bytes, unsigned length)
{
    if (!length || !storage_translate(&address, length) || storage_state != 2 ||
        board_battery() < 2800 || length > 256 - address % 256) {
        storage_error = true;
        return;
    }
    el213_sf_write(address, bytes, length);
    u8 checked[256];
    el213_sf_read(address, checked, length);
    storage_error |= memcmp(checked, bytes, length) != 0;
    drv_wdt_keep_alive();
}

void product_storage_erase(u32 address, unsigned bytes)
{
    if (!bytes || !storage_translate(&address, bytes) || (address | bytes) % SECTOR ||
        storage_state != 2 || board_battery() < 2800) {
        storage_error = true;
        return;
    }
    for (; bytes; bytes -= SECTOR, address += SECTOR) {
        drv_sfs_erase(address, SECTOR);
        drv_wdt_keep_alive();
    }
}

unsigned product_timer(unsigned ticks, void (*callback)(unsigned))
{
    for (unsigned i = 0; i < 2; i++)
        if (!timers[i].run) {
            timers[i].deadline = now + ticks * 10u;
            timers[i].run = callback;
            return i + 1;
        }
    return 0;
}

void product_timer_cancel(unsigned id)
{
    if (id && id <= 2)
        timers[id - 1].run = NULL;
}

static u8 *back(void) { return frames[front ^ 1]; }
static void set_back(void) { BW = back(); RR = BW + EL_PLANE_BYTES; }

void product_publish(const u8 *data, unsigned length)
{
    if (length <= sizeof(reply)) {
        memcpy(reply, data, length);
        reply_length = length;
    }
}

void product_prepare_render(void) { }

void product_refresh_start(void)
{
    if (board_battery() < 2800) {
        S[9] = 4;
        S[8] = 0;
        product_finish(0);
        S[7] = display_mode;
        return;
    }
#ifdef EL_ZKC21B
    U->partial=0;
    bool clean=false; /* The native four-colour OTP waveform cleans and writes in one pass. */
#else
#ifdef EL_CLOCK_PARTIAL_TEST
    if (!clock_reference_valid || partial_failed || U->count >= 5)
        U->partial = 0;
    clock_reference_valid = false;
#endif
    /* The original renderer uses valid=2 for the white pass before the final frame. */
    bool clean = !U->partial && (U->count || U->valid == 3 ||
                 (!U->pending && U->valid && U->view == EL_CLOCK));
#endif
    if (!U->pending) {
        U->valid = U->partial = U->count = S[20] = 0;
    }
    if (clean)
        U->valid = 2;
    S[26] = 0;
    S[8] = wave = true;
    S[9] = 0;
    panel_start(clean ? NULL : BW, now);
#if defined(EL_CLOCK_PARTIAL_TEST) && !defined(EL_ZKC21B)
    clock_trial_wave = !clean && U->pending && S[7] == EL_CLOCK && S[5] == 2;
    if (clock_trial_wave)
        panel_clock_reference(U->partial ? frames[front] : NULL);
#endif
}

void product_frame_refresh(void)
{
    U->partial = 0;
    product_refresh_start();
}

static void display_home(void)
{
    product_boot_pixels();
    product_boot_battery();
    char address[20];
    FORMAT(address, "%02X:%02X:%02X:%02X:%02X:%02X", mac[5],mac[4],mac[3],mac[2],mac[1],mac[0]);
    product_ink(SMALL, 20, 87, address, 0);
    S[7] = EL_HOME;
    product_frame_refresh();
}

static void update_clock_fields(u32 epoch)
{
    if (!(S[27] & 1) || epoch < 1577836800u || epoch >= 2587680000u)
        return;
    ElDate d;
    el_date(epoch, &d);
    G[2] = d.year; G[3] = d.weekday;
    E[7] = d.month-1; E[8] = d.day-1; E[9] = d.hour; E[10] = d.minute;
    u32 day = epoch / 86400;
    u32 cur_day = LUNAR_START_DAY;
    unsigned cur_year = LUNAR_START_YEAR, cur_month = LUNAR_START_MONTH;
    for (unsigned i = 0; i < LUNAR_STEP_COUNT; i++) {
        u32 next_day = cur_day + 29u + ((lunar_bits[i >> 3] >> (i & 7)) & 1u);
        if (next_day > day)
            break;
        cur_day = next_day;
        if (cur_month & 128u) {
            unsigned m = (cur_month & 127u) + 1u;
            if (m == 12u) { cur_year++; m = 0; }
            cur_month = m;
        } else if (lunar_leaps[cur_year - LUNAR_START_YEAR] == cur_month + 1u) {
            cur_month |= 128u;
        } else {
            unsigned m = cur_month + 1u;
            if (m == 12u) { cur_year++; m = 0; }
            cur_month = m;
        }
    }
    G[4] = cur_year + 12u - 2020u;
    G[5] = cur_month;
    G[6] = day - cur_day;
}

static u32 local_clock(u32 epoch)
{
    if (!(S[27] & 2) || epoch < 1577836800u || epoch >= 2587680000u)
        return epoch;
    ElDate d;
    el_date(epoch, &d);
    d.month = 3; d.day = 31; d.hour = 1; d.minute = d.second = 0;
    u32 march = el_epoch(&d);
    d.month = 10;
    u32 october = el_epoch(&d);
    march -= (march/86400u + 4) % 7 * 86400u;
    october -= (october/86400u + 4) % 7 * 86400u;
    bool summer = epoch >= march && epoch < october;
    S[27] = (S[27]&~4) | (summer ? 4 : 0);
    return epoch + (summer ? 7200 : 3600);
}

void elink_init(const u8 device_mac[6])
{
    product_assets_init();
    memcpy(mac, device_mac, 6);
    memcpy((void *)S,"ELK1",4);
    memcpy((void *)(S+28),product_identity+12,4);
    S[4]=1; S[6]=10; S[7]=display_mode=EL_HOME; S[22]=1; S[24]=5;
#if defined(EL_CLOCK_PARTIAL_TEST) && !defined(EL_ZKC21B)
    S[5]=2; S[6]=6; S[24]=1;
#endif
    memset(frames[0],255,EL_PLANE_BYTES);
    memset(frames[0]+EL_PLANE_BYTES,0,EL_PLANE_BYTES);
    set_back();
    product_album_init();
    splash=true;
}

void elink_poll(u32 tick)
{
    now = tick;
    product_update_poll(tick);
    if(product_ota_busy)return;
    for (unsigned i=0;i<2;i++)
        if (timers[i].run && (i32)(now - timers[i].deadline) >= 0) {
            void (*callback)(unsigned) = timers[i].run;
            timers[i].run = NULL;
            callback(i+1);
        }
    if (wave) {
        int result=panel_poll(now);
        if (!result)
            return;
        wave=false;
        S[8]=0;
        if (result > 0) {
            S[9]=0;
#if defined(EL_CLOCK_PARTIAL_TEST) && !defined(EL_ZKC21B)
            clock_reference_valid = clock_trial_wave;
            if (S[7]==EL_CLOCK && U->valid!=2) {
                last_clock_wave = U->partial ? 2 : partial_failed ? 3 : 1;
                partial_failed = false;
            }
#endif
            if (product_finish(0))
                return;
            display_mode=S[7];
            front ^= 1;
            u16_write(S+18,u16_read(S+18)+1);
        } else {
#if defined(EL_CLOCK_PARTIAL_TEST) && !defined(EL_ZKC21B)
            if (clock_trial_wave && U->partial && result == -1) {
                partial_failed = true;
                U->valid = 3;
                U->partial = 0;
                product_refresh_start();
                return;
            }
#endif
            S[9]=4;
            product_finish(0);
        }
        S[7]=display_mode;
        set_back();
        if (display_mode==6||display_mode==8||display_mode==18||display_mode==19)
            memcpy(BW,frames[front],EL_FRAME_BYTES);
        return;
    }
    if (!S[8] && splash && now>=1500 && now-last_report>=1000 && (S[7]&31)!=1) {
        last_report=now;
        if (board_battery()>=2800) {
            splash=false;
            display_home();
            return;
        }
    }
    u32 date=local_clock(board_clock());
    u32 current_minute=S[27]&1 ? date/60u : now/60000u;
    if (!splash && minute!=current_minute) {
        minute=current_minute;
        update_clock_fields(date);
        product_minute_tick();
        product_clock(0);
    }
}

bool elink_panel_active(void) { return wave; }
void elink_disconnect(void)
{
    product_update_disconnect();
    if (!S[8] && (S[7]&31)==1)
        S[7]=display_mode;
    reply_length=0;
}

static void send_status(void)
{
    u8 status[32];
    memcpy(status,(const void *)S,32);
    status[7]&=31;
#ifdef EL_ZKC21B
    status[25]=(status[25]&0xf0)|0xe5;
#else
    status[25]|=0xe1;
#endif
#if defined(EL_CLOCK_PARTIAL_TEST) && !defined(EL_ZKC21B)
    status[23] = 0x80 | last_clock_wave;
#endif
    status[27]|=0xf0 | (S[7]>=32 ? 8 : 0);
    product_publish(status,32);
}

size_t elink_reply(const u8 **bytes)
{
    if (!reply_length)
        send_status();
    *bytes=reply;
    return reply_length;
}

static bool sync(const u8 *p)
{
    if (!product_sync_valid(p))
        return false;
    u32 epoch=el_epoch(&(ElDate){.year=u16_read(p+1), .month=p[3]+1, .day=p[4],
        .hour=p[5], .minute=p[6], .second=p[7]});
    if (!epoch || !board_clock_set(epoch - (S[27]&2 ? (S[27]&4 ? 7200u : 3600u) : 0)))
        return false;
    S[27]|=1;
    update_clock_fields(epoch);
    unsigned mode=S[7];
    bool timed=(mode>=9 && mode<=25) || mode==EL_API;
    if (!timed && (p[0]==0x9e || mode!=EL_CALENDAR))
        S[7]=p[0]==0x9e ? EL_IMAGE : EL_CLOCK;
    if (p[0]==0x91)
        product_clock(128);
    return true;
}

bool elink_command(const u8 *p, size_t n)
{
    if (!n)
        return false;
    if(p[0]==0xcd&&n<=134){product_update_command(p,n,now);return true;}
    if(n>131)return false;
    unsigned op=p[0], mode=S[7];
    if (op==0x93 && n==1) {
        send_status();
        return true;
    }
    if (op==0x9d && n==1) {
        const u8 caps[]={'E','L','U','I',1,
#if defined(EL_CLOCK_PARTIAL_TEST) && !defined(EL_ZKC21B)
            0xf7,
#else
            0xf5,
#endif
            63,0};
        product_publish(caps,sizeof(caps));
        return true;
    }
    if (S[8] || product_ota_busy) {
        S[9]=2;
        return true;
    }
    S[9]=0;
    if (op==0x9f || (op>=0xb0&&op<=0xbd)) {
        u8 message[137]={0};
        memcpy(message+6,p,n);
        storage_error=false;
        unsigned result=product_control(message,n);
        S[9]=storage_error?5:result;
        return true;
    }
    switch (op) {
    case 0x91:
    case 0x9e:
        if ((mode&31)==EL_RECEIVING) {S[9]=2;return true;}
        if (n==12 && sync(p))return true;
        break;
    case 0x94:
#if defined(EL_CLOCK_PARTIAL_TEST) && !defined(EL_ZKC21B)
        if (n==3 && (p[1]==0 || p[1]==2) && p[2]>=1 && p[2]<=60) {
            if (S[5]!=p[1]) U->valid=0;
            S[5]=p[1]; S[6]=p[2]; return true;
        }
#else
        if (n==3 && p[1]==0 && p[2]>=1 && p[2]<=60) {S[6]=p[2];S[20]=0;return true;}
#endif
        break;
    case 0x95:
        if (n==5 || (n==6 && p[5]==0)) {
            S[7]=(n==5 ? mode&32 : 0) | 1;
            u16_write(S+10,0);u16_write(S+12,u16_read(p+1));u16_write(S+14,0);
            u16_write(S+16,u16_read(p+3));S[26]=0;
            return true;
        }
        break;
    case 0x96:
        if (n>=4 && (mode&31)==1) {
            unsigned offset=u16_read(p+1), bytes=n-3;
            if (offset!=u16_read(S+10) || offset+bytes>EL_FRAME_BYTES)break;
            unsigned sum=u16_read(S+14);
            for (unsigned i=0;i<bytes;i++) {
                BW[offset+i]=p[3+i];
                sum+=p[3+i];
            }
            u16_write(S+14,sum);u16_write(S+10,offset+bytes);
            return true;
        }
        break;
    case 0x97:
        if (n==3 && (mode&31)==1 && u16_read(S+12)==u16_read(p+1) &&
            u16_read(S+10)==EL_FRAME_BYTES && u16_read(S+14)==u16_read(S+16)) {
            S[7]=(mode&32)|2;
            product_frame_refresh();
            return true;
        }
        break;
    case 0x98:
        if (n==1) {S[9]=product_view(0);return true;}
        break;
    case 0x99:
        if (n==4 && p[1]>=1 && p[1]<=60 && p[2]==1 && !p[3]) {S[24]=p[1];return true;}
        break;
    case 0x9a:
        if (n==3 && u16_read(p+1)<EL_FRAME_BYTES) {
            unsigned offset=u16_read(p+1), remaining=EL_FRAME_BYTES-offset;
            memset(reply,0,sizeof(reply));
            memcpy(reply,frames[front]+offset,remaining<128?remaining:128);
            reply_length=128;
            return true;
        }
        break;
    case 0x9c:
        if (n==2) {
            if (p[1]==2 && (mode&31)==EL_RECEIVING) {S[9]=2;return true;}
            splash=false;
            if (p[1]==2)display_home();
            else S[9]=product_view(p[1]);
            return true;
        }
        break;
    default:
        break;
    }
    S[9]=1;
    return true;
}
