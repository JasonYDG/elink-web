"""Stage the original ELINK213 application with OM6626 platform bindings."""
import hashlib
import json
from pathlib import Path
import re
import struct


def change(source, old, new, count=None):
    actual = source.count(old)
    if not actual or count is not None and count != actual:
        raise ValueError(f"ELINK213 baseline does not match platform binding: {old!r}")
    return source.replace(old, new)


def replace_function(source, signature, replacement):
    start = source.index(signature)
    offset = source.index("{", start)
    depth = 0
    for i in range(offset, len(source)):
        if source[i] == "{":
            depth += 1
        elif source[i] == "}":
            depth -= 1
            if depth == 0:
                return source[:start] + replacement + source[i + 1:]
    raise ValueError(f"Unclosed ELINK213 function: {signature}")


def four_colour_layout(name, body):
    """Apply ZKC21B paper colours at the original renderer's drawing sites."""
    substitutions = {
        "product_ui.c": [
            ('#include "status_layout.h"', '#include "status_layout.h"\n#include "yellow_paper.h"'),
            ('text(19,61,"ZKC21B / OM6626",0);', 'text(19,61,"ZKC21B / OM6626",0);yellow_paper(16,58,125,21);'),
        ],
        "modules/clock/render.inc": [
            ("text(12,4,t,0);", "text(12,4,t,0);yellow_paper(8,2,86,18);"),
        ],
        "modules/calendar/render.inc": [
            ("band(x+1,y,20,pitch,1);", "yellow_paper(x+1,y,20,pitch);"),
        ],
        "modules/calendar/photo.inc": [
            ("photo_label(2,t);", "photo_label(2,t);yellow_paper(174,0,76,19);"),
            ("en_photo();return;", "en_photo();yellow_paper(174,0,76,19);return;"),
        ],
        "modules/calendar/large_date.inc": [
            ("if(!date_glyph(atlas,stamps+i))return 0;\n        }\n    }\n    return 1;",
             "if(!date_glyph(atlas,stamps+i))return 0;\n        }\n    }\n    yellow_paper(136,118,102,3);\n    return 1;"),
        ],
        "reminders.c": [
            ('#include "status_layout.h"', '#include "status_layout.h"\n#include "yellow_paper.h"'),
            ("u32 hash=product_crc(0xffffffff,BW,4000);", "yellow_paper(5,5,78,20);\n    u32 hash=product_crc(0xffffffff,BW,4000);"),
            ("date_text(DIV(first+R->entries[slot].zone,86400),8,8);",
             "date_text(DIV(first+R->entries[slot].zone,86400),8,8);\n        yellow_paper(5,5,78,20);"),
        ],
    }
    for before, after in substitutions.get(name, ()):
        body = change(body, before, after, 1)
    return body


