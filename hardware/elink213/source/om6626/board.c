#include "port.h"
#include "om.h"
#include "om_driver.h"
#include "evt.h"
#include "pm.h"
#include "nvds.h"
#include "sha256.h"
#include "ob_config.h"
#include "omble.h"
#include "om_printf.h"
#include <string.h>

enum { PIN_CLK = 15, PIN_MOSI = 21, PIN_CS = 22, PIN_DC = 20,
       PIN_RESET = 16, PIN_BUSY = 3, PIN_ENABLE = 7, PIN_LED_GREEN = 18 };

static uint16_t service_handle, battery_mv;
static uint8_t connection;
static bool connected, start_advertising = true, rtc_valid;
static uint32_t now, adc_next, adc_start, battery_sample;
static volatile bool adc_done;
static bool adc_pending;
#ifdef EL_CLOCK_PARTIAL_TEST
static int16_t adc_samples[4];
static uint16_t display_mv;
static uint32_t display_sample, last_load;
#else
static int16_t adc_samples[2];
#endif
static uint8_t mac[6], adv_name[19];
static uint8_t adv_flags[] = {2, 1, 6, 3, 3, 0, 0xff};
static ob_data_t flags = {adv_flags, sizeof(adv_flags)}, name;
static ob_adv_param_t advertising;
static evt_timer_t service_timer;

/* SDK startup seeds libc's RNG. Keep the seed available before its C
   library is initialized and use the same sequence as ELINK42. */
static uint64_t random_state = 1;
void srand(unsigned seed)
{
    OM_CRITICAL_BEGIN();
    random_state = seed;
    OM_CRITICAL_END();
}

int rand(void)
{
    int value;
    OM_CRITICAL_BEGIN();
    random_state = random_state * UINT64_C(6364136223846793005) + 1;
    value = (random_state >> 32) & 0x7fffffff;
    OM_CRITICAL_END();
    return value;
}

void __assert_func(const char *file, int line, const char *function, const char *expression)
{
    (void)file; (void)line; (void)function; (void)expression;
    NVIC_SystemReset();
}

static void pin_init(unsigned pin, bool output, bool high)
{
    const pin_config_t mux = {pin, {PINMUX_GPIO_MODE_CFG},
                             PMU_PIN_MODE_PP, PMU_PIN_DRIVER_CURRENT_NORMAL};
    const gpio_config_t cfg = {OM_GPIO0, pin, output ? GPIO_DIR_OUTPUT : GPIO_DIR_INPUT,
                               high ? GPIO_LEVEL_HIGH : GPIO_LEVEL_LOW, GPIO_TRIG_NONE};
    drv_pin_init(&mux, 1);
    drv_gpio_init(&cfg, 1);
}

static void pin(unsigned number, bool high)
{
    drv_gpio_write(OM_GPIO0, GPIO_MASK(number), high ? GPIO_LEVEL_HIGH : GPIO_LEVEL_LOW);
}

void board_panel_power_on(void) { pin(PIN_ENABLE, true); }
#ifdef EL_ZKC21B
void board_panel_power_off(void) { pin(PIN_ENABLE, false); }
#endif
void board_panel_reset(bool high) { pin(PIN_RESET, high); }
bool board_panel_busy(void) { return drv_gpio_read(OM_GPIO0, GPIO_MASK(PIN_BUSY)) != 0; }
#ifdef EL_ORIGINAL_PRODUCT
void product_board_led(bool on)
{
    static bool initialized;
    if (!initialized) {
        if (!on)
            return;
        pin_init(PIN_LED_GREEN, true, true);
        initialized = true;
    }
    pin(PIN_LED_GREEN, !on);
}
#endif

void board_panel_write(bool data, const uint8_t *bytes, size_t length)
{
    pin(PIN_DC, data);
    pin(PIN_CS, false);
    while (length--) {
        uint8_t value = *bytes++;
        for (unsigned bit = 0; bit < 8; bit++, value <<= 1) {
            pin(PIN_MOSI, value & 0x80);
            pin(PIN_CLK, true);
            __NOP();
            pin(PIN_CLK, false);
        }
    }
    pin(PIN_CS, true);
}

