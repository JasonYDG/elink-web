#ifdef EL_ORIGINAL_PRODUCT
#include "flash_io.h"
#include "om_driver.h"
#include "mbr.h"
#include <string.h>

/* OnMicro's synchronous SF DMA needs a RAM pointer aligned for the bus width.
   A caller may pass an XIP constant, a BLE payload, or an odd SDK MBR field. */
void el213_sf_read(uint32_t address, void *out, unsigned bytes)
{
    uint8_t buffer[256] __attribute__((aligned(16)));
    uint8_t *dst = out;
    while (bytes) {
        unsigned count = bytes < sizeof(buffer) ? bytes : sizeof(buffer);
        drv_sfs_read(address, buffer, count);
        memcpy(dst, buffer, count);
        address += count;
        dst += count;
        bytes -= count;
    }
}

void el213_sf_write(uint32_t address, const void *data, unsigned bytes)
{
    uint8_t page[256] __attribute__((aligned(16)));
    const uint8_t *src = data;
    while (bytes) {
        unsigned count = sizeof(page) - (address % sizeof(page));
        if (count > bytes)
            count = bytes;
        memcpy(page, src, count);
        drv_sfs_write(address, page, count);
        address += count;
        src += count;
        bytes -= count;
    }
}

bool product_flash_blank(uint32_t address, uint32_t end)
{
    uint8_t buffer[256] __attribute__((aligned(16)));
    while (address < end) {
        unsigned count = end - address;
        if (count > sizeof(buffer))
            count = sizeof(buffer);
        drv_sfs_read(address, buffer, count);
        for (unsigned i = 0; i < count; i++)
            if (buffer[i] != 0xff)
                return false;
        address += count;
        drv_wdt_keep_alive();
    }
    return true;
}

static uint32_t word(const uint8_t *p)
{
    uint32_t value;
    memcpy(&value, p, sizeof(value));
    return value;
}

unsigned product_flash_layout(uint32_t reserved_start, uint32_t reserved_end,
                              uint32_t new_app_bytes)
{
    const uint32_t app = 0x4000, sector = 4096;
    uint32_t capacity = drv_sfs_is_present() ? drv_sfs_capacity() : 0;
    uint8_t table[512] __attribute__((aligned(16)));
    if (capacity < 0x100000 || reserved_end > capacity)
        return OTA_FLASH;
    for (unsigned bank = 1; ; bank++) {
        drv_sfs_read(bank * sector, table, sizeof(table));
        if (table[510] == 0x55 && table[511] == 0xaa)
            break;
        if (bank == 2)
            return OTA_TABLE;
    }
    for (unsigned i = 0; i < 8; i++) {
        const uint8_t *part = table + 0x17e + i * 16;
        unsigned type = part[4];
        uint32_t block = word(part + 8), length = word(part + 12);
        if (i == 0 && (type != PART_TYPE_APP || block != app / sector ||
                       (new_app_bytes && length < 204)))
            return OTA_ACTIVE_APP;
        if (!type || type == 0xff)
            continue;
        if (block >= capacity / sector || !length || length > capacity - block * sector)
            return OTA_PARTITION;
        uint32_t start = block * sector, end = start + length;
        if ((start < reserved_end && end > reserved_start) ||
            (new_app_bytes && i && start < app + new_app_bytes && end > app))
            return OTA_PARTITION;
    }
    return OTA_OK;
}
#endif
