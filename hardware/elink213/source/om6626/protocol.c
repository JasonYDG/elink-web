#include "port.h"
#include <string.h>

enum { ERR_PARAM = 1, ERR_BUSY = 2, ERR_VOLTAGE = 3, ERR_PANEL = 4 };

static uint8_t frames[2][EL_FRAME_BYTES]
    __attribute__((section(".ram_data_nonret_noninit"), aligned(4)));
static struct {
    uint16_t generation, transfer, received, checksum, expected;
    uint8_t mac[6], front, mode, pending, error, full_every, minutes, zone, summer, english;
    bool active, uploading, initialized, home, api;
    uint32_t last_period, startup;
} state;
static uint8_t response[128];
static size_t response_length;
static uint32_t current_ms;

static unsigned get16(const uint8_t *p) { return p[0] | ((unsigned)p[1] << 8); }
static void put16(uint8_t *p, unsigned value) { p[0] = value; p[1] = value >> 8; }
static uint8_t *next_frame(void) { return frames[state.front ^ 1]; }

void elink_init(const uint8_t mac[6])
{
    state.mode = EL_HOME;
    state.minutes = 5;
    state.full_every = 60;
    state.home = true;
    memcpy(state.mac, mac, sizeof(state.mac));
    el_blank(frames[0]);
}

static uint32_t local_time(void)
{
    uint32_t seconds = board_clock();
    if (!state.initialized || seconds < 1577836800u || seconds >= 2587680000u)
        return 0;
    if (state.zone) {
        ElDate d;
        el_date(seconds, &d);
        d.month = 3;
        d.day = 31;
        d.hour = 1;
        d.minute = d.second = 0;
        uint32_t march = el_epoch(&d);
        d.month = 10;
        uint32_t october = el_epoch(&d);
        march -= ((march / 86400u + 4) % 7) * 86400u;
        october -= ((october / 86400u + 4) % 7) * 86400u;
        state.summer = seconds >= march && seconds < october;
        seconds += state.summer ? 7200 : 3600;
        if (seconds >= 2587680000u)
            return 0;
    }
    return seconds;
}

static void start_frame(unsigned mode)
{
    state.pending = mode;
    state.active = true;
    state.uploading = false;
    state.error = 0;
    state.home = false;
    uint32_t now = local_time();
    state.last_period = mode == EL_CLOCK ? now / (state.minutes * 60u) : now / 86400u;
    panel_start(next_frame(), current_ms);
}

static bool select_render(unsigned mode, bool received_photo)
{
    if (state.active) {
        state.error = ERR_BUSY;
        return false;
    }
    if (board_battery() < 2800) {
        state.error = ERR_VOLTAGE;
        return false;
    }
    uint32_t seconds = local_time();
    ElDate date;
    if (mode != EL_HOME && mode != EL_API && !seconds) {
        state.error = ERR_PARAM;
        return false;
    }
    if (seconds)
        el_date(seconds, &date);
    if (!received_photo &&
        (mode == EL_PHOTO_CALENDAR || mode == EL_EN_PHOTO_CALENDAR))
        memcpy(next_frame(), frames[state.front], EL_FRAME_BYTES);
    el_render(next_frame(), mode, mode != EL_API && seconds ? &date : NULL,
              state.mac, board_battery(), state.english);
    start_frame(mode);
    return true;
}

void elink_poll(uint32_t now)
{
    current_ms = now;
    if (state.active) {
        int result = panel_poll(now);
        if (!result)
            return;
        state.active = false;
        if (result > 0) {
            state.front ^= 1;
            state.mode = state.pending;
            state.generation++;
            state.error = 0;
        } else {
            state.last_period = UINT32_MAX;
            state.error = ERR_PANEL;
        }
        return;
    }
    if (state.home && !state.uploading && now >= 1500 && now - state.startup >= 1000) {
        state.startup = now;
        if (board_battery() >= 2800)
            select_render(EL_HOME, false);
    }
    uint32_t seconds = local_time();
    if (!seconds || state.uploading || state.error)
        return;
    unsigned mode = state.mode;
    if (mode == EL_CLOCK || mode == EL_CALENDAR || mode == EL_EN_CALENDAR ||
        mode == EL_PHOTO_CALENDAR || mode == EL_EN_PHOTO_CALENDAR) {
        uint32_t period = mode == EL_CLOCK ? seconds / (state.minutes * 60u) : seconds / 86400u;
        if (period != state.last_period && board_battery() >= 2800)
            select_render(mode, false);
    }
}

bool elink_panel_active(void) { return state.active; }

void elink_disconnect(void)
{
    if (state.uploading) {
        state.uploading = false;
        state.transfer = state.received = state.checksum = 0;
    }
    state.error = 0;
    response_length = 0;
}