uint16_t board_battery(void)
{
    return now - battery_sample <= 3000 ? battery_mv : 0;
}

#ifdef EL_CLOCK_PARTIAL_TEST
uint16_t board_display_battery(void)
{
    return now-display_sample <= 90000 && now-battery_sample <= 3000 ? display_mv : 0;
}

/* The first conversion settles the input. The median of the next three
   rejects one outlier without delaying the response to a real voltage step. */
static void battery_reading(int a, int b, int c)
{
    if (a>b) {int tmp=a; a=b; b=tmp;}
    int mv = c<a ? a : c>b ? b : c;
    battery_mv = mv>=1500 && mv<=3600 ? mv : 0;
    if (!battery_mv) return;
    battery_sample=now;
    if (elink_panel_active()) {last_load=now; return;}
    if (display_mv && now-last_load<2000) return;
    if (!display_mv || now-display_sample>90000) display_mv=mv;
    else display_mv += (mv-(int)display_mv)/8;
    display_sample=now;
}
#endif

static void adc_complete(void *reg, drv_event_t event, void *buffer, void *length)
{
    (void)reg; (void)buffer; (void)length;
    if (event == DRV_EVENT_COMMON_READ_COMPLETED)
        adc_done = true;
}

static void poll_adc(void)
{
    if (adc_pending && (adc_done || now - adc_start >= 150)) {
        if (!adc_done) {
            NVIC_DisableIRQ(ADC_IRQn);
            OM_GPADC->INTR_MSK = 0;
            REGW(&OM_GPADC->ADC_CFG0, MASK_1REG(GPADC_PD, 1));
        }
        drv_adc_control(ADC_CONTROL_DISABLE_CLOCK, NULL);
#ifdef EL_CLOCK_PARTIAL_TEST
        __DMB();
        if (adc_done) battery_reading(adc_samples[1],adc_samples[2],adc_samples[3]);
        else battery_mv=0;
#else
        battery_mv = adc_done && adc_samples[1] >= 1500 && adc_samples[1] <= 3600
            ? adc_samples[1] : 0;
        battery_sample = now;
#endif
        adc_pending = false;
    }
    if (!adc_pending && (int32_t)(now - adc_next) >= 0) {
        drv_adc_config_t config = {ADC_CH_VBAT, ADC_MODE_SINGLE,
            ADC_GAIN_1_3, ADC_SUM_NUM_2, ADC_SAMPLING_CYCLES_32};
        adc_next = now + 1000;
        adc_start = now;
        adc_done = false;
        adc_pending = drv_adc_init(&config) == OM_ERROR_OK &&
                      drv_adc_read_int(ADC_CH_VBAT, adc_samples, sizeof(adc_samples)/sizeof(*adc_samples)) == OM_ERROR_OK;
        if (!adc_pending)
            drv_adc_control(ADC_CONTROL_DISABLE_CLOCK, NULL);
    }
}

static bool rtc_wait(void)
{
    uint32_t start = drv_pmu_timer_cnt_get();
    for (unsigned i = 0; i < 100000; i++) {
        if (!(OM_RTC->CR & RTC_SR_INI_SYNC_MASK))
            return true;
        if (drv_pmu_timer_cnt_get() - start >= 1024)
            break;
    }
    return false;
}

bool board_clock_set(uint32_t seconds)
{
    if (!rtc_valid || !rtc_wait())
        return false;
    OM_CRITICAL_BEGIN();
    OM_RTC->SR = seconds;
    OM_RTC->CR |= RTC_CE_MASK;
    OM_CRITICAL_END();
    return true;
}

uint32_t board_clock(void)
{
    if (rtc_valid && !(OM_RTC->CR & RTC_SR_INI_SYNC_MASK))
        for (unsigned n = 0; n < 8; n++) {
            uint32_t value = OM_RTC->SR;
            if (value == OM_RTC->SR)
                return value;
        }
    return 0;
}

