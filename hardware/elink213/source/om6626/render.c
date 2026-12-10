#include "port.h"
#include "pixel_assets.h"
#include <stdio.h>
#include <string.h>
#ifdef EL_OM6626
#include "om_printf.h"
#define sprintf om_sprintf
#define snprintf om_snprintf
#endif

typedef uint8_t u8;

/* The ELINK page renderers use the same civil-date fields and native glyph
   records on both MCUs. Keep their drawing inputs local to one frame. */
static unsigned G[7], E[11];
static uint8_t S[26];
static struct { unsigned pending; } ui;
#define U (&ui)
#define MAIN main_font
#define SMALL main_font
#define DIGITS clock_digits
#define DIV(n, d) ((n) / (d))
#define FORMAT sprintf

static uint8_t *BW, *RR;
static const unsigned char *current_font;

void el_blank(uint8_t *frame)
{
    memset(frame, 255, EL_PLANE_BYTES);
    memset(frame + EL_PLANE_BYTES, 0, EL_PLANE_BYTES);
}

static void pixel(int x, int y, int red)
{
    if ((unsigned)x >= EL_WIDTH || (unsigned)y >= EL_HEIGHT)
        return;
    unsigned at = (EL_WIDTH - 1 - x) * EL_STRIDE + (y >> 3);
    unsigned mask = 0x80u >> (y & 7);
    if (red) {
        BW[at] |= mask;
        RR[at] |= mask;
    } else {
        BW[at] &= ~mask;
        RR[at] &= ~mask;
    }
}

static void line(int x, int y, int w, int red)
{
    while (w-- > 0)
        pixel(x++, y, red);
}

static void font(const uint8_t *table) { current_font = table; }

static unsigned utf8(const char **text)
{
    const uint8_t *s = (const uint8_t *)*text;
    unsigned ch = *s++;
    if (ch >= 0xe0) {
        ch = ((ch & 15) << 12) | ((s[0] & 63) << 6) | (s[1] & 63);
        s += 2;
    } else if (ch >= 0xc0) {
        ch = ((ch & 31) << 6) | (s[0] & 63);
        s++;
    }
    *text = (const char *)s;
    return ch;
}

static unsigned le16(const uint8_t *p)
{
    return p[0] | ((unsigned)p[1] << 8);
}

static const uint8_t *glyph(const uint8_t *table, unsigned ch)
{
    unsigned lo = 0, hi = le16(table);
    while (lo < hi) {
        unsigned i = (lo + hi) / 2;
        const uint8_t *record = table + 2 + 4 * i;
        unsigned code = le16(record);
        if (code == ch)
            return table + le16(record + 2);
        if (code < ch)
            lo = i + 1;
        else
            hi = i;
    }
    return NULL;
}

static int width(const uint8_t *table, const char *value)
{
    int w = 0;
    while (*value) {
        const uint8_t *g = glyph(table, utf8(&value));
        if (g)
            w += g[0];
    }
    return w;
}

static void product_ink(const uint8_t *table, int x, int y, const char *value, int red)
{
    while (*value) {
        const uint8_t *g = glyph(table, utf8(&value));
        if (!g)
            continue;
        unsigned stride = (g[1] + 7) / 8;
        for (unsigned row = 0; row < g[2]; row++)
            for (unsigned col = 0; col < g[1]; col++)
                if (g[5 + row * stride + col / 8] & (0x80 >> (col % 8)))
                    pixel(x + (int8_t)g[3] + col, y + (int8_t)g[4] + row, red);
        x += g[0];
    }
}

static void text(int x, int y, const char *value, int bold)
{
    (void)bold;
    product_ink(current_font, x, y, value, 0);
}

static void clock_ink(int x, int y, const char *value, int red)
{
    static const uint8_t masks[] = {63, 6, 91, 79, 102, 109, 125, 7, 127, 111};
    for (; *value; value++) {
        if (*value == ':') {
            for (unsigned j = 0; j < 7; j++) {
                line(x + 10, y + 55 + j, 8, red);
                line(x + 10, y + 79 + j, 8, red);
            }
            x += 28;
            continue;
        }
        const uint8_t *p = DIGITS;
        for (unsigned segment = 0; segment < 7; segment++, p++)
            while (*p != 255) {
                if (masks[*value - '0'] & (1u << segment))
                    for (unsigned j = 0; j < p[3]; j++)
                        line(x + p[0], y + p[1] + j, p[2], red);
                p += 4;
            }
        x += 50;
    }
}

static unsigned month_days(unsigned year, unsigned zero_month)
{
    return el_month_days(year, zero_month + 1);
}

static void lunar(char *out)
{
    static const char months[12][4] = {"正","二","三","四","五","六","七","八","九","十","冬","腊"};
    static const char numbers[10][4] = {"一","二","三","四","五","六","七","八","九","十"};
    unsigned d = G[6] + 1, q = d / 10, r = d % 10;
    char day[8];
    if (r)
        snprintf(day, sizeof(day), "%s%s", q == 0 ? "初" : q == 1 ? "十" : "廿", numbers[r - 1]);
    else
        snprintf(day, sizeof(day), "%s十", q == 1 ? "初" : q == 2 ? "二" : "三");
    sprintf(out, "%s%s月%s", G[5] & 128 ? "闰" : "", months[G[5] & 127], day);
}

static void lunar_column(char *out)
{
    lunar(out);
    if (G[5] & 128)
        memmove(out + 6, out + 9, strlen(out + 9) + 1);
}