static void status(void)
{
    memset(response, 0, 32);
    memcpy(response, "ELK1", 4);
    response[4] = 1;
    response[5] = 0; /* SSD1680 OTP full waveform */
    response[6] = state.full_every;
    response[7] = state.uploading ? EL_RECEIVING : (state.active ? state.pending : state.mode) & 31;
    response[8] = state.active;
    response[9] = state.error;
    put16(response + 10, state.received);
    put16(response + 12, state.transfer);
    put16(response + 14, state.checksum);
    put16(response + 16, state.expected);
    put16(response + 18, state.generation);
    response[22] = 1;
    response[24] = state.minutes;
    response[25] = 0xe0 | (state.english ? 16 : 0);
    bool valid = local_time() != 0;
    response[27] = 0x10 | ((state.active ? state.pending : state.mode) == EL_API && !state.uploading ? 8 : 0) |
        (state.summer ? 4 : 0) | (state.zone ? 2 : 0) | valid;
    memcpy(response + 28, "zk21", 4);
    response_length = 32;
}

size_t elink_reply(const uint8_t **bytes)
{
    if (!response_length)
        status();
    *bytes = response;
    return response_length;
}

static bool frame_complete(void)
{
    return state.uploading && state.received == EL_FRAME_BYTES && state.checksum == state.expected;
}

static bool select_view(unsigned view)
{
    unsigned mode;
    switch (view) {
    case 0: mode = EL_CLOCK; break;
    case 1: mode = EL_CALENDAR; break;
    case 2: mode = EL_HOME; break;
    case 3: mode = EL_PHOTO_CALENDAR; break;
    case 12: mode = EL_API; break;
    case 13: mode = EL_EN_CALENDAR; break;
    case 14: mode = EL_EN_PHOTO_CALENDAR; break;
    default: return false;
    }
    bool photo = view == 3 || view == 14;
    if (photo && !frame_complete())
        return false;
    return select_render(mode, photo);
}

static bool sync_clock(const uint8_t *p)
{
    ElDate date = {.year = get16(p + 1), .month = p[3] + 1, .day = p[4],
        .hour = p[5], .minute = p[6], .second = p[7], .weekday = p[8]};
    uint32_t seconds = el_epoch(&date);
    if (!seconds || !board_clock_set(seconds - (state.zone ? state.summer ? 7200u : 3600u : 0)))
        return false;
    state.initialized = true;
    state.last_period = state.mode == EL_CLOCK ? seconds / (state.minutes * 60u) : seconds / 86400u;
    if (p[0] == 0x91 && !state.active &&
        (state.mode == EL_CLOCK || state.mode == EL_CALENDAR || state.mode == EL_EN_CALENDAR))
        select_render(state.mode, false);
    return true;
}

bool elink_command(const uint8_t *p, size_t n)
{
    if (!n || n > 131)
        return false;
    if (p[0] == 0x93) {
        if (n != 1)
            return false;
        status();
        return true;
    }
    if (p[0] == 0x9d && n == 1) {
        static const uint8_t caps[] = {'E','L','U','I',1,0x75,0,0};
        memcpy(response, caps, sizeof(caps));
        response_length = sizeof(caps);
        return true;
    }
    state.error = 0;
    if (state.active) {
        state.error = ERR_BUSY;
        return true;
    }
    unsigned offset;
    switch (p[0]) {
    case 0x91:
    case 0x9e:
        if (n == 12 && sync_clock(p))
            return true;
        break;
    case 0x94:
        if (n == 3 && p[1] == 0 && p[2] >= 1 && p[2] <= 60) {
            state.full_every = p[2];
            return true;
        }
        break;
    case 0x95:
        if (n == 5 || (n == 6 && p[5] == 0)) {
            state.uploading = true;
            state.api = state.mode == EL_API || n == 6;
            state.transfer = get16(p + 1);
            state.expected = get16(p + 3);
            state.checksum = state.received = 0;
            return true;
        }
        break;
    case 0x96:
        if (n < 4 || !state.uploading)
            break;
        offset = get16(p + 1);
        if (offset != state.received || n - 3 > (size_t)EL_FRAME_BYTES - state.received)
            break;
        memcpy(next_frame() + offset, p + 3, n - 3);
        for (size_t i = 3; i < n; i++)
            state.checksum += p[i];
        state.received += n - 3;
        return true;
    case 0x97:
        if (n != 3 || get16(p + 1) != state.transfer || !frame_complete())
            break;
        if (board_battery() < 2800)
            state.error = ERR_VOLTAGE;
        else
            start_frame(state.api ? EL_API : EL_IMAGE);
        return true;
    case 0x99:
        if (n == 4 && p[1] >= 5 && p[1] <= 60 && p[2] == 1 && p[3] == 0) {
            state.minutes = p[1];
            return true;
        }
        break;
    case 0x9a:
        if (n != 3)
            break;
        offset = get16(p + 1);
        if (offset >= EL_FRAME_BYTES)
            break;
        memset(response, 0, sizeof(response));
        size_t remain = EL_FRAME_BYTES - offset;
        memcpy(response, frames[state.front] + offset, remain < sizeof(response) ? remain : sizeof(response));
        response_length = sizeof(response);
        return true;
    case 0x9c:
        if (n == 2 && (select_view(p[1]) || state.error))
            return true;
        break;
    case 0x9f:
        if ((n == 3 || (n == 4 && p[3] == 1)) && p[1] <= 1 && p[2] <= p[1]) {
            state.zone = p[1];
            state.summer = p[2];
            state.english = n == 4 || p[1];
            return true;
        }
        break;
    default:
        break;
    }
    state.error = ERR_PARAM;
    return true;
}
