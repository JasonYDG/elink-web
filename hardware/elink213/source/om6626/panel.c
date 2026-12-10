#include "port.h"

enum PanelStage {
    PANEL_IDLE, POWER_SETTLE, RESET_LOW, RESET_HIGH, SOFTWARE_RESET,
    OTP_SETUP, WRITE_FRAME, DISPLAY_WAVE, SLEEP_SETTLE
#ifdef EL_CLOCK_PARTIAL_TEST
    , WRITE_MINUTES
#endif
};

static struct {
    const uint8_t *frame;
    uint32_t since;
    unsigned gate;
    enum PanelStage stage;
    bool saw_busy;
#ifdef EL_CLOCK_PARTIAL_TEST
    const uint8_t *previous;
    bool erase_strokes;
#endif
} panel;

static uint8_t reversed(uint8_t value)
{
    value = (value >> 4) | (value << 4);
    value = ((value & 0xCC) >> 2) | ((value & 0x33) << 2);
    return ((value & 0xAA) >> 1) | ((value & 0x55) << 1);
}

void panel_row(uint8_t output[EL_STRIDE], const uint8_t input[EL_STRIDE], bool white_padding)
{
    /* The ELINK raster already orders gates as 249-x. ZKC21V also reverses the
       visible source positions: y -> 121-y. Ignore the six invisible pixels. */
    enum { pad = EL_NATIVE_WIDTH - EL_HEIGHT };
    uint8_t bits = reversed(input[EL_STRIDE - 1]);
    for (unsigned i = 0; i < EL_STRIDE - 1; i++) {
        uint8_t next = reversed(input[EL_STRIDE - 2 - i]);
        output[i] = (bits << pad) | (next >> (8 - pad));
        bits = next;
    }
    output[EL_STRIDE - 1] = (bits << pad) | (white_padding ? (1u << pad) - 1 : 0);
}

static void command(uint8_t op, const uint8_t *data, size_t length)
{
    board_panel_write(false, &op, 1);
    if (length)
        board_panel_write(true, data, length);
}

static void setup_window(uint8_t top, uint8_t bottom, bool strokes)
{
    command(0x01, (uint8_t[]){top - bottom, 0, 0}, 3);
    command(0x0f, (uint8_t[]){bottom, 0}, 2);
    command(0x11, (uint8_t[]){1}, 1);
    command(0x44, (uint8_t[]){0, EL_STRIDE - 1}, 2);
    command(0x45, (uint8_t[]){top, 0, bottom, 0}, 4);
    command(0x21, (uint8_t[]){strokes ? 0x40 : 0, 0x80}, 2);
}

static void start_plane(bool red, uint8_t top)
{
    command(0x4e, (uint8_t[]){0}, 1);
    command(0x4f, (uint8_t[]){top, 0}, 2);
    command(red ? 0x26 : 0x24, NULL, 0);
}

static void step(enum PanelStage stage, uint32_t now)
{
    panel.stage = stage;
    panel.since = now;
}

static void activate(uint8_t sequence)
{
    command(0x22, &sequence, 1);
    command(0x20, NULL, 0);
}

#ifdef EL_CLOCK_PARTIAL_TEST
/* The clock renderer stores logical x=138..240 at frame offsets 111..9.
   In the descending SSD1680 addressing mode those offsets are gates 138..240. */
enum { FIRST_GATE = 9, LAST_GATE = 111, TOP = 249 - FIRST_GATE, BOTTOM = 249 - LAST_GATE };
/* Keep the difference in phase lengths equal to the write-black length.
   These are frame counts, not a measurement of charge on the panel. */
enum { WRITE_BLACK_FRAMES = 20, ERASE_PREP_FRAMES = 14 };

void panel_clock_reference(const uint8_t *previous)
{
    panel.previous = previous;
}

static void begin_strokes(bool erase, uint32_t now)
{
    /* SSD1680 rev 0.14, tables 6-4 and 6-6: red bypass selects LUT0/1.
       LUT0 drives the changed stroke; LUT1 (stationary) and LUT4 (VCOM)
       have no pulse. Keep the OTP drive voltages and the 1.5.51 frame rate. */
    uint8_t lut[153] = {0};
    if (erase) {
        /* Only on a disappearing stroke: condition towards black (A), rest
           at VSS (B), then finish with a longer uninterrupted white pulse (C).
           Compared with 1.5.54, add four frames to A and C on this mask. */
        lut[0] = 0x48;  /* A=VSH1, B=VSS, C=VSL, D=VSS */
        lut[60] = ERASE_PREP_FRAMES;  /* TP0A */
        lut[61] = 2;   /* TP0B; byte 62 is SR0AB, not TP0C */
        lut[63] = WRITE_BLACK_FRAMES + ERASE_PREP_FRAMES;  /* TP0C */
    } else {
        lut[0] = 0x40;
        lut[60] = WRITE_BLACK_FRAMES;
    }
    lut[144] = 0x22;
    command(0x32, lut, sizeof(lut));
    start_plane(false, TOP);
    panel.erase_strokes = erase;
    panel.gate = FIRST_GATE;
    step(WRITE_MINUTES, now);
}
#endif

