"""Build a standalone browser renderer from the already staged firmware sources."""
import argparse
from pathlib import Path
import subprocess

here = Path(__file__).resolve().parent
root = here.parents[2]
parser = argparse.ArgumentParser()
parser.add_argument("firmware_build", type=Path)
parser.add_argument("output", type=Path)
args = parser.parse_args()
sdk = args.firmware_build.resolve() / "sdk"
src = sdk / "projects/elink213_om/src"
common = sdk / "common"
toolchain = root / "build/zig-0.13.0"
work = args.firmware_build.resolve() / "web-preview"
work.mkdir(exist_ok=True)
objects = []
for source in (here/"panel_preview.c", src/"product_assets.c", common/"om_printf.c"):
    obj = work / (source.stem+".o")
    subprocess.run([str(toolchain/"zig.exe"), "clang", "--target=wasm32-unknown-unknown", "-Oz",
                    "-ffreestanding", "-fno-builtin", "-nostdinc", "-isystem", str(toolchain/"lib/include"),
                    "-ffunction-sections", "-fdata-sections", "-DEL_CLOCK_PARTIAL_TEST", "-I"+str(here),
                    "-I"+str(src), "-I"+str(common), "-c", str(source), "-o", str(obj)], check=True)
    objects.append(str(obj))
subprocess.run([str(toolchain/"zig.exe"), "wasm-ld", "--no-entry", "--export-memory",
                "--export=render_preview", "--gc-sections", "--strip-all",
                *objects, "-o", str(args.output.resolve())], check=True)
