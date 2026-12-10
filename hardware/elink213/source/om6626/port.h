#ifndef ELINK213_OM6626_H
#define ELINK213_OM6626_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

enum {
    EL_WIDTH = 250, EL_HEIGHT = 122, EL_NATIVE_WIDTH = 128,
    EL_STRIDE = EL_NATIVE_WIDTH / 8,
    EL_PLANE_BYTES = EL_WIDTH * EL_STRIDE, EL_FRAME_BYTES = 2 * EL_PLANE_BYTES
};

typedef struct {
    unsigned year, month, day, hour, minute, second, weekday;
} ElDate;

enum { EL_CLOCK = 0, EL_RECEIVING = 1, EL_IMAGE = 2, EL_CALENDAR = 3,
       EL_HOME = 4, EL_PHOTO_CALENDAR = 6, EL_EN_CALENDAR = 17,
       EL_EN_PHOTO_CALENDAR = 18, EL_API = 34 };

uint32_t el_epoch(const ElDate *d);
void el_date(uint32_t epoch, ElDate *d);
unsigned el_month_days(unsigned year, unsigned month);

void el_blank(uint8_t *frame);
void el_render(uint8_t *frame, unsigned mode, const ElDate *date,
               const uint8_t mac[6], uint16_t battery_mv, bool english_clock);

void board_panel_power_on(void);
#ifdef EL_ZKC21B
void board_panel_power_off(void);
#endif
void board_panel_reset(bool high);
bool board_panel_busy(void);
void board_panel_write(bool data, const uint8_t *bytes, size_t length);
uint16_t board_battery(void);
#ifdef EL_CLOCK_PARTIAL_TEST
uint16_t board_display_battery(void);
#endif
bool board_clock_set(uint32_t seconds);
uint32_t board_clock(void);

void panel_row(uint8_t output[EL_STRIDE], const uint8_t input[EL_STRIDE], bool white_padding);
void panel_start(const uint8_t *frame, uint32_t now);
#ifdef EL_CLOCK_PARTIAL_TEST
void panel_clock_reference(const uint8_t *previous);
#endif
int panel_poll(uint32_t now);

void elink_init(const uint8_t mac[6]);
void elink_disconnect(void);
void elink_poll(uint32_t now);
bool elink_panel_active(void);
bool elink_command(const uint8_t *bytes, size_t length);
size_t elink_reply(const uint8_t **data);

#endif
