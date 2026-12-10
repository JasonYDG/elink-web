#include "port.h"

/* ZKC21B, 128x250 packed four-colour RAM. The setup bytes and window
   come from the 0x16 (128x250, four-colour) profile of the BE4 reference. */
enum Stage { IDLE, RESET_HIGH, RESET_LOW, SETTLE, POWER_ON, WRITE, REFRESH, POWER_OFF, SLEEP };
static struct {
    const uint8_t *frame;
    enum Stage stage;
    uint32_t since;
    unsigned row;
    bool saw_busy;
} panel;

static void command(uint8_t op, const uint8_t *data, size_t n)
{
    board_panel_write(false, &op, 1);
    if (n) board_panel_write(true, data, n);
}

static void window(void)
{
    const uint8_t full[] = {0,0,0,127,0,0,0,249,1};
    command(0x83, full, sizeof full);
}

static void setup(void)
{
    command(0x4d,(uint8_t[]){0x78},1);
    command(0x00,(uint8_t[]){0x0f,0x29},2);
    command(0x06,(uint8_t[]){0x0d,0x12,0x24,0x25,0x12,0x29,0x10},7);
    command(0x30,(uint8_t[]){0x08},1);
    command(0x50,(uint8_t[]){0x37},1);
    command(0x61,(uint8_t[]){0,128,0,250},4);
    command(0xae,(uint8_t[]){0xcf},1);
    command(0xb0,(uint8_t[]){0x13},1);
    command(0xbd,(uint8_t[]){7},1);
    command(0xbe,(uint8_t[]){0xfe},1);
    command(0xe9,(uint8_t[]){1},1);
    command(0x04,NULL,0);
}

static void step(enum Stage stage,uint32_t now)
{
    panel.stage=stage;
    panel.since=now;
    panel.saw_busy=false;
}

static void write_row(unsigned row)
{
    uint8_t packed[EL_NATIVE_WIDTH/4];
    /* ELINK stores x in descending order. On ZKC21B, source 0 is
       the bottom visible pixel; sources 122..127 are white padding. */
    unsigned base=(EL_WIDTH-1-row)*EL_STRIDE;
    for (unsigned byte=0;byte<sizeof packed;byte++) {
        uint8_t group=0;
        for (unsigned col=4*byte;col<4*byte+4;col++) {
            unsigned color=1;
            if (panel.frame && col<EL_HEIGHT) {
                unsigned y=EL_HEIGHT-1u-col;
                unsigned off=base+y/8, mask=128u>>(y%8);
                bool white=panel.frame[off]&mask, pigment=panel.frame[off+EL_PLANE_BYTES]&mask;
                color=pigment ? (white?2:3) : (white?1:0);
            }
            group=(group<<2)|color;
        }
        packed[byte]=group;
    }
    board_panel_write(true,packed,sizeof packed);
}

void panel_start(const uint8_t *frame,uint32_t now)
{
    panel.frame=frame;
    panel.row=0;
    board_panel_power_on();
    board_panel_reset(true);
    step(RESET_HIGH,now);
}

static int finish(int result)
{
    board_panel_power_off();
    panel.stage=IDLE;
    return result;
}

int panel_poll(uint32_t now)
{
    uint32_t elapsed=now-panel.since;
    bool busy=!board_panel_busy(); /* JD profile: BUSY_N is active low. */
    switch (panel.stage) {
    case IDLE: return 1;
    case RESET_HIGH:
        if (elapsed>=50) {board_panel_reset(false);step(RESET_LOW,now);}
        break;
    case RESET_LOW:
        if (elapsed>=50) {board_panel_reset(true);step(SETTLE,now);}
        break;
    case SETTLE:
        if (elapsed>=50) {
            if (board_battery()<2800) return finish(-2);
            setup();step(POWER_ON,now);
        }
        break;
    case POWER_ON:
        if (elapsed>=3000) return finish(-1);
        if (!busy && elapsed>=50) {
            window();command(0x10,NULL,0);step(WRITE,now);
        }
        break;
    case WRITE:
        for (unsigned i=0;i<8 && panel.row<EL_WIDTH;i++) write_row(panel.row++);
        if (panel.row==EL_WIDTH) {
            if (board_battery()<2800) return finish(-2);
            window();command(0x12,(uint8_t[]){0},1);step(REFRESH,now);
        }
        break;
    case REFRESH:
        panel.saw_busy|=busy;
        if (elapsed>=50000 || (!panel.saw_busy && elapsed>=2000)) return finish(-1);
        if (panel.saw_busy && !busy && elapsed>=100) {
            command(0x02,(uint8_t[]){0},1);step(POWER_OFF,now);
        }
        break;
    case POWER_OFF:
        if (elapsed>=3000) return finish(-1);
        if (!busy && elapsed>=100) {command(0x07,(uint8_t[]){0xa5},1);step(SLEEP,now);}
        break;
    case SLEEP:
        if (elapsed>=10) return finish(1);
        break;
    }
    return 0;
}