void panel_start(const uint8_t *frame, uint32_t now)
{
    panel.frame = frame;
    panel.gate = 0;
    panel.saw_busy = false;
#ifdef EL_CLOCK_PARTIAL_TEST
    panel.previous = NULL;
#endif
    board_panel_power_on();
    step(POWER_SETTLE, now);
}

int panel_poll(uint32_t now)
{
    uint32_t elapsed = now - panel.since;
    bool busy = board_panel_busy();
    if ((panel.stage == SOFTWARE_RESET || panel.stage == OTP_SETUP) && elapsed >= 5000)
        goto failed;
    switch (panel.stage) {
    case PANEL_IDLE:
        return 1;
    case POWER_SETTLE:
        if (elapsed >= 20) {
            board_panel_reset(false);
            step(RESET_LOW, now);
        }
        break;
    case RESET_LOW:
        if (elapsed >= 10) {
            board_panel_reset(true);
            step(RESET_HIGH, now);
        }
        break;
    case RESET_HIGH:
        if (elapsed >= 10 && !busy) {
            command(0x12, NULL, 0);
            step(SOFTWARE_RESET, now);
        } else if (elapsed >= 5000)
            goto failed;
        break;
    case SOFTWARE_RESET:
        if (elapsed >= 20 && !busy) {
            command(0x3c, (uint8_t[]){5}, 1);
            command(0x18, (uint8_t[]){0x80}, 1);
            activate(0xB1);
            step(OTP_SETUP, now);
        }
        break;
    case OTP_SETUP:
        if (elapsed >= 20 && !busy) {
#ifdef EL_CLOCK_PARTIAL_TEST
            if (panel.previous) {
                setup_window(TOP, BOTTOM, true);
                command(0x3c, (uint8_t[]){0xc0}, 1);
                begin_strokes(true, now);
                break;
            }
#endif
            setup_window(249, 0, false);
            start_plane(false, 249);
            step(WRITE_FRAME, now);
        }
        break;
#ifdef EL_CLOCK_PARTIAL_TEST
    case WRITE_MINUTES: {
        uint8_t mask[EL_STRIDE], row[EL_STRIDE];
        for (unsigned count = 0; count < 8 && panel.gate <= LAST_GATE; count++, panel.gate++) {
            unsigned offset = panel.gate * EL_STRIDE;
            for (unsigned i = 0; i < EL_STRIDE; i++, offset++) {
                uint8_t old = panel.previous[offset], next = panel.frame[offset];
                uint8_t changed = panel.erase_strokes ? (next & ~old) : (old & ~next);
                mask[i] = ~(changed & ~panel.frame[EL_PLANE_BYTES + offset]);
            }
            panel_row(row, mask, true);
            board_panel_write(true, row, sizeof(row));
        }
        if (panel.gate > LAST_GATE) {
            if (board_battery() < 2800) goto low_battery;
            /* Display the host LUT without reloading an OTP color waveform. */
            panel.saw_busy = false;
            activate(0xc7);
            step(DISPLAY_WAVE, now);
        }
        break;
    }
#endif
    case WRITE_FRAME: {
        uint8_t row[EL_STRIDE];
        for (unsigned count = 0; count < 8 && panel.gate < 2 * EL_WIDTH; count++) {
            bool red = panel.gate >= EL_WIDTH;
            if (panel.gate == EL_WIDTH)
                start_plane(true, 249);
            if (panel.frame) {
                panel_row(row, panel.frame + panel.gate * EL_STRIDE, !red);
            } else {
                for (unsigned i = 0; i < sizeof(row); i++)
                    row[i] = red ? 0 : 255;
            }
            board_panel_write(true, row, sizeof(row));
            panel.gate++;
        }
        if (panel.gate == 2 * EL_WIDTH) {
            if (board_battery() < 2800)
                goto low_battery;
            activate(0xc7);
            step(DISPLAY_WAVE, now);
        }
        break;
    }
    case DISPLAY_WAVE:
        panel.saw_busy |= busy;
        if (elapsed >= 30000 || (elapsed >= 2000 && !panel.saw_busy))
            goto failed;
        if (elapsed >= 100 && panel.saw_busy && !busy) {
#ifdef EL_CLOCK_PARTIAL_TEST
            if (panel.previous && panel.erase_strokes) {
                if (board_battery() < 2800) goto low_battery;
                begin_strokes(false, now);
                break;
            }
#endif
            command(0x10, (uint8_t[]){1}, 1);
            step(SLEEP_SETTLE, now);
        }
        break;
    case SLEEP_SETTLE:
        if (elapsed >= 10) {
            panel.stage = PANEL_IDLE;
            return 1;
        }
        break;
    }
    return 0;

failed:
    board_panel_reset(false);
    panel.stage = PANEL_IDLE;
    return -1;

low_battery:
    board_panel_reset(false);
    panel.stage = PANEL_IDLE;
    return -2;
}
