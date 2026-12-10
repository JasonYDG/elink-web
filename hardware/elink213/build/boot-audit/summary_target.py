"""Drive the released ARM image from the browser regression over a simulated GATT link."""
import contextlib
import io
import json
import struct
import sys
import traceback
from arm_boot import Device, ROOT, UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2


class Target:
    def __init__(self, storage, synced, busy_pin=True, build=None, quad=False):
        self.ms = 0
        self.epoch = 0
        self.busy_pin = busy_pin
        self.voltage = 3000
        self.rows = 0
        self.spi_trace = None
        self.spi_observer = None
        self.writes = 0
        path = (next((ROOT / "build" / build).glob("*.hex")) if build else
                next((ROOT / "releases").glob("*GCC14-sdk43.hex")))
        d = self.d = Device(build or "zkc21-elink48-25-sdk43-verify", path)
        with contextlib.redirect_stdout(io.StringIO()):
            d.reset_to_main()
        d.stub("board_battery", lambda u: self.voltage)
        if "board_display_battery" in d.syms:
            d.stub("board_display_battery", lambda u: self.voltage)
        d.stub("board_clock", lambda u: self.epoch)
        def set_clock(u):
            self.epoch = u.reg_read(UC_ARM_REG_R0)
            return 1
        d.stub("board_clock_set", set_clock)
        d.stub("product_storage_available", lambda u: int(bool(storage)))
        if storage:
            media = storage if isinstance(storage, bytearray) else bytearray(b"\xff" * 0x80000)
            if storage == "reminders":
                # Two already committed legacy slots, rendered by the original list code.
                for i in range(2):
                    off = 0x26000 + 8192*i
                    struct.pack_into("<IIIB", media, off, 0x314d5245, i+11, 1860000000+i*86400, 0)
                    media[off+16] = 0xfe
            def read_medium(u):
                start = u.reg_read(UC_ARM_REG_R0)
                size = u.reg_read(UC_ARM_REG_R1)
                u.mem_write(u.reg_read(UC_ARM_REG_R2), bytes(media[start:start+size]))
                return size
            d.stub("product_storage_read", read_medium)
        def forbid(u):
            raise AssertionError("unexpected persistent storage mutation")
        for name in ("product_storage_write", "product_storage_erase", "drv_sf_write", "drv_sf_erase"):
            if name in d.syms:d.stub(name, forbid)
        d.stub("product_board_led")
        d.stub("board_panel_reset")
        d.stub("board_panel_power_on")
        if quad:d.stub("board_panel_power_off")
        self.quad_refresh=None
        def panel_write(u):
            if quad and not u.reg_read(UC_ARM_REG_R0) and bytes(u.mem_read(u.reg_read(UC_ARM_REG_R1),1))==b'\x12':
                self.quad_refresh=self.ms
            if self.spi_observer:
                self.spi_observer(bool(u.reg_read(UC_ARM_REG_R0)),
                                  bytes(u.mem_read(u.reg_read(UC_ARM_REG_R1),u.reg_read(UC_ARM_REG_R2))))
            if u.reg_read(UC_ARM_REG_R0) and u.reg_read(UC_ARM_REG_R2) == 16:
                self.rows += 1
                if self.spi_trace is not None:
                    self.spi_trace.append(bytes(u.mem_read(u.reg_read(UC_ARM_REG_R1),16)))
        d.stub("board_panel_write", panel_write)
        def pin(u):
            if quad:
                return int(not (self.busy_pin and self.quad_refresh is not None and self.ms-self.quad_refresh<180))
            since = struct.unpack("<I", u.mem_read(d.addr("panel")+4,4))[0]
            return int(self.busy_pin and u.mem_read(d.addr("panel")+12,1)[0]==7
                       and self.ms-since < 180)
        d.stub("board_panel_busy", pin)
        self.buf = 0x20011c00
        assert self.buf > d.addr("frames") + d.syms["frames"][1]
        d.u.mem_write(self.buf, bytes(range(6)))
        d.call("elink_init", self.buf)
        self.advance(3100)
        if synced:
            self.command([0x9e,0xea,7,10,27,12,35,7,5,6,9,18])
        self.rows = 0

    def advance(self, delta):
        end = self.ms + delta
        while self.ms < end:
            self.ms = min(end, self.ms+10)
            self.d.call("elink_poll", self.ms)

    def command(self, packet):
        self.d.u.mem_write(self.buf,bytes(packet))
        self.d.call("elink_command",self.buf,len(packet))
        assert self.d.u.reg_read(UC_ARM_REG_R0)==1

    def read(self):
        self.d.call("elink_reply", self.buf+256)
        n=self.d.u.reg_read(UC_ARM_REG_R0)
        p=struct.unpack("<I",self.d.u.mem_read(self.buf+256,4))[0]
        return list(self.d.u.mem_read(p,n))


for line in sys.stdin:
    try:
        op,*args=json.loads(line)
        result=None
        if op=="new":
            t=Target(*args)
        elif op=="write": t.command(args[0])
        elif op=="read": result=t.read()
        elif op=="tick": t.advance(args[0])
        elif op=="rows": result=t.rows
        elif op=="voltage": t.voltage=args[0]
        elif op=="busy_pin": t.busy_pin=args[0]
        else: raise ValueError(op)
        print(json.dumps({"ok":result}),flush=True)
    except Exception:
        print(json.dumps({"error":traceback.format_exc()}),flush=True)
