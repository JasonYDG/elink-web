"""Trace the released Cortex-M4 image with the two OM6626 SRAM aliases."""
import ctypes
import struct
import sys
import zlib
from pathlib import Path

from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB
from unicorn import Uc, UcError, UC_ARCH_ARM, UC_MODE_MCLASS, UC_MODE_THUMB, UC_PROT_ALL
from unicorn import UC_HOOK_CODE, UC_HOOK_MEM_INVALID
from unicorn.arm_const import *

ROOT = Path(__file__).resolve().parents[2]
BASE = 0x404000
APP_END = 0x500000


def load_hex(path):
    data = bytearray()
    upper = 0
    for line in path.read_text('ascii').splitlines():
        r = bytes.fromhex(line[1:])
        assert line.startswith(':') and sum(r) % 256 == 0 and len(r) == r[0] + 5
        count, offset, kind = struct.unpack_from('>BHB', r)
        if kind == 4:
            upper = int.from_bytes(r[4:-1], 'big') << 16
        elif kind == 0:
            assert upper + offset == BASE + len(data)
            data += r[4:-1]
        else:
            assert kind == 1 and count == 0
    return bytes(data)


def load_symbols(path):
    elf = path.read_bytes()
    table = struct.unpack_from('<I', elf, 32)[0]
    step, num = struct.unpack_from('<HH', elf, 46)
    sections = [struct.unpack_from('<10I', elf, table + i * step) for i in range(num)]
    symbols = {}
    for _, kind, _, _, offset, size, link, _, _, entsize in sections:
        if kind != 2:
            continue
        strings = sections[link][4]
        for index in range(offset, offset + size, entsize):
            name, addr, size, info = struct.unpack_from('<IIIb', elf, index)
            pos = strings + name
            name = elf[pos:elf.index(b'\0', pos)].decode()
            if name and not name.startswith('$'):
                symbols[name] = (addr, size, info)
    return symbols


