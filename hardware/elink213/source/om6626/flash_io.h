#ifndef EL213_FLASH_IO_H
#define EL213_FLASH_IO_H

#include <stdbool.h>
#include <stdint.h>

enum ota_begin_detail {
    OTA_OK, OTA_SIZE, OTA_VOLTAGE, OTA_FLASH, OTA_TABLE, OTA_ACTIVE_APP,
    OTA_PARTITION, OTA_MBR_TAIL, OTA_STAGE_USED, OTA_MARKER_WRITE
};

void el213_sf_read(uint32_t address, void *out, unsigned bytes);
void el213_sf_write(uint32_t address, const void *data, unsigned bytes);
bool product_flash_blank(uint32_t address, uint32_t end);
unsigned product_flash_layout(uint32_t reserved_start, uint32_t reserved_end,
                              uint32_t new_app_bytes);

#endif
