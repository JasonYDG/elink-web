"""Regenerate English poetry PNGs and native BWR frames from config.json."""
import hashlib
import json
import struct
import zlib
from pathlib import Path

from PIL import Image, ImageDraw

WEB = Path(__file__).resolve().parents[1]


def caption_font():
    data = (WEB / "fonts/text-12.bin").read_bytes()
    magic, height, count = struct.unpack_from("<4sII", data)
    assert magic == b"ELF1" and height == 12
    glyphs = {}
    for i in range(count):
        code, offset, width = struct.unpack_from("<IIB", data, 12 + i * 9)
        if code >= 128:
            continue
        start = 12 + count * 9 + offset
        stride = (width + 7) // 8
        pixels = [(x, y) for y in range(height) for x in range(width)
                  if data[start + y * stride + x // 8] & (128 >> (x % 8))]
        if pixels:
            left = min(x for x, _ in pixels)
            advance = max(x for x, _ in pixels) - left + 2
            glyphs[chr(code)] = advance, [(x - left, y) for x, y in pixels]
        else:
            glyphs[chr(code)] = 3, []
    return glyphs


def draw_caption(image, text, glyphs):
    def width(line):
        return sum(glyphs[ch][0] for ch in line)

    lines = [""]
    for word in text.split():
        trial = (lines[-1] + " " + word).strip()
        if width(trial) <= image.width - 6:
            lines[-1] = trial
        else:
            lines.append(word)
    if len(lines) > 2 or any(width(line) > image.width - 6 for line in lines):
        raise ValueError(f"Caption is too wide for {image.width} px: {text}")
    top = image.height - 12 * len(lines) - 3
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, top, image.width - 1, image.height - 1), fill="white")
    for i, line in enumerate(lines):
        x = (image.width - width(line)) // 2
        for ch in line:
            advance, pixels = glyphs[ch]
            for dx, dy in pixels:
                draw.point((x + dx, top + 2 + 12 * i + dy), fill="black")
            x += advance
    return top


def main():
    manifest = WEB / "config.json"
    config = json.loads(manifest.read_text(encoding="utf-8"))
    glyphs = caption_font()
    for entry in config["gallery"]:
        english = entry["english"]
        if "caption" not in english:
            continue
        with Image.open(WEB / entry["path"]) as original:
            image = original.convert("RGB")
        top = draw_caption(image, english["caption"], glyphs)
        # Only the footer changes. Preserve calendar padding and all source art above it.
        frame = bytearray((WEB / entry["frame"]).read_bytes())
        for x in range(image.width):
            for y in range(top, image.height):
                pos = (249 - x) * 16 + y // 8
                bit = 128 >> (y % 8)
                frame[4000 + pos] &= 255 ^ bit
                if image.getpixel((x, y)) == (0, 0, 0):
                    frame[pos] &= 255 ^ bit
                else:
                    frame[pos] |= bit
        target = WEB / english["path"]
        target.parent.mkdir(parents=True, exist_ok=True)
        image.save(target)
        (WEB / english["frame"]).write_bytes(frame)
        english.update(sha256=hashlib.sha256(frame).hexdigest(), crc32=zlib.crc32(frame))
    manifest.write_bytes((json.dumps(config, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))


if __name__ == "__main__":
    main()
