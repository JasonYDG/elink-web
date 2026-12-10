#include "port.h"

static bool leap(unsigned year)
{
    return year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
}

unsigned el_month_days(unsigned year, unsigned month)
{
    static const uint8_t days[] = {31,28,31,30,31,30,31,31,30,31,30,31};
    return month >= 1 && month <= 12 ? days[month - 1] + (month == 2 && leap(year)) : 0;
}

uint32_t el_epoch(const ElDate *d)
{
    if (d->year < 2020 || d->year > 2051 || d->day == 0 ||
        d->day > el_month_days(d->year, d->month) ||
        d->hour > 23 || d->minute > 59 || d->second > 59)
        return 0;
    unsigned days = (d->year - 2020) * 365 + (d->year - 2017) / 4;
    for (unsigned month = 1; month < d->month; month++)
        days += el_month_days(d->year, month);
    days += d->day - 1;
    return 1577836800u + days * 86400u + d->hour * 3600u + d->minute * 60u + d->second;
}

void el_date(uint32_t epoch, ElDate *d)
{
    unsigned day = epoch / 86400u - 18262u;
    *d = (ElDate){.year = 2020, .month = 1, .weekday = (day + 3) % 7,
        .hour = (epoch / 3600u) % 24, .minute = (epoch / 60u) % 60, .second = epoch % 60};
    while (day >= 365u + leap(d->year)) {
        day -= 365u + leap(d->year);
        d->year++;
    }
    while (day >= el_month_days(d->year, d->month))
        day -= el_month_days(d->year, d->month++);
    d->day = day + 1;
}