static bool device_mac(void)
{
    uint8_t uid[16] = {0}, digest[SHA256_BLOCK_SIZE];
    if (drv_sfs_is_present())
        drv_sfs_read_uid_ex(uid, sizeof(uid));
    unsigned entropy = 0;
    for (unsigned i = 0; i < sizeof(uid); i++)
        entropy |= uid[i] != 0 && uid[i] != 255;
    if (!entropy) {
        drv_efuse_init();
        drv_efuse_read(0, uid, sizeof(uid));
        for (unsigned i = 0; i < sizeof(uid); i++)
            entropy |= uid[i] != 0 && uid[i] != 255;
    }
    if (!entropy)
        return false;
    SHA256_CTX hash;
    sha256_init(&hash);
    sha256_update(&hash, uid, sizeof(uid));
    sha256_final(&hash, digest);
    memcpy(mac, digest, sizeof(mac));
    mac[5] |= 0xc0;
    return true;
}

static void ble_event(uint16_t id, const omble_evt_t *event)
{
    if (id == OB_GAP_EVT_CONNECTED) {
        connected = true;
        connection = event->gap.conn_idx;
        start_advertising = false;
        const ob_gap_conn_parameter_t fast = {12, 20, 0, 500};
        (void)ob_gap_conn_param_request(connection, &fast);
    } else if (id == OB_GAP_EVT_DISCONNECTED) {
        connected = false;
        elink_disconnect();
        start_advertising = true;
    } else if (id == OB_GAP_EVT_ADV_STATE_CHANGED && !connected &&
               event->gap.adv_state_changed.adv_idx == 0) {
        unsigned state = event->gap.adv_state_changed.state;
        if (state >= OB_GAP_ADV_ST_STOPPED_BY_TIMEOUT &&
            state <= OB_GAP_ADV_ST_STOPPED_UNEXPECTED)
            start_advertising = true;
    } else if (id == OB_GATTS_EVT_READ_REQ) {
        const ob_gatts_evt_read_req_t *request = &event->gatt.read_req;
        const uint8_t *bytes = NULL;
        size_t length = 0;
        uint16_t mv =
#ifdef EL_CLOCK_PARTIAL_TEST
            board_display_battery();
#else
            board_battery();
#endif
        uint8_t volts[] = {mv & 255, mv >> 8};
        if (request->att_hdl == service_handle + 2)
            length = elink_reply(&bytes);
        else if (request->att_hdl == service_handle + 4) {
            bytes = volts;
            length = sizeof(volts);
        }
        if (!bytes || request->offset > length)
            ob_gatts_read_response(connection, 0x07, NULL, 0);
        else
            ob_gatts_read_response(connection, 0, bytes + request->offset, length - request->offset);
    } else if (id == OB_GATTS_EVT_WRITE_REQ) {
        const ob_gatts_evt_write_req_t *request = &event->gatt.write_req;
        unsigned result = request->att_hdl != service_handle + 2 ? 0x03 :
            elink_command(request->data, request->len) ? 0 : 0x0d;
        ob_gatts_write_response(connection, result);
    }
}

static bool init_ble(void)
{
    static const uint8_t service[] = {0x00, 0xff}, control[] = {0x01, 0xff}, volts[] = {0x02, 0xff};
    static const ob_gatt_item_t items[] = {
        {ob_att_char_def, OB_UUID_16BIT, OB_ATT_PROP_READ},
        {control, OB_UUID_16BIT, OB_ATT_PROP_READ | OB_ATT_PROP_WRITE},
        {ob_att_char_def, OB_UUID_16BIT, OB_ATT_PROP_READ},
        {volts, OB_UUID_16BIT, OB_ATT_PROP_READ}
    };
    static const ob_gatt_serv_t definition = {service, OB_UUID_16BIT, 4, items};
    ob_event_callback_reg(ble_event);
    if (ob_gatts_add_service(&definition, &service_handle))
        return false;
    advertising = (ob_adv_param_t){.own_addr_type = OB_ADV_ADDR_TYPE_RANDOM, .local_addr = mac,
        .prim_phy = OB_ADV_PHY_1M, .secd_phy = OB_ADV_PHY_1M, .filter_policy = OB_ADV_FILTER_NONE,
        .prim_ch_map = OB_ADV_CH_ALL, .prim_intv_min = 0x640, .prim_intv_max = 0x660,
        .adv_properties = OB_ADV_PROP_LEGACY_IND};
    int n = om_snprintf((char *)adv_name + 2, sizeof(adv_name) - 2,
                     "ELINK-BWR-%02X%02X%02X", mac[2], mac[1], mac[0]);
    adv_name[0] = n + 1;
    adv_name[1] = 9;
    name = (ob_data_t){adv_name, n + 2};
    return true;
}