def staging(legacy, output, manifest, firmware, clock_partial=False, version="1.5.48", model="ZKC21V"):
    def read(name):
        return (legacy / name).read_text(encoding="utf-8")

    def write(name, body):
        path = output / name
        path.parent.mkdir(parents=True, exist_ok=True)
        if model == "ZKC21B":
            body = four_colour_layout(name, body)
        # The DA linker places sections at patch offsets. On OM6626 the same
        # functions and tables are ordinary garbage-collected image sections.
        body = re.sub(r'__attribute__\(\(section\("[^"]+"\)\)\)', "", body)
        body = re.sub(r'section\("[^"]+"\),', "", body)
        path.write_text(body, encoding="utf-8")

    def module(body, end):
        first = body.index("typedef unsigned char u8;")
        last = body.index(end, first)
        return body[:first] + '#include "product_platform.h"\n' + body[last:]

    ui = read("product_ui.c")
    if version != "1.5.48":
        ui = change(ui, "BWR 2.13 / 250x122", f"{model} / OM6626", 1)
    ui = change(ui, '#include "product_runtime.h"', '#include "product_platform.h"', 1)
    ui = re.sub(r'__attribute__\(\(section\("\.calendar_labels.code"\)\)\) void __aeabi_mem(?:clr|cpy)\([^\n]+\n', "", ui)
    ui = change(ui, "*(volatile u16 *)(0x07fd04dc+0x18)", "(board_battery()*128u+224u)/225u", 1)
    ui = change(ui, "(const u32 *)0x07fc7d6c", "product_term_seconds", 1)
    ui = change(ui, "const char *const *names=(const char *const *)0x07fc7dcc;", "const char (*names)[7]=product_term_names;", 1)
    ui = change(ui, "    __asm__ volatile(\"nop\\nnop\");\n", "", 1)
    ui = replace_function(ui, "unsigned product_refresh(void)", "")
    if clock_partial:
        # The SSD1680 performs the differential waveform in one activation.
        ui = change(ui, "(board_battery()*128u+224u)/225u", "(board_display_battery()*128u+224u)/225u", 1)
        ui = replace_function(ui, "    if(U->pending&&U->partial&&U->valid!=4)", "")
        ui = change(ui, "u32 p=product_battery_percent();char t[8];",
                    "u32 p=product_display_battery();char t[8];", 1)
    ui = change(ui, "CALL0(0x07fc3f68);CALL0(0x07fc40e8);CALL0(0x07fc4174);", "product_refresh_start();", 1 if clock_partial else 2)
    write("product_ui.c", ui)

    clock = read("modules/clock/schedule.inc")
    clock = change(clock, "*(volatile u32 *)0x07fd0564", "product_ota_busy")
    if clock_partial:
        # The RTC conversion in local_clock already handles both DST transitions.
        clock = change(clock, "dutch_dst();", "", 1)
        clock = change(clock, "    CALL0(LEDS_OFF);CALL0(0x07fc3f04);",
                       "    if(!(flags&128)&&S[7]==0&&U->valid==1&&U->view==0&&"
                       "U->date==date&&U->hour==E[9]&&U->minute==E[10])return;\n"
                       "    CALL0(LEDS_OFF);CALL0(0x07fc3f04);", 1)
        clock = change(clock, "product_battery(STATUS_BATTERY_X,4,1);",
                       "product_clock_battery_hold(!(flags&128)&&U->valid==1&&U->view==0&&"
                       "U->date==date&&U->hour==E[9]);\n"
                       "            product_battery(STATUS_BATTERY_X,4,1);", 1)
    clock = change(clock, "CALL0(LEDS_OFF);CALL0(0x07fc3f04);", "product_prepare_render();", 1)
    clock = change(clock, "CALL0(0x07fc3f68);CALL0(0x07fc40e8);CALL0(0x07fc4174);CALL0(0x07fd1480);",
                   "product_refresh_start();" if clock_partial else "product_frame_refresh();", 1)
    write("modules/clock/schedule.inc", clock)
    for item in ("modules/clock/render.inc", "modules/calendar/english.inc",
                 "modules/calendar/render.inc", "modules/calendar/photo.inc", "status_layout.h"):
        write(item, read(item))

    dates = read("modules/calendar/large_date.inc")
    dates = change(dates, "((unsigned (*)(u32,unsigned,void *))0x07fc6829)", "product_atlas_read", 1)
    dates = change(dates, "(const u32 *)0x07fd19a0", "(const u32 *)product_boot_art", 1)
    dates = replace_function(dates, "u32 date_bank(void)", "u32 date_bank(void){return DATE_ATLAS_OFFSET;}")
    write("modules/calendar/large_date.inc", dates)

    album = module(read("modules/image/album.c"), "#define CODE")
    album = change(album, "#define A ((volatile struct Album *)0x07fd2140)",
                   "static volatile struct Album album_state;\n#define A (&album_state)", 1)
    album = change(album, "#define CODE ", "#define READ product_storage_read\n#define ERASE product_storage_erase\n#define CODE ", 1)
    album = change(album, "*(volatile u32 *)0x07fd0564", "product_ota_busy")
    album = change(album, "CALL0(0x07fc42e8);", "")
    album = change(album, "CALL0(0x07fc31c8);", "", 1)
    album = change(album, "((unsigned (*)(void))0x07fc6891)()", "product_storage_id()", 1)
    album = change(album, "if(n!=2)return 1;if(!album_initialize())return 6;",
                   "if(n!=2)return 1;if(!product_storage_available(true)||!album_initialize())return 6;", 1)
    write("album.c", album)

    reminder = module(read("modules/reminder/reminders.c"), "#define EXTRA")
    reminder = re.sub(r"\bMAIN\b", "REMINDER_CODE", reminder)
    reminder = change(reminder, '#include "../../status_layout.h"', '#include "status_layout.h"', 1)
    reminder = change(reminder, "#define EXTRA ", "#define READ product_storage_read\n#define WRITE product_storage_write\n#define ERASE product_storage_erase\n#define EXTRA ", 1)
    reminder = change(reminder, "#define R ((volatile struct Rem *)0x07fc8500)",
                      "static volatile struct Rem reminder_state;\n#define R (&reminder_state)", 1)
    reminder = change(reminder, "#define TIMER ((unsigned (*)(unsigned,void (*)(unsigned)))0x07fc27f5)", "#define TIMER product_timer", 1)
    reminder = re.sub(r'^#define (DIV|TEXT|FORMAT) .*\n', '', reminder, flags=re.M)
    reminder = replace_function(reminder, "void product_publish(", "")
    reminder = replace_function(reminder, "void product_frame_refresh(", "")
    # Remove attributes left behind by replacing their sole definition.
    reminder = re.sub(r'^__attribute__\(\(section\("[^"]+"\),noinline\)\) \n', '', reminder, flags=re.M)
    reminder = replace_function(reminder, "static void led_sleep(", "")
    reminder = change(reminder, "    led_sleep(!on);\n", "", 1)
    reminder = change(reminder, "*(volatile u32 *)0x07fd0564", "product_ota_busy")
    reminder = change(reminder, "    else CALL0(0x07fc42e8);\n", "", 1)
    reminder = change(reminder, "CALL0(0x07fc42e8);", "")
    reminder = change(reminder, "CALL0(0x07fc6990);", "", 1)
    reminder = change(reminder, "((unsigned (*)(void))0x07fc6891)()", "product_storage_id()", 1)
    reminder = change(reminder, "product_ink(0x07fc7eb4,", "product_ink(SMALL,", 1)
    reminder = change(reminder, "((void (*)(unsigned,unsigned,unsigned))0x07fc4ff5)(2,0x300,!on);", "product_board_led(on);", 1)
    reminder = change(reminder, "((void (*)(unsigned))0x07fc2831)(R->blink_timer);",
                      "product_timer_cancel(R->blink_timer);", 1)
    reminder = change(reminder, "        R->writing=0;ERASE(addr(slot),8192);",
                      "        if(!product_storage_available(true))return 6;\n"
                      "        R->writing=0;ERASE(addr(slot),8192);", 1)
    reminder = change(reminder, "u8 h[177];READ(addr(slot),177,h);",
                      "u8 h[177];if(READ(addr(slot),177,h)!=177)for(unsigned i=0;i<177;i++)h[i]=255;", 1)
    write("reminders.c", reminder)

    info = json.loads(manifest.read_text(encoding="utf-8"))
    raw = firmware.read_bytes()
    if info["version"] != version or hashlib.sha256(raw).hexdigest() != info["app_sha256"]:
        raise ValueError(f"Expected the verified ELINK213 {version} application assets")
    source_offset = info["large_date"]["atlas_offset"]
    count = info["large_date"]["glyph_count"]
    offset = 0x1000
    glyph_directory = 3 * 333 + 19 * 9
    # The DA image also fits some compressed glyphs into padding before
    # the atlas. Move all referenced blocks into one read-only section.
    indexed_bytes = glyph_directory + 3 * count + 2 * (38 + 26)
    atlas = bytearray(raw[source_offset:source_offset + indexed_bytes])
    locations = {}
    for i in range(count):
        entry = glyph_directory + 3 * i
        position, length = struct.unpack_from("<HB", atlas, entry)
        if not length or position + length > len(raw):
            raise ValueError("Invalid date glyph in the original image")
        key = position, length
        if key not in locations:
            locations[key] = offset + len(atlas)
            atlas.extend(raw[position:position + length])
        struct.pack_into("<H", atlas, entry, locations[key])
    size = len(atlas)
    labels = (manifest.parent / "calendar_labels.h").read_text(encoding="utf-8")
    labels = change(labels, "((const u8 *)0x07fc9190)", "product_contour", 1)
    labels = 'extern const u8 *const product_contour;\n' + labels
    labels += f"\n#define DATE_ATLAS_OFFSET {offset}u\n"
    labels += f"#define DATE_ATLAS_SIZE {size}u\n#define DATE_GLYPH_COUNT {count}u\n"
    write("calendar_labels.h", labels)
    asset = int(info["state_file_offset"], 16) + 32
    term_names = bytearray()
    for addr in struct.unpack_from("<24I", raw, 0x7dcc):
        pos = addr - 0x7fc0000
        if not 0 <= pos < len(raw):
            raise ValueError("Unexpected source address for solar term")
        encoded = raw[pos:raw.index(0, pos)]
        if len(encoded) >= 7:
            raise ValueError("Solar term name exceeds 6 UTF-8 bytes")
        term_names.extend(encoded + bytes(7 - len(encoded)))
    sections = {
        "product_font_small": raw[0x7eb4:0x7eb4+info["small_font_bytes"]],
        "product_font_main": raw[0xa48c:0xa48c+info["bold_font_bytes"]],
        "product_clock_digits": raw[0xc3c4:0xc498],
        "product_photo_days": raw[0xb780:0xb780+31*6],
        "product_contour": raw[0x9190:0x9190+152],
        "product_boot_art": raw[asset:asset+320],
        "atlas": bytes(atlas),
        "product_term_seconds": raw[0x7d6c:0x7d6c+96],
        "product_term_names": bytes(term_names),
    }
    packed = bytearray()
    offsets = {}
    for name, data in sections.items():
        while len(packed) & 3:
            packed.append(0)
        offsets[name] = len(packed)
        packed.extend(data)
    unpacked_bytes = bytes(packed)

    import zlib
    # The fonts and the date atlas have different byte frequencies. Independent
    # Huffman tables save flash without changing any decompressed resource.
    boundaries = [0, offsets["product_clock_digits"], len(packed)] if clock_partial else [0, len(packed)]
    compressed = bytearray()
    calls = []
    for start, stop in zip(boundaries,boundaries[1:]):
        comp_obj = zlib.compressobj(level=9, wbits=-15)
        data = unpacked_bytes[start:stop]
        block = comp_obj.compress(data) + comp_obj.flush()
        if (block[0] & 7) != 5 or zlib.decompress(block, -15) != data:
            raise ValueError("Asset deflate round-trip verification failed")
        calls.append(f"    unpack_assets(asset_deflate+{len(compressed)},asset_ram+{start});")
        compressed.extend(block)

    rows = [
        '#include "product_platform.h"',
        "#include <string.h>",
        "#ifdef EL_OM6626",
        f'u8 asset_ram[{len(unpacked_bytes)}] __attribute__((section(".ram_data_nonret_noninit"), aligned(4), used, externally_visible));',
        "#else",
        f"static u8 asset_ram[{len(unpacked_bytes)}] __attribute__((aligned(4)));",
        "#endif",
        "static const u8 asset_deflate[] = {",
    ]
    rows.extend("    " + ",".join(map(str, compressed[i:i+24])) + "," for i in range(0, len(compressed), 24))
    rows.append("};")
    for name in ("product_font_small", "product_font_main", "product_clock_digits",
                 "product_photo_days", "product_contour", "product_boot_art"):
        rows.append(f"const u8 *const {name} = asset_ram + {offsets[name]};")
    rows.append(f"const u32 *const product_term_seconds = (const u32 *)(asset_ram + {offsets['product_term_seconds']});")
    rows.append(f"const char (*const product_term_names)[7] = (const char (*)[7])(asset_ram + {offsets['product_term_names']});")
    rows.append("""
typedef struct { const u8 *src; u32 bits; unsigned cnt; } BitStream;
typedef struct { u16 count[16]; u16 sym[288]; } Huff;

static unsigned get_bits(BitStream *bs, unsigned n){
    while(bs->cnt<n){bs->bits|=(u32)(*bs->src++)<<bs->cnt;bs->cnt+=8;}
    unsigned v=bs->bits&((1u<<n)-1u);bs->bits>>=n;bs->cnt-=n;return v;
}
static void build_huff(Huff *h,const u8 *lens,unsigned n){
    u16 offs[16];
    memset(h->count,0,sizeof(h->count));
    for(unsigned i=0;i<n;i++)h->count[lens[i]]++;
    h->count[0]=0;
    u16 sum=0;
    for(unsigned i=1;i<16;i++){offs[i]=sum;sum+=h->count[i];}
    for(unsigned i=0;i<n;i++)if(lens[i])h->sym[offs[lens[i]]++]=(u16)i;
}
static unsigned decode_sym(BitStream *bs,const Huff *h){
    int code=0,first=0,idx=0;
    for(unsigned len=1;len<16;len++){
        code|=(int)get_bits(bs,1);
        int cnt=h->count[len];
        if(code-cnt<first)return h->sym[idx+(code-first)];
        idx+=cnt;first=(first+cnt)<<1;code<<=1;
    }
    return 0;
}
static void unpack_assets(const u8 *input,u8 *dst){
    static const u8 order[19]={16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15};
    BitStream bs={input,0,0};
    Huff lit,dist;
    u8 lens[320];
    (void)get_bits(&bs,3);
    unsigned hlit=get_bits(&bs,5)+257,hdist=get_bits(&bs,5)+1,hclen=get_bits(&bs,4)+4;
    memset(lens,0,19);
    for(unsigned i=0;i<hclen;i++)lens[order[i]]=(u8)get_bits(&bs,3);
    build_huff(&lit,lens,19);
    for(unsigned i=0;i<hlit+hdist;){
        unsigned s=decode_sym(&bs,&lit);
        if(s<16){lens[i++]=(u8)s;continue;}
        unsigned rep=s==16?get_bits(&bs,2)+3:s==17?get_bits(&bs,3)+3:get_bits(&bs,7)+11;
        u8 val=s==16?lens[i-1]:0;
        while(rep--)lens[i++]=val;
    }
    build_huff(&lit,lens,hlit);
    build_huff(&dist,lens+hlit,hdist);
    for(;;){
        unsigned s=decode_sym(&bs,&lit);
        if(s<256){*dst++=(u8)s;}
        else if(s==256)break;
        else{
            s-=257;
            unsigned len;
            if(s==28)len=258;
            else if(s<8)len=s+3;
            else{unsigned eb=(s-4)>>2;len=(((4+(s&3))<<eb)+3)+get_bits(&bs,eb);}
            unsigned d=decode_sym(&bs,&dist);
            unsigned off=d<4?d+1:(((2+(d&1))<<((d-2)>>1))+1)+get_bits(&bs,(d-2)>>1);
            while(len--){u8 b=dst[-(int)off];*dst++=b;}
        }
    }
}
""")
    rows.extend(["void product_assets_init(void){", *calls, "}"])
    rows.append(f"""
unsigned product_atlas_read(u32 address, unsigned length, void *out){{
    if(address<{offset} || address-{offset}>{len(atlas)}u ||
       length>{len(atlas)}u-(address-{offset}))return 0;
    memcpy(out,asset_ram+{offsets["atlas"]}+address-{offset},length);
    return length;
}}
""")
    # This file already targets the OM6626. Its SRAM section is consumed by
    # the OM linker and must survive the DA-specific section cleanup above.
    (output / "product_assets.c").write_text("\n".join(rows), encoding="utf-8")
