"""Build an app-only ELINK213 image for ZK_EL_OM6626_2.13_V1.1."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import datetime
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import shlex
import struct
import subprocess
import sys

HERE = Path(__file__).resolve().parent
NAME = "ELINK213-ZKC21V-OM6626-SSD1680-v0.1-test"
BASE = 0x404000
LIMIT = 0x42A000  # Preserve the factory app slot and everything above it.
USER_END = 0x500000


def import_file(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def array(name, values):
    rows = [", ".join(str(n) for n in values[i:i + 24]) for i in range(0, len(values), 24)]
    return f"static const uint8_t {name}[] = {{\n" + ",\n".join(rows) + "\n};"


def copy_pixel_sources(project, source, shared):
    legacy = source / "source/firmware"
    sys.path.insert(0, str(legacy))
    product = import_file(legacy / "product_build.py", "elink213_product")
    chars = product.REQUIRED + "ABCDEFGHIJKLMNOPQRSTUVWXYZ-%:'" + "年月周"
    fonts = [
        array("main_font", product.native_font(chars, 16, strong=True)),
        array("photo_font", product.native_font("0123456789", 32)),
        array("clock_digits", product.clock_digits(None)),
    ]
    almanac = json.loads((shared / "source/calendar/almanac.json").read_text(encoding="ascii"))
    terms = json.loads((shared / "source/calendar/holidays.json").read_text(encoding="utf-8"))["solarNames"]
    epoch = datetime.date(1970, 1, 1)
    entries = []
    for iso, year, month, leap in almanac["months"]:
        if iso >= "2019-12-01":
            day = (datetime.date.fromisoformat(iso) - epoch).days
            entries.append((day, year, (month - 1) | (128 if leap else 0)))
    lunar = ["static const struct { uint16_t day, year; uint8_t month; } lunar_months[] = {"]
    for day, year, month in entries:
        lunar.append(f"    {{{day}, {year}, {month}}},")
    lunar += ["};"]
    # Also emit an 83-byte bit-packed representation for the compact 1.5.48 build.
    deltas = [entries[i + 1][0] - entries[i][0] for i in range(len(entries) - 1)]
    if not set(deltas).issubset({29, 30}):
        raise ValueError("Unexpected lunar month length")
    bits = bytearray((len(deltas) + 7) // 8)
    for i, delta in enumerate(deltas):
        if delta == 30:
            bits[i >> 3] |= 1 << (i & 7)
    start_day, start_year, start_month = entries[0]
    end_year = max(y for _, y, _ in entries)
    leaps = [0] * (end_year - start_year + 1)
    for _, y, mo in entries:
        if mo & 128:
            leaps[y - start_year] = (mo & 127) + 1
    lunar_packed = [
        f"#define LUNAR_START_DAY {start_day}u",
        f"#define LUNAR_START_YEAR {start_year}u",
        f"#define LUNAR_START_MONTH {start_month}u",
        f"#define LUNAR_STEP_COUNT {len(deltas)}u",
        array("lunar_bits", bits),
        array("lunar_leaps", leaps),
    ]
    solar = ["static const uint8_t solar_days[][24] = {"]
    for year in range(2020, 2052):
        solar += ["    {" + ", ".join(map(str, almanac["solar"][str(year)])) + "},"]
    solar += ["};"]
    names = "static const char *const solar_names[] = {" + ", ".join(
        json.dumps(zh, ensure_ascii=False) for _, zh in terms
    ) + "};"
    (project / "pixel_assets.h").write_text("\n".join(fonts + lunar + lunar_packed + solar + [names, ""]), encoding="utf-8")
    labels = json.loads((source / "source/web/fonts/calendar-en.json").read_text(encoding="utf-8"))
    label_rows = []
    for key in ("months", "weekdays", "zodiac"):
        values = labels[key]
        label_rows.append(f"static const char en_{key}[][{1 + max(map(len, values))}] = {{" +
                          ", ".join(json.dumps(value) for value in values) + "};")
    (project / "calendar_labels.h").write_text(
        "\n".join(label_rows + product.clock_holiday_tables()) + "\n", encoding="utf-8")
    for name in ("calendar/english", "calendar/render", "clock/render"):
        input_file = legacy / f"modules/{name}.inc"
        target = project / f"modules/{name}.inc"
        target.parent.mkdir(parents=True, exist_ok=True)
        content = input_file.read_text(encoding="utf-8")
        content = re.sub(r'section\("[^"]+"\),', "", content)
        content = re.sub(r' __attribute__\(\(section\("[^"]+"\)\)\)', "", content)
        target.write_text(content, encoding="utf-8")


def run_clang(zig, make, work, env, toolchain, log):
    plan = subprocess.check_output([str(make), "-B", "V=1", "elink213_om.elf", "-n"],
                                   cwd=work, env=env, text=True, timeout=60)
    include = toolchain / "arm-none-eabi/include"
    clang_include = zig.parent / "lib/include"
    native_libs = toolchain / "arm-none-eabi/lib/thumb/v7e-m/nofp"
    gcc_lib = next((toolchain / "lib/gcc/arm-none-eabi").glob("*/thumb/v7e-m/nofp/libgcc.a"))
    compile_commands, objects = [], []
    for line in plan.splitlines():
        if not line.startswith("arm-none-eabi-gcc "):
            continue
        argv = shlex.split(line)
        target = argv[argv.index("-o") + 1]
        if target.endswith(".o"):
            (work / target).parent.mkdir(parents=True, exist_ok=True)
            objects.append(target)
            flags = ["-Oz" if flag == "-Os" else flag for flag in argv[1:]
                     if not flag.startswith(("-Wp,", "--specs="))
                     and flag not in ("-ggdb3", "-Wno-format-overflow", "-Wno-stringop-truncation")]
            if "-std=gnu99" in flags and any(flag.endswith(".S") for flag in flags):
                flags.remove("-std=gnu99")
            compile_commands.append([str(zig), "clang", "--target=thumbv7em-none-eabi",
                "-mfloat-abi=soft", "-fomit-frame-pointer", "-ffreestanding", "-nostdinc", "-isystem",
                str(clang_include), "-isystem", str(include), *flags])
    if not objects:
        raise ValueError("SDK Makefile did not produce a build plan")

    def run(command):
        return command, subprocess.run(command, cwd=work, env=env, stdout=subprocess.PIPE,
                                       stderr=subprocess.STDOUT, text=True, encoding="utf-8",
                                       errors="replace", timeout=90)

    def check(result):
        command, proc = result
        print(subprocess.list2cmdline(command), file=log)
        log.write(proc.stdout)
        log.flush()
        if proc.returncode:
            raise RuntimeError(proc.stdout[-5000:])

    with ThreadPoolExecutor(max_workers=4) as workers:
        for result in workers.map(run, compile_commands):
            check(result)
    rom = "../../../hal/device/om6626/rom_lib/current/GCC/rom_lib_ble_1peripheral.a"
    check(run([str(zig), "ld.lld", "-T", "linker_flash.ld", "-L.", "--gc-sections", "--icf=safe", "-N",
        "-Map=elink213_om.map", "-o", "elink213_om.elf", *objects, "--start-group",
        rom, str(native_libs / "libc.a"), str(native_libs / "libnosys.a"),
        str(native_libs / "libm.a"), str(gcc_lib), "--end-group"]))


def elf_image(elf, limit):
    data = elf.read_bytes()
    if data[:6] != b"\x7fELF\x01\x01":
        raise ValueError("Expected ELF32 little-endian output")
    program, sections = struct.unpack_from("<II", data, 28)
    ph_size, ph_num, sh_size, sh_num = struct.unpack_from("<HHHH", data, 42)
    if (ph_size, sh_size) != (32, 40):
        raise ValueError("Unexpected ELF table sizes")
    loads = [struct.unpack_from("<8I", data, program + i * ph_size) for i in range(ph_num)]
    headers = [struct.unpack_from("<10I", data, sections + i * sh_size) for i in range(sh_num)]
    found, symbols = {}, {}
    for _, kind, flags, _, offset, size, link, _, _, entsize in headers:
        if kind == 2:
            strings = headers[link][4]
            if entsize != 16:
                raise ValueError("Unexpected ELF symbol size")
            for at in range(offset, offset + size, 16):
                name, value = struct.unpack_from("<II", data, at)
                end = data.index(0, strings + name)
                symbols[data[strings + name:end].decode("ascii")] = value
        if not flags & 2 or kind == 8 or not size:
            continue
        bounds = [p for p in loads if p[0] == 1 and p[1] <= offset and offset + size <= p[1] + p[4]]
        if len(bounds) != 1:
            raise ValueError("Unmapped ELF section")
        p = bounds[0]
        address = p[3] + offset - p[1]
        if not BASE <= address < address + size <= limit:
            raise ValueError(f"Flash section out of bounds: {address:#x}, {size:#x}")
        for i, byte in enumerate(data[offset:offset + size]):
            if address + i in found:
                raise ValueError("Overlapping load bytes")
            found[address + i] = byte
    if min(found) != BASE:
        raise ValueError("Image does not start at the application address")
    image = bytes(found.get(address, 255) for address in range(BASE, max(found) + 1))
    start = symbols["__copy_table_start__"] - BASE
    end = symbols["__copy_table_end__"] - BASE
    if not 0 <= start < end <= len(image) or end - start != 36:
        raise ValueError("Invalid OM6626 startup copy table")
    for section, (src, dst, words) in zip(("ram_code", "ram_code_2", "ram_data"),
                                          struct.iter_unpack("<III", image[start:end])):
        length = 4 * words
        if (dst != symbols[f"__{section}_start__"] or
                dst + length != symbols[f"__{section}_end__"]):
            raise ValueError(f"Startup copies to an incorrect {section} range")
        if not length:
            continue
        segments = [p for p in loads if p[0] == 1 and p[2] <= dst and dst + length <= p[2] + p[4]]
        if len(segments) != 1:
            raise ValueError(f"No unique load segment for {section}")
        _, offset, vma, lma, *_ = segments[0]
        delta = dst - vma
        if (src != lma + delta or
                image[src-BASE:src-BASE+length] != data[offset+delta:offset+delta+length]):
            raise ValueError(f"Startup source bytes do not match {section}")
    return image, symbols


def ihex(image):
    def record(offset, kind, payload):
        row = bytes([len(payload)]) + offset.to_bytes(2, "big") + bytes([kind]) + payload
        return ":" + (row + bytes([-sum(row) & 255])).hex().upper()
    records, segment = [], None
    for start in range(0, len(image), 16):
        address = BASE + start
        if address >> 16 != segment:
            segment = address >> 16
            records.append(record(0, 4, segment.to_bytes(2, "big")))
        records.append(record(address & 65535, 0, image[start:start + 16]))
    return "\n".join(records + [record(0, 1, b""), ""])


def publish_images(raw, output, name, reference, dump):
    if BASE + len(raw) > LIMIT:
        if not dump:
            return False
        current = dump.read_bytes()
        if len(current) != USER_END - BASE:
            raise ValueError("Expected 0xFC000 readback bytes starting at 0x404000")
        sector_end = (len(raw) + 4095) & ~4095
        extra = current[LIMIT - BASE:sector_end]
        if current[:len(reference)] != reference and any(byte != 255 for byte in extra):
            raise ValueError("Requested sectors contain data outside the reference application")
    (output / (name + ".bin")).write_bytes(raw)
    (output / (name + ".hex")).write_text(ihex(raw), encoding="ascii")
    return True


def build(args):
    if args.clock_partial_test and not args.original_product:
        raise ValueError("The minute refresh trial requires the ELINK213 application")
    sdk, om, source, output = args.sdk.resolve(), args.om.resolve(), args.elink.resolve(), args.output.resolve()
    toolchain = args.toolchain.resolve()
    make = args.make.resolve()
    if output.exists() or not str(output).isascii():
        raise ValueError("Use a new ASCII output path")
    limit, reference = LIMIT, b""
    if args.reference_app:
        reference = args.reference_app.read_bytes()
        sp, reset = struct.unpack_from("<II", reference)
        if not (0x20000000 <= sp <= 0x20014000 and reset & 1 and BASE <= reset < BASE + len(reference)):
            raise ValueError("Expected an OM6626 application binary linked at 0x404000")
        limit = BASE + ((len(reference) + 4095) & ~4095)
        if not LIMIT < limit <= 0x431000:
            raise ValueError("Reference application outside the expected ZKC21 application range")
    elif args.readback:
        raise ValueError("Specify the currently installed application with --reference-app")
    helpers = om / "source/firmware"
    probe = import_file(helpers / "build_om6626_sdk.py", "om_sdk_probe")
    sdk_build = import_file(helpers / "build_elink42_sdk.py", "om_sdk_build")
    if "1.0.4316" not in (sdk / "ReleaseNotes_zh.txt").read_text(encoding="utf-8"):
        raise ValueError("Expected OnMicro SDK 1.0.4316")
    template = (sdk / probe.PROJECT / "Makefile").read_text(encoding="utf-8")
    library = Path("hal/device/om6626/rom_lib/current/GCC/rom_lib_ble_1peripheral.a")
    snapshot = output / "sdk"
    for path in probe.sdk_inputs(sdk, library):
        target = snapshot / path.relative_to(sdk)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, target)

    project = snapshot / "projects/elink213_om"
    work = project / "gcc"
    src = project / "src"
    src.mkdir(parents=True)
    work.mkdir()
    skip = {"verify.c", "protocol.c", "render.c"} if args.original_product else {
        "verify.c", "product_runtime.c", "product_platform.h"}
    skip.add("panel.c" if args.zkc21b else "panel_zkc21b.c")
    for path in HERE.iterdir():
        if path.suffix in (".c", ".h") and path.name not in skip:
            shutil.copyfile(path, src / path.name)
    copy_pixel_sources(src, source, om)
    image_name = NAME
    if args.original_product:
        prepare = import_file(HERE / "prepare_product.py", "elink213_platform_bindings")
        # The SDK also passes individual 16-bit MBR signature fields to SF DMA.
        # Keep the vendor's swap/verify sequence and current chip select intact.
        mbr = snapshot / "components/mbr/mbr.c"
        body = mbr.read_text(encoding="utf-8").replace('#include "om_driver.h"',
            '#include "om_driver.h"\n#include "flash_io.h"')
        for op in ("read", "write"):
            body = prepare.change(body, f"drv_sfs_{op}_sector_n(sector_n, ",
                                  f"el213_sf_{op}((sector_n << DRV_SF_SECTOR_SHIFT) + ", 2)
        mbr.write_text(body, encoding="utf-8")
        baseline = source / "build/firmware-1.5.48-status"
        version = "1.5.48"
        if args.classic_build:
            from package_ota import om_firmware_id
            baseline = args.classic_build
            classic = json.loads((baseline / "manifest.json").read_text(encoding="utf-8"))
            version = classic["version"]
            if not re.fullmatch(r"\d+\.\d+\.\d+", version) or version == "1.5.48":
                raise ValueError("Expected a new paired release version")
            model = "ZKC21B" if args.zkc21b else "ZKC21V"
            fid = bytes.fromhex(om_firmware_id(version, classic["firmware_id"], model))
            header = src / "product_platform.h"
            header.write_text(prepare.change(header.read_text(encoding="utf-8"),
                '#define BOOT_VERSION "V1.5.48"', f'#define BOOT_VERSION "V{version}"', 1), encoding="utf-8")
            target = src / "update.c"
            target.write_text(prepare.change(target.read_text(encoding="utf-8"),
                "0xc6,0xd8,0xed,0x1d", ",".join(f"0x{b:02x}" for b in fid), 1), encoding="utf-8")
        prepare.staging(source / "source/firmware", src, baseline / "manifest.json",
                        baseline / f"elink-bwr-{version}-app.bin", clock_partial=args.clock_partial_test or args.zkc21b,
                        version=version, model="ZKC21B" if args.zkc21b else "ZKC21V")
        image_name = "ELINK213-1.5.48-ZKC21V-OM6626-SSD1680-test"
        if args.clock_partial_test or args.zkc21b:
            image_name = "ELINK213-1.5.48-ZKC21V-OM6626-SSD1680-ClockPartial-T2"
            if args.classic_build:
                image_name = f"{model}-OM6626-{version}"
            # Use the same CCITT polynomial without the 512-byte lookup table.
            utils = snapshot / "common/om_utils.c"
            body = utils.read_text(encoding="utf-8")
            body, n = re.subn(r"static const uint16_t crc16tab\[256\]\s*=\s*\{[^}]+\};", "", body)
            if n != 1:
                raise ValueError("Expected SDK CRC16 table")
            body = prepare.replace_function(body, "uint16_t om_crc16_ccitt(", """uint16_t om_crc16_ccitt(uint16_t crc, const void *buf, unsigned len)
{
    const uint8_t *bytes = buf;
    while (len--) {
        uint8_t x = (crc >> 8) ^ *bytes++;
        x ^= x >> 4;
        crc = (crc << 8) ^ (x << 12) ^ (x << 5) ^ x;
    }
    return crc;
}""")
            utils.write_text(body, encoding="utf-8")
    probe.disable_startup_unwind(snapshot)
    probe.use_utc_rtc(snapshot)
    if args.zig:
        # The vendor GNU inline assembly uses register constraints Clang
        # cannot allocate. The library also supplies a portable C backend.
        sdk_build.replace_checked(snapshot / "components/crypto/micro_ecc/types.h", [
            ("\n#define OM_UECC_PLATFORM OM_UECC_ARM_THUMB2\n",
             "\n#define OM_UECC_PLATFORM OM_UECC_ARCH_OTHER\n", 1),
        ])
    # Disable unused peripheral drivers/ISRs via the SDK's own RTE switches
    # so the complete ELINK213 1.5.48 image fits strictly inside 0x404000..0x42A000.
    rte_path = snapshot / "hal/device/om6626/rom_lib/current/config/RTE_om6626.h"
    rte_disabled = ("RTE_USART0", "RTE_USART1", "RTE_OM24G", "RTE_DMA",
                    "RTE_SPI0", "RTE_SPI1", "RTE_I2C0", "RTE_TIM0",
                    "RTE_TIM1", "RTE_TIM2", "RTE_LP_TIM")
    rte_text = rte_path.read_text(encoding="utf-8")
    for macro in rte_disabled:
        updated, count = re.subn(rf"(#define\s+{macro}\s+)1\b", r"\g<1>0", rte_text)
        if count != 1:
            raise ValueError(f"Expected single RTE definition for {macro}")
        rte_text = updated
    rte_path.write_text(rte_text, encoding="utf-8")

    # Replace float/double calibration math in drv_adc.c with exact 64-bit integer
    # arithmetic (0 mV VBAT error, <= 0.2 degC temp error) to avoid pulling in libgcc soft-float.
    sdk_build.replace_checked(snapshot / "hal/driver/om6626/drv_adc.c", [
        ("        case ADC_CONTROL_DISABLE_CLOCK:",
         "        case ADC_CONTROL_DISABLE_CLOCK:\n            adc_env.busy = 0;", 1),
        ("""static int16_t drv_adc_temperature_calib_by_sw(uint16_t ret_raw)
{
    float ret, vt, gain_error, vos, vos_temp, gain;

    if (adc_env.use_efuse) {
        gain_error = 8192.0f / adc_env.cp_calib_value.gain_error;
        if (adc_env.cp_calib_value.vos >> 14 & 0x1) {
            vos = (int16_t)(adc_env.cp_calib_value.vos | (0x1 << 15)) / 16.0f;
        } else {
            vos = (int16_t)(adc_env.cp_calib_value.vos) / 16.0f;
        }
        if (adc_env.cp_calib_value.vos_temp >> 9 & 0x1) {
            vos_temp = (int16_t)(((adc_env.cp_calib_value.vos_temp << 2) | (0x3 << 12)) << 2) / 256.0f;
        } else {
            vos_temp = (int16_t)((adc_env.cp_calib_value.vos_temp << 2) << 2) / 256.0f;
        }
        gain = 3;
    } else {
        gain_error = 8192.0f / adc_env.ft_calib_value.data[adc_env.gain].gain_error;
        vos = (int16_t)adc_env.ft_calib_value.data[adc_env.gain].vos / 16.0f;
        vos_temp = (int16_t)(adc_env.ft_calib_value.data[adc_env.gain].vos_temp << 2) / 256.0f;
        gain = (ADC_GAIN_1_3 == adc_env.gain) ? 3 : 1;
    }

    vt = ((ret_raw / 16.0f) - vos) * 1.25f / 4096.0f / gain_error * gain;
    ret = vt * 1000 / 2.959f - vos_temp - 273;

    return (int16_t)(ret * 10);
}""",
         """static int16_t drv_adc_temperature_calib_by_sw(uint16_t ret_raw)
{
    int32_t ge, vos_raw, vt_raw, gain;

    if (adc_env.use_efuse) {
        ge = adc_env.cp_calib_value.gain_error;
        vos_raw = (adc_env.cp_calib_value.vos >> 14 & 0x1)
            ? (int16_t)(adc_env.cp_calib_value.vos | (0x1 << 15))
            : (int16_t)(adc_env.cp_calib_value.vos);
        vt_raw = (adc_env.cp_calib_value.vos_temp >> 9 & 0x1)
            ? (int16_t)(((adc_env.cp_calib_value.vos_temp << 2) | (0x3 << 12)) << 2)
            : (int16_t)((adc_env.cp_calib_value.vos_temp << 2) << 2);
        gain = 3;
    } else {
        ge = adc_env.ft_calib_value.data[adc_env.gain].gain_error;
        vos_raw = (int16_t)adc_env.ft_calib_value.data[adc_env.gain].vos;
        vt_raw = (int16_t)(adc_env.ft_calib_value.data[adc_env.gain].vos_temp << 2);
        gain = (ADC_GAIN_1_3 == adc_env.gain) ? 3 : 1;
    }

    int64_t num = (int64_t)((int32_t)ret_raw - vos_raw) * ge * gain * 12500000LL;
    int64_t t1 = num / (2959LL << 29);
    return (int16_t)(t1 - (vt_raw * 10) / 256 - 2730);
}""", 1),
        ("""static int16_t drv_adc_temperature_compen(drv_adc_temperature_compen_t *argu)
{
    float ret;

    int16_t ret_vbat = argu->vbat_data;
    int16_t ret_temp = argu->temp_data;

    if (adc_env.use_flash_ex_3) {
        float step_temp = adc_env.ft_calib_ex_3_value.temperature_vbat_3p3v - adc_env.ft_calib_ex_3_value.temperature_vbat_2p3v;
        ret = (3300 - ret_vbat) * (step_temp / 10.0f) / 1000.0f + ret_temp / 10.0f;
    } else {
        ret = (3300 - ret_vbat) * 0.3f / 0.2f / 1000.0f + ret_temp / 10.0f;
    }

    return (int16_t)(ret * 10);
}""",
         """static int16_t drv_adc_temperature_compen(drv_adc_temperature_compen_t *argu)
{
    int32_t ret_vbat = argu->vbat_data;
    int32_t ret_temp = argu->temp_data;
    int32_t step = adc_env.use_flash_ex_3
        ? (adc_env.ft_calib_ex_3_value.temperature_vbat_3p3v - adc_env.ft_calib_ex_3_value.temperature_vbat_2p3v)
        : 15;
    return (int16_t)(((3300 - ret_vbat) * step) / 1000 + ret_temp);
}""", 1),
        ("""static int16_t drv_adc_convert_channel_data(drv_adc_channel_t channel, uint16_t ret_raw)
{
    int16_t ret = 0;
    float k = 0;

    switch(channel) {
        case ADC_CH_TEMPERATURE:
            ret = drv_adc_temperature_calib_by_sw(ret_raw);
            break;
        case ADC_CH_VBAT:
            if (adc_env.use_flash_ex) {
                k = adc_env.ft_calib_ex_value.gain_error_vbat / 32768.0f;
                ret = (int16_t)(ret_raw * 3 * 1000 * k / 2048.0f + 0.5);
            } else {
                ret = (int16_t)(ret_raw * 3 * 1000 * 1.04286f / 2048.0f + 0.5);
            }
            break;
        default:
            if (ADC_MODE_SINGLE == adc_env.mode) {
                if ((ret_raw >> 15) == 0x1) {
                    ret = 0;
                } else {
                    if (ADC_GAIN_1 == adc_env.gain) {
                        /* fix digital bug : ret = ret / 1.25 * 3.3 */
                        ret = (int16_t)(ret_raw * 132000 / 102400.0f + 0.5);
                    } else {
                        ret = (int16_t)(ret_raw * 1000 / 2048.0f + 0.5);
                    }
                }
            } else {
                ret = (int16_t)(((ret_raw / 16) * 2 - 4096) * 1000 * 5 / 4 / 4096);
            }
            break;
    }

    return ret;
}""",
         """static int16_t drv_adc_convert_channel_data(drv_adc_channel_t channel, uint16_t ret_raw)
{
    int16_t ret = 0;

    switch(channel) {
        case ADC_CH_TEMPERATURE:
            ret = drv_adc_temperature_calib_by_sw(ret_raw);
            break;
        case ADC_CH_VBAT:
            if (adc_env.use_flash_ex) {
                ret = (int16_t)(((int64_t)ret_raw * 3000LL * adc_env.ft_calib_ex_value.gain_error_vbat + (1LL << 25)) >> 26);
            } else {
                ret = (int16_t)(((int64_t)ret_raw * 3128580LL + 1024000LL) / 2048000LL);
            }
            break;
        default:
            if (ADC_MODE_SINGLE == adc_env.mode) {
                if ((ret_raw >> 15) == 0x1) {
                    ret = 0;
                } else if (ADC_GAIN_1 == adc_env.gain) {
                    ret = (int16_t)(((int64_t)ret_raw * 132000LL + 51200LL) / 102400LL);
                } else {
                    ret = (int16_t)(((int32_t)ret_raw * 1000 + 1024) >> 11);
                }
            } else {
                ret = (int16_t)(((ret_raw / 16) * 2 - 4096) * 1000 * 5 / 4 / 4096);
            }
            break;
    }

    return ret;
}""", 1),
        ("""        float k = 0;
        float k_sum = 0;
        float delta = 0;""",
         """        int64_t k_q16 = 0;
        int64_t k_sum_q16 = 0;""", 1),
        ("""            float param = (float)(3300 - vbat_out_sum)/100.0f;
            if (adc_env.use_flash_ex_3) {
                float step_trim_1 = (float)(adc_env.ft_calib_ex_2_value.vbg_code_trim_1_vbat_3p3v - adc_env.ft_calib_ex_3_value.vbg_code_trim_1_vbat_2p3v) / 10.0f;
                float step_trim_3 = (float)(adc_env.ft_calib_ex_2_value.vbg_code_trim_3_vbat_3p3v - adc_env.ft_calib_ex_3_value.vbg_code_trim_3_vbat_2p3v) / 10.0f;
                vbg_code_trim_1_new = vbg_code_trim_1_new / GPADC_CALIB_VBG_NUM + step_trim_1 * param;
                vbg_code_trim_3_new = vbg_code_trim_3_new / GPADC_CALIB_VBG_NUM + step_trim_3 * param;
            } else {
                vbg_code_trim_1_new = vbg_code_trim_1_new / GPADC_CALIB_VBG_NUM + (-2.3f) * param;
                vbg_code_trim_3_new = vbg_code_trim_3_new / GPADC_CALIB_VBG_NUM + 10.8f * param;
            }

            k = (float)(vbg_code_trim_3_new - vbg_code_trim_1_new) /
                (adc_env.ft_calib_ex_2_value.vbg_code_trim_3_vbat_3p3v - adc_env.ft_calib_ex_2_value.vbg_code_trim_1_vbat_3p3v);

            delta = 8192.0f / gain_error * (k - 1);

            if (delta > 0.002f || delta < -0.002f) {
                out_of_range++;
            }

            k_sum += k;""",
         """            int32_t dv = 3300 - vbat_out_sum;
            int32_t s1 = adc_env.use_flash_ex_3
                ? (adc_env.ft_calib_ex_2_value.vbg_code_trim_1_vbat_3p3v - adc_env.ft_calib_ex_3_value.vbg_code_trim_1_vbat_2p3v)
                : -23;
            int32_t s3 = adc_env.use_flash_ex_3
                ? (adc_env.ft_calib_ex_2_value.vbg_code_trim_3_vbat_3p3v - adc_env.ft_calib_ex_3_value.vbg_code_trim_3_vbat_2p3v)
                : 108;
            vbg_code_trim_1_new = vbg_code_trim_1_new / GPADC_CALIB_VBG_NUM + (s1 * dv) / 1000;
            vbg_code_trim_3_new = vbg_code_trim_3_new / GPADC_CALIB_VBG_NUM + (s3 * dv) / 1000;

            int32_t ref_diff = adc_env.ft_calib_ex_2_value.vbg_code_trim_3_vbat_3p3v - adc_env.ft_calib_ex_2_value.vbg_code_trim_1_vbat_3p3v;
            k_q16 = ref_diff ? (((int64_t)(vbg_code_trim_3_new - vbg_code_trim_1_new) << 16) / ref_diff) : (1LL << 16);
            int64_t diff_q16 = k_q16 - (1LL << 16);
            if (diff_q16 < 0) diff_q16 = -diff_q16;
            if (8192LL * 500LL * diff_q16 > (int64_t)gain_error * (1LL << 16)) {
                out_of_range++;
            }

            k_sum_q16 += k_q16;""", 1),
        ("""        if (out_of_range > 3) {
            k_sum = k_sum / 5;
            gain_error_new = gain_error / k_sum;
        } else {""",
         """        if (out_of_range > 3 && k_sum_q16 > 0) {
            gain_error_new = (uint16_t)(((int64_t)gain_error * 5LL * (1LL << 16)) / k_sum_q16);
        } else {""", 1),
        ("""        case ADC_CONTROL_SET_CALIB_TEMPER:
            adc_env.calib_temper = *(float *)argu;
            break;
        case ADC_CONTROL_TEMPERATURE_COMPEN:
            ret = drv_adc_temperature_compen((drv_adc_temperature_compen_t *)argu);
            break;
        case ADC_CONTROL_GET_GAIN_ERROR:
            ret = REGR(&OM_GPADC->CALI_CFG, MASK_POS(GPADC_GAIN_ERR));
            break;
        case ADC_CONTROL_GET_VOS:
            ret = REGR(&OM_GPADC->CALI_CFG, MASK_POS(GPADC_VOS));
            break;
        case ADC_CONTROL_SET_AUTO_COMPEN:
            REGW(&OM_GPADC->CALI_CFG, MASK_1REG(GPADC_AUTO_COMPEN, (uint32_t)argu));
            break;""",
         """#ifdef ADC_CALIB_EN
        case ADC_CONTROL_SET_CALIB_TEMPER:
            adc_env.calib_temper = *(float *)argu;
            break;
        case ADC_CONTROL_TEMPERATURE_COMPEN:
            ret = drv_adc_temperature_compen((drv_adc_temperature_compen_t *)argu);
            break;
        case ADC_CONTROL_GET_GAIN_ERROR:
            ret = REGR(&OM_GPADC->CALI_CFG, MASK_POS(GPADC_GAIN_ERR));
            break;
        case ADC_CONTROL_GET_VOS:
            ret = REGR(&OM_GPADC->CALI_CFG, MASK_POS(GPADC_VOS));
            break;
        case ADC_CONTROL_SET_AUTO_COMPEN:
            REGW(&OM_GPADC->CALI_CFG, MASK_1REG(GPADC_AUTO_COMPEN, (uint32_t)argu));
            break;
#endif""", 1),
    ])
    sdk_build.replace_checked(snapshot / "common/om_printf.h", [
        ("#define PRINTF_SUPPORT_FLOAT", "/* integer formats only */", 1),
        ("#define PRINTF_SUPPORT_EXPONENTIAL", "/* integer formats only */", 1),
    ])
    # Replace the 1.9 KB full printf with a compact exact formatter covering
    # every unsigned/hex/string format specifier used by the firmware.
    (snapshot / "common/om_printf.c").write_text("""#include <stdarg.h>
#include <stddef.h>
#include <stdint.h>
#include "om_printf.h"

int om_vsnprintf(char *buffer, size_t count, const char *format, va_list va)
{
    size_t idx = 0;
    #define PUT(ch) do { char _c = (ch); if (buffer && count && idx < count - 1u) buffer[idx] = _c; idx++; } while (0)
    while (*format) {
        if (*format != '%') { PUT(*format++); continue; }
        format++;
        char pad = ' ';
        if (*format == '0') { pad = '0'; format++; }
        unsigned width = 0;
        while (*format >= '0' && *format <= '9')
            width = width * 10u + (unsigned)(*format++ - '0');
        char spec = *format ? *format++ : 0;
        if (spec == '%') {
            PUT('%');
        } else if (spec == 's') {
            const char *s = va_arg(va, const char *);
            if (s) while (*s) PUT(*s++);
        } else if (spec == 'u' || spec == 'X') {
            uint32_t v = va_arg(va, uint32_t);
            unsigned base = spec == 'X' ? 16u : 10u, n = 0;
            char tmp[10];
            do {
                unsigned d = v % base;
                tmp[n++] = (char)(d < 10u ? '0' + d : 'A' + d - 10u);
                v /= base;
            } while (v);
            while (n < width) { PUT(pad); width--; }
            while (n--) PUT(tmp[n]);
        }
    }
    if (buffer && count)
        buffer[idx < count ? idx : count - 1] = '\\0';
    return (int)idx;
}

int om_snprintf(char *buffer, size_t count, const char *format, ...)
{
    va_list va;
    va_start(va, format);
    int r = om_vsnprintf(buffer, count, format, va);
    va_end(va);
    return r;
}

int om_sprintf(char *buffer, const char *format, ...)
{
    va_list va;
    va_start(va, format);
    int r = om_vsnprintf(buffer, (size_t)-1, format, va);
    va_end(va);
    return r;
}
""", encoding="utf-8")
    linker = (sdk / probe.PROJECT / "linker_flash.ld").read_text(encoding="utf-8")
    linker = linker.replace("LENGTH = 1012K", f"LENGTH = {(limit - BASE) // 1024}K")
    linker = linker.replace("__STACK_SIZE = 0x800;", "__STACK_SIZE = 0x1800;")
    linker = linker.replace(".ram_data :", ".ram_data ALIGN(32) :")
    for region in (".stack", ".general_heap", ".ram_bss"):
        linker = linker.replace(f"{region} :", f"{region} (NOLOAD) :")

    # Preserve the SDK43 section order. GNU ld evaluates the address in
    # ".ram_data ALIGN(32)" from the preceding RAM location counter.
    marker = "    PROVIDE(__stack = __StackTop);"
    linker = linker.replace(marker, "    ASSERT(ADDR(.ram_data) == __ram_data_start__,"
                            ' "RAM data alignment mismatch")\n' + marker)
    (work / "linker_flash.ld").write_text(
        probe.omit_arm_unwind(linker).replace(
            "*(.ARM.exidx* .gnu.linkonce.armexidx.*)",
            "*(.ARM.exidx* .gnu.linkonce.armexidx.*) *(.eh_frame*)",
        ),
        encoding="utf-8",
    )

    logical = re.sub(r"\\\r?\n", " ", template)
    pathlist = re.search(r"^SOURCES\s*=\s*(.*)$", logical, re.M)[1].split()
    pathlist = [p for p in pathlist if not p.startswith("$(ROOT_DIR)projects/")]
    pathlist += ["$(ROOT_DIR)projects/elink213_om/src/" + p.name for p in sorted(src.glob("*.c"))]
    recipe = re.sub(r"(?ms)^SOURCES\s*=.*?(?=^# Includes)",
                    "SOURCES = " + " ".join(pathlist) + "\n\n", template)
    recipe = recipe.replace("PROJECT = ble_app_esl_tag_product", "PROJECT = elink213_om")
    recipe = recipe.replace("CONFIG_LIB_PRESET_BLE_ESL_TAG",
                            "CONFIG_LIB_PRESET_BLE_1PERIPHERAL EL_OM6626=1" +
                            (" EL_ORIGINAL_PRODUCT=1" if args.original_product else ""))
    recipe = recipe.replace("linker_ble_esl_tag.mk", "linker_ble_1peripheral.mk")
    recipe = recipe.replace("LDSCRIPT = $(ROOT_DIR)projects/ble_app_esl_tag_product/gcc/linker_flash.ld",
                            "LDSCRIPT = linker_flash.ld")
    recipe = recipe.replace("INCLUDES = \\", "INCLUDES = $(ROOT_DIR)projects/elink213_om/src \\")
    recipe += (f"\nCCFLAGS += {probe.NO_UNWIND_FLAGS} -DNDEBUG -fmacro-prefix-map=../../../=./\n"
               "LDLIBS += --specs=nosys.specs\n")
    if args.zkc21b:
        recipe += "CCFLAGS += -DEL_ZKC21B=1\n"
    if args.clock_partial_test or args.zkc21b:
        recipe += "CCFLAGS += -DEL_CLOCK_PARTIAL_TEST=1\n"
        recipe += ".build_elink213_om/projects/elink213_om/src/board.o: CCFLAGS += -Oz\n"
        recipe += ".build_elink213_om/common/om_utils.o: CCFLAGS += -Oz -flto -ffunction-sections -fdata-sections\n"
    if args.original_product and not args.zig:
        # Only optimize application modules together. Keep the SDK startup, radio
        # library and board initialization on the verified GCC14 recipe.
        for p in sorted(src.glob("*.c")):
            if p.name != "board.c":
                recipe += f".build_elink213_om/projects/elink213_om/src/{p.stem}.o: CCFLAGS += -Oz -flto\n"
        for group in ("components/%","hal/driver/om6626/%","common/om_printf"):
            recipe += f".build_elink213_om/{group}.o: CCFLAGS += -Oz -flto\n"
    (work / "Makefile").write_text(recipe, encoding="ascii")
    env = os.environ.copy()
    for key in ("CPATH", "C_INCLUDE_PATH", "LIBRARY_PATH", "GCC_EXEC_PREFIX", "COMPILER_PATH",
                "MAKEFLAGS", "MAKEFILES"):
        env.pop(key, None)
    env["PATH"] = os.pathsep.join([str(toolchain / "bin"), env["PATH"]])
    env["LC_ALL"] = "C"
    with (output / "build.log").open("w", encoding="utf-8") as log:
        if args.zig:
            run_clang(args.zig.resolve(), make, work, env, toolchain, log)
        else:
            sdk_build.run_native_make([str(make), "-B", "V=1", "elink213_om.elf"],
                                      work, env, toolchain, log)
    elf = work / "elink213_om.elf"
    raw, symbols = elf_image(elf, limit)
    if not 0x2000A000 <= symbols["frames"] <= 0x20012000 - 16000:
        raise ValueError("Framebuffers outside their reserved SRAM bank")
    if args.original_product and not (
        symbols["__ram_data_nonret_noninit_start__"] <= symbols["asset_ram"]
        < symbols["__ram_data_nonret_noninit_end__"] <= 0x20012000
    ):
        raise ValueError("Product assets outside their reserved SRAM bank")
    vectors = probe.check_vectors(raw, symbols)
    exported = publish_images(raw, output, image_name, reference, args.readback)
    protection = {"base": hex(BASE), "end_exclusive": hex(BASE + len(raw)),
                  "factory_app_start": hex(LIMIT), "link_limit": hex(limit),
                  "image_exported": exported, "source": "ELINK213 + OnMicro SDK 1.0.4316",
                  "activation": False, "device_tested": False}
    if reference:
        protection["reference_app_sha256"] = hashlib.sha256(reference).hexdigest()
    manifest = {**protection, "bytes": len(raw), "vectors": vectors,
                "original_elink213_application": args.original_product,
                "sha256": {p.name: probe.sha(p) for p in output.glob(image_name + ".*")}}
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--elink", default=Path("F:/AI/2.13-Elink"), type=Path)
    parser.add_argument("--om", default=Path("F:/AI/4.2-Elink"), type=Path)
    parser.add_argument("--sdk", type=Path)
    parser.add_argument("--toolchain", type=Path)
    parser.add_argument("--zig", type=Path, help="Use Zig 0.13's Clang and LLD with the ARM GCC sysroot")
    profile = parser.add_mutually_exclusive_group()
    profile.add_argument("--original-product", dest="original_product", action="store_true",
                         help="Keep ELINK213 1.5.48 application modules (default)")
    profile.add_argument("--prototype", dest="original_product", action="store_false",
                         help="Build the archived hardware prototype")
    parser.set_defaults(original_product=True)
    parser.add_argument("--reference-app", type=Path, help="Current OM6626 application binary for extended-slot validation")
    parser.add_argument("--readback", type=Path, help="Current board's binary User readback starting at 0x404000")
    parser.add_argument("--make", type=Path, default=Path("C:/Strawberry/c/bin/mingw32-make.exe"))
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--clock-partial-test", action="store_true", help="Build the experimental SSD1680 minute-only refresh profile")
    parser.add_argument("--zkc21b", action="store_true", help="Build the JD79651 four-colour OM6626 board")
    parser.add_argument("--classic-build", type=Path, help="DA14585 build of the same paired release")
    settings = parser.parse_args()
    if settings.zkc21b and (not settings.original_product or not settings.classic_build or settings.clock_partial_test):
        parser.error("ZKC21B requires --classic-build and its own four-colour driver")
    settings.sdk = settings.sdk or settings.om / "SDK/Projects_OM6626_SDK_Rev4316"
    sdk43_toolchain = Path("C:/Program Files/OpenMV IDE/share/qtcreator/arm")
    if not settings.toolchain and not settings.zig and (sdk43_toolchain / "bin/arm-none-eabi-gcc.exe").is_file():
        settings.toolchain = sdk43_toolchain
    settings.toolchain = settings.toolchain or settings.om / "runtime/tools/arm-gnu-toolchain-13.2.Rel1-mingw-w64-i686-arm-none-eabi"
    build(settings)
