#ifndef ELINK213_PRODUCT_PLATFORM_H
#define ELINK213_PRODUCT_PLATFORM_H

#include "port.h"
#include "om_printf.h"

typedef uint8_t u8;
typedef uint16_t u16;
typedef uint32_t u32;
typedef int32_t i32;

extern volatile u8 S[32];
extern volatile u32 E[16], G[16];
extern u8 *BW, *RR;
extern bool product_ota_busy;
extern const u8 product_identity[16];
void product_update_command(const u8 *packet,unsigned length,u32 now);
void product_update_poll(u32 now);
void product_update_disconnect(void);

struct Ui {
    u32 outside, red, pending_outside, pending_red, date, pending_date;
    u8 valid, pending, partial, hour, pending_hour, count, minute, view;
};
extern volatile struct Ui product_ui_state;
#define U (&product_ui_state)

extern const u8 *const product_font_main, *const product_font_small, *const product_clock_digits;
extern const u8 *const product_photo_days, *const product_boot_art, *const product_contour;
extern const u32 *const product_term_seconds;
extern const char (*const product_term_names)[7];
void product_assets_init(void);

/* The original application stores font addresses as native words. */
#define MAIN ((u32)(uintptr_t)product_font_main)
#define SMALL ((u32)(uintptr_t)product_font_small)
#define DIGITS ((u32)(uintptr_t)product_clock_digits)
#define PHOTO_DAYS ((u32)(uintptr_t)product_photo_days)
#define DIV(a,b) ((a)/(b))
#define FORMAT om_sprintf
#define TEXT(x,y,value) product_ink(G[14],(x),(y),(value),0)
#define BOOT_VERSION "V1.5.48"

void product_ink(u32 table, int x, int y, const char *value, int red);
void product_boot_pixels(void);
void product_boot_battery(void);
void product_clock(unsigned flags);
int product_view(unsigned view);
int product_sync_valid(const u8 *packet);
int time_valid(void);
int product_control(const u8 *packet, unsigned length);
int product_reminder_cmd(const u8 *, unsigned);
int product_reminder_tick(void);
int product_reminder_blocked(void);
void product_reminder_finish(void);
int product_album_cmd(const u8 *, unsigned);
int product_album_tick(void);
void product_album_init(void);
void product_album_finish(void);
void product_minute_tick(void);
unsigned product_finish(unsigned busy);
void product_frame_refresh(void);
u32 product_crc(u32 seed, const u8 *data, unsigned length);
void product_flash_write(u32 address, const u8 *p, unsigned n);
void product_publish(const u8 *p, unsigned n);
unsigned product_storage_read(u32 address, unsigned length, void *out);
bool product_storage_available(bool claim);
unsigned product_storage_id(void);
void product_storage_erase(u32 address, unsigned bytes);
void product_storage_write(u32 address, const void *data, unsigned bytes);
unsigned product_atlas_read(u32 address, unsigned length, void *out);
unsigned product_timer(unsigned ticks, void (*callback)(unsigned));
void product_timer_cancel(unsigned id);
void product_refresh_start(void);
void product_board_led(bool on);
void product_prepare_render(void);
#ifdef EL_CLOCK_PARTIAL_TEST
void product_clock_battery_hold(bool same_clock);
unsigned product_display_battery(void);
u32 product_battery_percent(void);
#endif

#endif
