#include "port.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

/* Host-side contract checks. The actual SSD1680 driver and ELINK command
   decoder run against a mock board with controllable timing and BUSY. */
static uint32_t seconds;
static uint16_t millivolts = 3200;
static unsigned last_command, waveform, gates[2];
static bool is_busy;
static uint8_t first_row[2][EL_STRIDE];

void board_panel_power_on(void) { }
void board_panel_reset(bool high) { (void)high; }
bool board_panel_busy(void) { return is_busy; }
uint16_t board_battery(void) { return millivolts; }
bool board_clock_set(uint32_t value) { seconds = value; return true; }
uint32_t board_clock(void) { return seconds; }

void board_panel_write(bool data, const uint8_t *bytes, size_t length)
{
    if (!data) {
        assert(length == 1);
        last_command = bytes[0];
    } else if (last_command == 0x24 || last_command == 0x26) {
        unsigned plane = last_command == 0x26;
        assert(length == EL_STRIDE);
        if (!gates[plane]++)
            memcpy(first_row[plane], bytes, length);
    } else if (last_command == 0x22 && bytes[0] == 0xc7) {
        waveform++;
    }
}

static unsigned bit(const uint8_t *data, unsigned x)
{
    return !!(data[x / 8] & (0x80u >> (x & 7)));
}

static void geometry(void)
{
    for (unsigned in = 0; in < EL_NATIVE_WIDTH; in++) {
        uint8_t input[EL_STRIDE] = {0}, output[EL_STRIDE];
        input[in / 8] = 0x80u >> (in & 7);
        panel_row(output, input, false);
        for (unsigned out = 0; out < EL_NATIVE_WIDTH; out++)
            assert(bit(output, out) == (out < EL_HEIGHT && in == EL_HEIGHT - 1 - out));
    }
}

static void command(const uint8_t *bytes, unsigned size)
{
    assert(elink_command(bytes, size));
}

static const uint8_t *get_status(void)
{
    const uint8_t *reply;
    command((uint8_t[]){0x93}, 1);
    assert(elink_reply(&reply) == 32 && !memcmp(reply, "ELK1", 4));
    return reply;
}

static void clock_calendar(void)
{
    const ElDate source = {2026, 11, 27, 12, 35, 7, 5};
    ElDate copy;
    el_date(el_epoch(&source), &copy);
    assert(!memcmp(&source, &copy, sizeof(copy)));
    command((uint8_t[]){0x9e, 0xea, 7, 10, 27, 12, 35, 7, 5, 6, 9, 18}, 12);
    assert(get_status()[27] & 1);
    uint8_t frame[EL_FRAME_BYTES], mac[6] = {0};
    for (unsigned mode = EL_CLOCK; mode <= EL_CALENDAR; mode += EL_CALENDAR) {
        el_render(frame, mode, &source, mac, 3000, false);
        for (unsigned col = 0; col < EL_WIDTH; col++) {
            unsigned at = col * EL_STRIDE + EL_STRIDE - 1;
            assert((frame[at] & 0x3f) == 0x3f && !(frame[EL_PLANE_BYTES + at] & 0x3f));
        }
    }
}

static void upload(uint8_t *frame, unsigned token)
{
    unsigned sum = 0;
    for (unsigned i = 0; i < EL_FRAME_BYTES; i++)
        sum += frame[i];
    command((uint8_t[]){0x95, token, 0, sum, sum >> 8}, 5);
    for (unsigned off = 0; off < EL_FRAME_BYTES; ) {
        unsigned amount = EL_FRAME_BYTES - off;
        if (amount > 128)
            amount = 128;
        uint8_t packet[131] = {0x96, off, off >> 8};
        memcpy(packet + 3, frame + off, amount);
        command(packet, amount + 3);
        off += amount;
    }
}

static void send_image(void)
{
    uint8_t frame[EL_FRAME_BYTES];
    el_blank(frame);
    frame[0] = 127;
    frame[EL_PLANE_BYTES] = 128;
    upload(frame, 17);
    const uint8_t *status = get_status();
    assert(status[7] == EL_RECEIVING && status[10] == 0x40 && status[11] == 0x1f);
    command((uint8_t[]){0x97, 17, 0}, 3);
    assert(get_status()[8] == 1 && get_status()[18] == 0);
    unsigned wave_started = 0, now;
    for (now = 1; now < 1000 && get_status()[8]; now++) {
        if (waveform && !wave_started)
            wave_started = now;
        is_busy = wave_started && now - wave_started < 180;
        elink_poll(now);
    }
    status = get_status();
    assert(now < 1000 && status[7] == EL_IMAGE && status[8] == 0 &&
           status[9] == 0 && status[18] == 1);
    assert(gates[0] == EL_WIDTH && gates[1] == EL_WIDTH && waveform == 1);
    assert(!bit(first_row[0], 121) && bit(first_row[1], 121));
    const uint8_t *reply;
    command((uint8_t[]){0x9a, 0, 0}, 3);
    assert(elink_reply(&reply) == 128 && !memcmp(reply, frame, 128));
    millivolts = 2700;
    upload(frame, 18);
    command((uint8_t[]){0x97, 18, 0}, 3);
    assert(get_status()[9] == 3 && get_status()[18] == 1 && waveform == 1);
    elink_disconnect();
    assert(get_status()[7] == EL_IMAGE);
}

int main(void)
{
    geometry();
    elink_init((uint8_t[]){1, 2, 3, 4, 5, 0xc0});
    clock_calendar();
    send_image();
    puts("128-to-122 mapping, civil time, frame integrity, BUSY, read-back and low voltage: pass");
}
