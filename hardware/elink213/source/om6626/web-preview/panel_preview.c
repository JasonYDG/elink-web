/* Build the same layout and glyph routines as the ZKC21V/ELINK213 application. */
#include <string.h>
#include "product_ui.c"

void *memset(void *dst, int value, size_t n) {
    unsigned char *p=dst;
    for (size_t i=0; i<n; ++i) p[i]=(unsigned char)value;
    return dst;
}
void *memcpy(void *dst, const void *src, size_t n) {
    unsigned char *p=dst;
    const unsigned char *q=src;
    for (size_t i=0; i<n; ++i) p[i]=q[i];
    return dst;
}

static u8 frame[EL_FRAME_BYTES];
u8 *BW=frame, *RR=frame+EL_PLANE_BYTES;
volatile u8 S[32];
volatile u32 E[16], G[16];
volatile struct Ui product_ui_state;
static u16 voltage;

u16 board_battery(void) { return voltage; }
u16 board_display_battery(void) { return voltage; }
unsigned product_display_battery(void) { return product_battery_percent(); }

/* Fields use the same zero/one based conventions as ELinkProtocol.sync. */
const u8 *render_preview(unsigned mode, unsigned english, unsigned year, unsigned month,
                         unsigned day, unsigned weekday, unsigned hour, unsigned minute,
                         unsigned lunar_year, unsigned lunar_month, unsigned lunar_day,
                         unsigned millivolts)
{
    static bool ready;
    if (!ready) {
        product_assets_init();
        ready=true;
    }
    voltage=millivolts;
    G[2]=year; G[3]=weekday; G[4]=lunar_year+12; G[5]=lunar_month; G[6]=lunar_day-1;
    E[7]=month-1; E[8]=day-1; E[9]=hour; E[10]=minute;
    S[7]=mode; S[25]=english; U->pending=minute+1;
    memset(BW,255,EL_PLANE_BYTES);
    memset(RR,0,EL_PLANE_BYTES);
    if (mode==0 || mode==3 || mode==17) {
        if (mode==0) clock_face(); else calendar();
        product_battery(STATUS_BATTERY_X,4,1);
    } else if (mode==6 || mode==18) {
        photo_calendar();
    } else {
        unsigned variant=mode<20 ? mode-9 : mode<23 ? mode-12 : mode-11;
        if (!large_date(variant)) return NULL;
    }
    return frame;
}
