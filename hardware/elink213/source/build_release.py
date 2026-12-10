"""Build the three 2.13-inch hardware packages for a single release."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

from om6626.package_ota import package

ROOT = Path(__file__).resolve().parents[1]


def replace_one(path, old, new):
    source = path.read_text(encoding="utf-8")
    if source.count(old) != 1:
        raise ValueError(f"Unexpected upstream source in {path.name}: {old}")
    path.write_text(source.replace(old, new), encoding="utf-8")


def update_local_console(release, web):
    """Expose all three completed packages through the online firmware selector."""
    version = release.name
    images = [json.loads((release / f"{name}-{version}.ota.json").read_text(encoding="utf-8"))
              for name in ("ZKC21S-DA14585", "ZKC21V-OM6626", "ZKC21B-OM6626")]
    if any(image["version"] != version for image in images):
        raise ValueError("All three images must belong to the same release")
    relative = f"firmware/ELink-{version}.ota.json"
    for name in ("config.json", "firmware-versions.json"):
        path = web / name
        config = json.loads(path.read_text(encoding="utf-8"))
        versions = config["firmware_versions"] if name == "config.json" else config
        for image in images:
            fid = image["firmware_id"]
            if fid in versions and versions[fid] != version:
                raise ValueError(f"Firmware ID collision: {fid}")
            versions[fid] = version
            if name == "config.json":
                for key in ("native_reminder_list_firmware", "reminder_display_firmware"):
                    if fid not in config[key]:
                        config[key].append(fid)
        path.write_text(json.dumps(config, ensure_ascii=False, indent=2)+"\n",encoding="utf-8")
    (web / relative).write_text(json.dumps({"format":"elink-update-2", "version":version, "images":images},
                                          separators=(",", ":"))+"\n", encoding="utf-8")
    index = web / "index.html"
    body, count = re.subn(r'(<button id="ota-online"[^>]*?data-package=")[^"]+(" data-version=")[^"]+(">)[^<]+',
                           rf'\g<1>{relative}\g<2>{version}\g<3>加载在线固件', index.read_text(encoding="utf-8"))
    if count != 1:
        raise ValueError("Missing online firmware selector")
    index.write_text(body, encoding="utf-8")


def build_pair(version, classic, work, releases):
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError("Use a numeric firmware release version")
    destination = releases / version
    if destination.exists():
        raise FileExistsError(f"Release already exists: {destination}")
    work.mkdir(parents=True, exist_ok=False)
    staged = work / "classic-source"
    for folder in ("firmware", "backend", "tools", "fonts", "reference", "web/fonts"):
        shutil.copytree(classic / "source" / folder, staged / "source" / folder,
                        ignore=shutil.ignore_patterns("__pycache__"))
    firmware = staged / "source/firmware"
    zig = classic / "runtime/tools/zig-windows-x86_64-0.13.0/zig.exe"
    replace_one(firmware / "product_build.py", "root/'runtime/tools/zig-windows-x86_64-0.13.0/zig.exe'",
                f"Path({str(zig)!r})")
    replace_one(firmware / "product_build.py", "REQUIRED='0123456789BWRx. :/'",
                "REQUIRED='0123456789BWRx. :/ZKCV'")
    for name in ("product_ui.c", "build.py"):
        replace_one(firmware / name, "BWR 2.13 / 250x122", "ZKC21S / DA14585")
    # Bits 0..3 of the status reply identify the target. Leave retained clock settings alone.
    replace_one(firmware / "extension.s", "ldrb r1,[r0,#25]\n    movs r2,#224",
                "ldrb r1,[r0,#25]\n    movs r2,#227")
    da = work / "da14585"
    env = dict(os.environ, PYTHONUTF8="1", ZIG_GLOBAL_CACHE_DIR=str(work / "zig-cache"))
    python = classic / "runtime/venv/Scripts/python.exe"
    subprocess.run([str(python), "-B", str(firmware / "build.py"), "--version", version,
                    "--output", str(da)], env=env, check=True)
    om = work / "om6626"
    subprocess.run([sys.executable, "-B", str(ROOT / "source/om6626/build.py"), "--elink", str(classic),
                    "--clock-partial-test", "--classic-build", str(da), "--output", str(om)],
                   env=env, check=True)
    quad=work / "zkc21b"
    subprocess.run([sys.executable,"-B",str(ROOT/"source/om6626/build.py"),"--elink",str(classic),
                    "--zkc21b","--classic-build",str(da),"--output",str(quad)],env=env,check=True)
    # Exercise each controller's own machine code before creating either OTA.
    subprocess.run([str(python), "-B", "-m", "unittest", "discover",
                    "-s", str(classic / "source/tests"), "-p", "test_clock_balanced.py"],
                   env=dict(env, ELINK_TEST_FIRMWARE_DIR=str(da)), cwd=ROOT, check=True)
    subprocess.run([str(python), "-B", str(ROOT / "build/boot-audit/check_clock_strokes.py"),
                    str(om)], env=env, cwd=ROOT, check=True)
    legacy = da / f"elink-bwr-{version}.elink-update.json"
    subprocess.run([str(python),"-B",str(ROOT/"build/boot-audit/check_zkc21b.py"),str(quad)],env=env,cwd=ROOT,check=True)
    bundle = package(legacy, next(om.glob("*.bin")),next(quad.glob("*.bin")))
    if bundle["version"] != version:
        raise ValueError("Firmware version mismatch")
    releases.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=releases) as tmp:
        output = Path(tmp) / version
        output.mkdir()
        for target, image in zip(("ZKC21S-DA14585", "ZKC21V-OM6626","ZKC21B-OM6626"), bundle["images"], strict=True):
            path = output / f"{target}-{version}.ota.json"
            path.write_text(json.dumps(image, separators=(",", ":"))+"\n", encoding="utf-8")
            print(f"{target}: {image['firmware_id']} {image['sha256']}",flush=True)
        shutil.copyfile(next(om.glob("*.hex")), output / f"ZKC21V-OM6626-{version}.hex")
        shutil.copyfile(next(quad.glob("*.hex")), output / f"ZKC21B-OM6626-{version}.hex")
        output.rename(destination)
    return destination


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version")
    parser.add_argument("--classic", type=Path, default=Path("F:/AI/2.13-Elink"))
    parser.add_argument("--work", type=Path)
    parser.add_argument("--releases", type=Path, default=ROOT / "releases")
    args = parser.parse_args()
    work = (args.work or ROOT / "build" / ("release-" + args.version)).resolve()
    classic = args.classic.resolve()
    destination = build_pair(args.version, classic, work, args.releases.resolve())
    subprocess.run([str(classic / "runtime/venv/Scripts/python.exe"),
                    str(ROOT / "build/boot-audit/check-paired-home.py"), str(work),
                    str(destination), "--preview"], cwd=ROOT, check=True)
    web = ROOT / "build/pages-zkc21v-compat"
    samples = work / "yellow"
    subprocess.run([str(classic / "runtime/venv/Scripts/python.exe"), "-B",
                    str(ROOT / "build/boot-audit/check_yellow_pages.py"), str(work/"zkc21b"), str(samples)],
                   cwd=ROOT, check=True)
    shutil.copyfile(samples/"reminders.png", web/"assets"/"ZKC21B-reminders-1.5.54.png")
    subprocess.run([sys.executable,"-B",str(ROOT/"source/om6626/web-preview/build.py"),
                    str(work/"zkc21b"),str(web/"panel-preview-four.wasm")], check=True)
    update_local_console(destination, web)
    print(destination)