static void next_term(char *out)
{
    unsigned year = G[2], month = E[7], index = 2 * month;
    uint32_t today = el_epoch(&(ElDate){.year = year, .month = month + 1, .day = E[8] + 1}) / 86400;
    for (unsigned n = 0; n < 3; n++, index++) {
        unsigned term = index % 24, term_year = year + index / 24;
        if (term_year > 2051)
            break;
        unsigned term_month = term / 2 + 1;
        unsigned term_day = solar_days[term_year - 2020][term];
        uint32_t when = el_epoch(&(ElDate){.year = term_year, .month = term_month, .day = term_day}) / 86400;
        if (when >= today) {
            if (when == today)
                sprintf(out, "%s今日", solar_names[term]);
            else
                sprintf(out, "%s%u天后", solar_names[term], (unsigned)(when - today));
            return;
        }
    }
    strcpy(out, "小寒");
}

static void band(int x, int y, int w, int h, int red);
static void photo_day(unsigned day);
static void en_heading(unsigned week);
#include "modules/calendar/english.inc"
#include "modules/calendar/render.inc"
#include "modules/clock/render.inc"

static void native_label(int x, int y, const char *value, unsigned month, int red)
{
    (void)month;
    product_ink(MAIN, x, y, value, red);
}

static void en_heading(unsigned week)
{
    char title[18];
    snprintf(title, sizeof(title), "%s  WEEK %u", en_months[E[7]], week);
    product_ink(MAIN, 6, 4, title, 0);
}

static void photo_day(unsigned day)
{
    char number[3];
    snprintf(number, sizeof(number), "%02u", day);
    product_ink(photo_font, 212 - width(photo_font, number) / 2, 20, number, 1);
}

static void photo_calendar(bool english)
{
    memset(BW, 255, 76 * EL_STRIDE);
    memset(RR, 0, 76 * EL_STRIDE);
    if (english) {
        photo_day(E[8] + 1);
        en_photo();
        return;
    }
    char label[24];
    snprintf(label, sizeof(label), "%u/%02u", G[2], E[7] + 1);
    product_ink(MAIN, 212 - width(MAIN, label) / 2, 2, label, 0);
    photo_day(E[8] + 1);
    static const char days[7][4] = {"日","一","二","三","四","五","六"};
    snprintf(label, sizeof(label), "星期%s", days[G[3]]);
    product_ink(MAIN, 212 - width(MAIN, label) / 2, 60, label, 0);
    band(174, 58, 76, 20, 0);
    lunar_column(label);
    product_ink(MAIN, 212 - width(MAIN, label) / 2, 81, label, 0);
    next_term(label);
    product_ink(MAIN, 212 - width(MAIN, label) / 2, 102, label, 1);
}

static void battery_label(int y, uint16_t mv)
{
    char label[8] = "--%";
    if (mv) {
        unsigned a = (mv * 128u + 224) / 225;
        unsigned percent = a > 1705 ? 100 : a > 1584 ? 28 + (a - 1584) * 72 / 121 :
            a > 1360 ? 4 + (a - 1360) * 24 / 224 : a > 1136 ? (a - 1136) * 4 / 224 : 0;
        snprintf(label, sizeof(label), "%u%%", percent);
    }
    product_ink(MAIN, 244 - width(MAIN, label), y, label, 0);
}

static void set_date(const ElDate *date)
{
    E[7] = date->month - 1;
    E[8] = date->day - 1;
    E[9] = date->hour;
    E[10] = date->minute;
    G[2] = date->year;
    G[3] = date->weekday;
    ui.pending = date->minute + 1;
    uint32_t day = el_epoch(date) / 86400u;
    unsigned i = 0;
    while (i + 1 < sizeof(lunar_months) / sizeof(*lunar_months) &&
           lunar_months[i + 1].day <= day)
        i++;
    G[4] = lunar_months[i].year - 2020u;
    G[5] = lunar_months[i].month;
    G[6] = day - lunar_months[i].day;
}

void el_render(uint8_t *frame, unsigned mode, const ElDate *date,
               const uint8_t mac[6], uint16_t battery_mv, bool english_clock)
{
    BW = frame;
    RR = frame + EL_PLANE_BYTES;
    font(MAIN);
    if (mode == EL_PHOTO_CALENDAR || mode == EL_EN_PHOTO_CALENDAR) {
        if (date) {
            set_date(date);
            photo_calendar(mode == EL_EN_PHOTO_CALENDAR);
        }
        return;
    }
    el_blank(frame);
    if (mode == EL_HOME) {
        char address[20];
        snprintf(address, sizeof(address), "%02X:%02X:%02X:%02X:%02X:%02X",
                 mac[5], mac[4], mac[3], mac[2], mac[1], mac[0]);
        product_ink(MAIN, 12, 11, "ELINK ZKC21V", 0);
        product_ink(MAIN, 175, 11, "V0.1", 1);
        line(12, 37, 226, 0);
        product_ink(MAIN, 12, 50, "2.13 BWR / 250x122", 0);
        product_ink(MAIN, 12, 76, "OM6626 / SSD1680", 0);
        product_ink(MAIN, 12, 103, address, 0);
        battery_label(103, battery_mv);
    } else if (date) {
        set_date(date);
        S[7] = mode;
        S[25] = english_clock ? 16 : 0;
        if (mode == EL_CLOCK)
            clock_face();
        else
            calendar();
        if (mode != EL_EN_CALENDAR)
            battery_label(4, battery_mv);
    }
}