static void tick(evt_timer_t *timer, void *context)
{
    (void)timer; (void)context;
}

__RAM_CODES("APP")
int main(void)
{
    drv_pmu_pin_io13_reset_mode_enable(true);
    drv_wdt_init(60000);
    drv_pmu_dcdc_enable(true);
    drv_pmu_select_32k(PMU_32K_SEL_RC);
    pin_init(PIN_ENABLE, true, false);
    pin_init(PIN_RESET, true, false);
    pin_init(PIN_CLK, true, false);
    pin_init(PIN_MOSI, true, false);
    pin_init(PIN_CS, true, true);
    pin_init(PIN_DC, true, false);
    pin_init(PIN_BUSY, false, false);
    drv_rf_init();
    evt_init();
    evt_timer_init();
    nvds_init(0);
    struct ob_stack_param parameters = {.max_connection = OB_LE_HOST_CONNECTION_NB,
        .max_ext_adv_set = OB_LE_HOST_ADV_SET_NUM, .max_att_mtu = 247,
        .max_gatt_serv_num = OB_LE_HOST_MAX_GATT_SERV_NUM,
        .max_gatt_write_cache = OB_LE_HOST_ATT_WRITE_CACHE_SIZE,
        .smp_sc_support = OB_LE_HOST_SC_PAIRING};
    omble_init(&parameters);
    if (!device_mac() || !init_ble())
        for (;;)
            __WFI();
    om_error_t rtc = drv_rtc_init(OM_RTC);
    rtc_valid = rtc == OM_ERROR_OK || rtc == OM_ERROR_BUSY;
    if (rtc_valid) {
        drv_rtc_register_second_isr_callback(OM_RTC, NULL);
        NVIC_ClearPendingIRQ(RTC_1HZ_IRQn);
        OM_RTC->CR &= ~(RTC_AIE_0_MASK | RTC_AE_0_MASK);
    }
    drv_adc_register_isr_callback(adc_complete);
    elink_init(mac);
    /* Idle sleep preserves both frame buffers and the SSD1680 GPIO state. */
    pm_sleep_enable(true);
    __enable_irq();
    evt_timer_set(&service_timer, 100, EVT_TIMER_REPEAT, tick, NULL);
    uint32_t last_ticks = drv_pmu_timer_cnt_get(), fraction = 0, adv_next = 0;
    for (;;) {
        uint32_t ticks = drv_pmu_timer_cnt_get();
        uint64_t scaled = (uint64_t)(ticks - last_ticks) * 1000 + fraction;
        last_ticks = ticks;
        now += scaled / 32768u;
        fraction = scaled % 32768u;
        drv_wdt_keep_alive();
        evt_schedule();
        if (start_advertising && (int32_t)(now - adv_next) >= 0) {
            start_advertising = ob_gap_adv_start(0, &advertising, &flags, &name) != 0;
            adv_next = now + 500;
        }
        poll_adc();
        elink_poll(now);
        OM_CRITICAL_BEGIN();
        if (!evt_get_all() && !elink_panel_active()) {
            SCB->SCR &= ~SCB_SCR_SLEEPDEEP_Msk;
            pm_sleep(PM_STATUS_IDLE);
        }
        OM_CRITICAL_END();
    }
}