class Device:
    def __init__(self, build, path):
        self.syms = load_symbols(ROOT / 'build' / build / 'sdk/projects/elink213_om/gcc/elink213_om.elf')
        self.code = load_hex(path)
        self.bin = path.with_suffix('.bin')
        if self.bin.exists():
            assert self.code == self.bin.read_bytes()
        self.sp, self.entry = struct.unpack_from('<II', self.code)
        assert self.entry == self.syms['Reset_Handler'][0] and self.sp == self.syms['__StackTop'][0]
        self.u = u = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
        u.ctl_set_cpu_model(UC_CPU_ARM_CORTEX_M4)
        self.ram = ctypes.create_string_buffer(b'\xa5' * 0x14000)
        for addr in [0x00200000, 0x20000000]:
            u.mem_map_ptr(addr, 0x14000, UC_PROT_ALL, ctypes.addressof(self.ram))
        u.mem_map(0x400000, 0x100000)
        u.mem_write(0x400000, b'\xff' * 0x100000)
        u.mem_write(BASE, self.code)
        for addr,size in [(0x40000000,0x100000),(0x41200000,0x1000),(0xe000e000,0x1000),(0xe0042000,0x1000)]:
            u.mem_map(addr,size)
        u.mem_write(0xe004200c,struct.pack('<I',1))  # Cache reports enabled.
        u.reg_write(UC_ARM_REG_XPSR, 0x01000000)
        u.reg_write(UC_ARM_REG_MSP, self.sp)
        self.stop_address = APP_END - 0x100
        self.marks = []
        self.hooks = []
        u.mem_write(self.stop_address, b'\x00\xbf')
        self.hook(self.stop_address, lambda u: u.emu_stop())
        def invalid(u, event, address, size, value, ctx):
            print(f'Invalid access #{event} at {address:#010x} size={size} pc={self.location()}')
            return False
        u.hook_add(UC_HOOK_MEM_INVALID, invalid)

    def addr(self, name):
        return self.syms[name][0] & ~1

    def location(self):
        pc = self.u.reg_read(UC_ARM_REG_PC)
        for name, (addr, size, info) in self.syms.items():
            if (info & 15) == 2 and addr & ~1 <= pc < (addr & ~1) + size:
                return f'{pc:#010x} {name}+{pc-(addr & ~1):#x}'
        return f'{pc:#010x}'

    def hook(self, where, fn):
        address = self.addr(where) if isinstance(where, str) else where
        def call(u, pc, size, ctx):
            fn(u)
        handle = self.u.hook_add(UC_HOOK_CODE, call, begin=address, end=address)
        self.hooks.append(handle)
        return handle

    def stub(self, name, fn=None):
        def handler(u):
            if fn:
                ret = fn(u)
                if ret is not None:
                    u.reg_write(UC_ARM_REG_R0, ret)
            u.reg_write(UC_ARM_REG_PC, u.reg_read(UC_ARM_REG_LR))
        return self.hook(name, handler)

    def execute(self, entry, expected, max_insns=8000000):
        self.u.emu_start(entry | 1, 0, count=max_insns)
        assert self.u.reg_read(UC_ARM_REG_PC) == expected, self.location()

    def reset_to_main(self):
        self.hook('SystemInit', lambda u: self.marks.append('SystemInit'))
        self.stub('SystemInitPost',lambda u:self.marks.append('SystemInitPost'))
        h = self.hook('main', lambda u: u.emu_stop())
        self.execute(self.entry, self.addr('main'))
        self.u.hook_del(h)
        assert struct.unpack('<I',self.u.mem_read(0xe000ed08,4))[0] == BASE
        for name, size in [('copy',12),('zero',8)]:
            pos = self.syms[f'__{name}_table_start__'][0]
            end = self.syms[f'__{name}_table_end__'][0]
            while pos < end:
                if name == 'copy':
                    src,dst,count = struct.unpack('<III',self.u.mem_read(pos,12))
                    assert self.u.mem_read(src,4*count) == self.u.mem_read(dst,4*count)
                else:
                    dst,count = struct.unpack('<II',self.u.mem_read(pos,8))
                    assert self.u.mem_read(dst,4*count) == bytes(4*count)
                pos += size
        self.marks.append('main')
        print(f'HEX {self.bin.stem} size={len(self.code)} probe_crc={zlib.crc32(self.code, 0xffffffff)^0xffffffff:08X} reset={self.entry:#x} stack={self.sp:#x} stages={self.marks}')

    def call(self, name, *args):
        for reg, value in zip([UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3], args):
            self.u.reg_write(reg, value)
        self.u.reg_write(UC_ARM_REG_LR,self.stop_address | 1)
        self.execute(self.addr(name), self.stop_address)
        assert self.u.reg_read(UC_ARM_REG_SP) == self.sp

    def app(self):
        def battery(u):
            return 3000
        self.stub('board_battery', battery)
        self.stub('board_clock',lambda u:0)
        for n in ['board_panel_power','board_panel_power_on','board_panel_reset','board_panel_write']:
            if n in self.syms:
                self.stub(n, (lambda u:self.marks.append('panel_start')) if n=='board_panel_power_on' else None)
        if 'drv_sfs_is_present' in self.syms:
            self.stub('drv_sfs_is_present',lambda u:0)
        self.call('elink_init', self.stop_address + 0x20)
        if 'asset_ram' in self.syms:
            where, size, _ = self.syms['asset_ram']
            start, comp, _ = self.syms['asset_deflate']
            stream = bytes(self.u.mem_read(start,comp))
            original = bytearray()
            while stream:
                unpack = zlib.decompressobj(-15)
                original.extend(unpack.decompress(stream))
                assert unpack.eof
                stream = unpack.unused_data
            assert bytes(self.u.mem_read(where,size)) == original
            print(f'asset contents verified {size} bytes at {where:#x}')
        if 'panel_start' in self.syms:
            self.hook('panel_start', lambda u: self.marks.append('panel_start'))
        self.call('elink_poll', 1500)
        assert self.marks[-1] == 'panel_start', self.marks
        print('first display request reached; stack restored')

    def main_to_advertising(self):
        for name in ('drv_wdt_enable','drv_pmu_dcdc_enable','drv_pmu_select_32k','drv_pin_init','drv_gpio_init',
                     'drv_rf_init','evt_init','evt_timer_init','nvds_init','omble_init','ob_event_callback_reg',
                     'drv_rtc_register_second_isr_callback','drv_adc_register_isr_callback','evt_timer_set',
                     'evt_schedule','pm_sleep_enable','drv_wdt_keep_alive'):
            if name in self.syms:
                self.stub(name,lambda u:0)
        self.stub('drv_sf_status',lambda u:2)
        uid=bytes(range(1,17))
        def uid_read(u):
            assert u.reg_read(UC_ARM_REG_R3)==16
            u.mem_write(u.reg_read(UC_ARM_REG_R2),uid)
        self.stub('drv_sf_read_uid_ex',uid_read)
        self.stub('drv_rtc_init',lambda u:0)
        def service(u):
            u.mem_write(u.reg_read(UC_ARM_REG_R1),b'\x01\x00')
            self.marks.append('GATT')
            return 0
        self.stub('ob_gatts_add_service',service)
        def advertising(u):
            desc=u.reg_read(UC_ARM_REG_R3)
            name_addr=struct.unpack('<I',u.mem_read(desc,4))[0]
            name=bytes(u.mem_read(name_addr,18))
            assert name[:2]==b'\x11\x09',name
            import hashlib
            suffix=hashlib.sha256(uid).digest()[-3:].hex().upper()  # OM SDK little-endian digest
            assert name[2:]==('ELINK-BWR-'+suffix).encode(),name
            assert not u.reg_read(UC_ARM_REG_PRIMASK)
            self.marks.append(name[2:].decode())
            u.emu_stop()
        self.hook('ob_gap_adv_start',advertising)
        self.execute(self.addr('main'),self.addr('ob_gap_adv_start'))
        assert 'GATT' in self.marks
        print('advertising request reached through main',self.marks[-1])


def paths():
    old = ROOT/'releases'/'zkc21v-v0.1'
    yield 'zkc21-port-11', next(old.glob('*.hex'))
    yield 'zkc21-elink48-20', next((ROOT/'releases').glob('*slot152k*.hex'))
    for build in sys.argv[1:]:
        yield build, next((ROOT/'build'/build).glob('*.hex'))


if __name__ == '__main__':
    for build, path in paths():
        d = Device(build, path)
        try:
            d.reset_to_main()
            d.app()
            d = Device(build,path)
            d.reset_to_main()
            d.main_to_advertising()
        finally:
            print('position', d.location(), 'SP', hex(d.u.reg_read(UC_ARM_REG_SP)))
