#ifndef ZKC21_RTC_UTC_H
#define ZKC21_RTC_UTC_H
#include "port.h"
#include "om_driver.h"

/* Calendar conversion for the SDK's optional civil-date RTC interface. */
static inline uint32_t el_rtc_to_epoch(const rtc_tm_t *tm)
{
    ElDate d = {.year = tm->tm_year + 1900, .month = tm->tm_mon + 1,
        .day = tm->tm_mday, .hour = tm->tm_hour, .minute = tm->tm_min, .second = tm->tm_sec};
    return el_epoch(&d);
}
static inline void el_rtc_from_epoch(uint32_t epoch, rtc_tm_t *tm)
{
    ElDate d;
    el_date(epoch < 1577836800u ? 1577836800u : epoch, &d);
    unsigned yday = d.day - 1;
    for (unsigned month = 1; month < d.month; month++)
        yday += el_month_days(d.year, month);
    *tm = (rtc_tm_t){.tm_year = d.year - 1900, .tm_mon = d.month - 1, .tm_mday = d.day,
        .tm_hour = d.hour, .tm_min = d.minute, .tm_sec = d.second,
        .tm_yday = yday, .tm_wday = d.weekday};
}
#endif
