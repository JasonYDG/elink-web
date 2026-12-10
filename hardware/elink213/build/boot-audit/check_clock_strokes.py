"""Validate the actual candidate HEX at the panel SPI and GATT boundaries."""
import binascii
import io
import random
import sys
sys.stdin = io.StringIO("")
from summary_target import Target
from arm_boot import UC_ARM_REG_R0

t = Target(False, False, build=sys.argv[1])
d = t.d
bus = []
def record(data, chunk):
    if data:
        bus[-1][1].extend(chunk)
    else:
        assert len(chunk) == 1
        bus.append((chunk[0],bytearray()))
t.spi_observer = record
def blocks(cmd):
    return [bytes(b) for op,b in bus if op == cmd]
def seq():
    return [b[0] for b in blocks(0x22)]
def status():
    t.command([0x93])
    return t.read()
def generation():
    return int.from_bytes(status()[18:20], "little")
def frame():
    address=d.syms["frames"][0]+8000*d.u.mem_read(d.syms["front"][0],1)[0]
    return bytes(d.u.mem_read(address,8000))
def native(bw):
    # Independent pixel-wise reference with six trailing white padding bits.
    rows=bytearray([255])*4000
    for gate in range(250):
        for y in range(122):
            if not bw[16*gate+y//8] & (128>>(y%8)):
                n=121-y
                rows[16*gate+n//8] &= ~(128>>(n%8))
    return rows
def next_minute(delta=1):
    bus.clear()
    t.epoch += 60*delta
    t.advance(3400)
    assert status()[8:10]==[0,0],status()

# Cross-check the actual compact SDK CRC routine with different seeds/lengths.
rng = random.Random(1)
for n in (0,1,9,15,31,63,127,256,800):
    b=rng.randbytes(n)
    if b: d.u.mem_write(t.buf,b)
    for seed in (0,0xffff,0x951):
        d.call("om_crc16_ccitt",seed,t.buf,n)
        assert d.u.reg_read(UC_ARM_REG_R0)==binascii.crc_hqx(b,seed)
t.command([0x9d])
assert t.read()[:6]==[*b"ELUI",1,0xf7]
at=d.code.index(b"EL213OM1ZK21")+12
assert bytes(status()[28:])==d.code[at:at+4]
t.command([0x99,1,1,0])
t.command([0x94,2,60])  # The firmware caps the interval even for older clients.
t.command([0x91,0xea,7,10,14,6,0,0,6,0,0,1])
t.advance(3200)
assert seq()==[0xb1,0xc7]
assert status()[7:10]==[0,0,0]

def check_strokes(before, after):
    assert seq()==[0xb1,0xc7,0xc7],seq()
    assert blocks(0x01)==[bytes((102,0,0))] and blocks(0x0f)==[bytes((138,0))]
    assert blocks(0x45)==[bytes((240,0,138,0))] and blocks(0x44)==[bytes((0,15))]
    assert blocks(0x4f)==[bytes((240,0))]*2 and blocks(0x4e)==[bytes((0,))]*2
    assert blocks(0x21)==[bytes((0x40,0x80))] and blocks(0x3c)[-1]==bytes((0xc0,))
    assert not blocks(0x26) and blocks(0x10)==[bytes((1,))]
    assert [op for op,_ in bus if op in (0x22,0x32,0x24)]==[0x22,0x32,0x24,0x22,0x32,0x24,0x22]
    for lut,expected in zip(blocks(0x32), ([(1,14),(0,2),(2,34)],[(1,20)]), strict=True):
        assert len(lut)==153 and lut[144]==0x22
        assert all(b==0 for i,b in enumerate(lut) if i not in (0,60,61,63,64,144))
        # SSD1680 table 6-6: group 0 phases A,B,C,D, each a 2-bit voltage.
        phases=[((lut[0]>>shift)&3,lut[duration]) for shift,duration in
                zip((6,4,2,0),(60,61,63,64))]
        assert [(level,n) for level,n in phases if n] == expected,phases
    erased,inked=blocks(0x24)
    assert len(erased)==len(inked)==103*16
    old=native(before[:4000]);new=native(after[:4000])
    assert before[4000:]==after[4000:]
    # Decode each mask at the actual gate/source offsets and reconstruct the
    # optical target under the documented LUT model. Ignore no padding bytes.
    red=native(before[4000:]);result=bytearray(old)
    for i,(white,black) in enumerate(zip(erased,inked)):
        off=9*16+i
        w,b=(~white)&255,(~black)&255
        assert not (w&b) and not ((w|b)&red[off])
        assert w==(new[off]&~old[off]&~red[off]) and b==(old[off]&~new[off]&~red[off])
        result[off]=(old[off]|w)&~b
    assert result==new and old!=new

def check_clean():
    assert seq()==[0xb1,0xc7,0xb1,0xc7],seq()
    assert blocks(0x01)==[bytes((249,0,0))]*2 and blocks(0x0f)==[bytes(2)]*2
    assert blocks(0x21)==[bytes((0,0x80))]*2
    assert len(blocks(0x26))==2 and blocks(0x26)[0]==bytes(4000) and not blocks(0x32)

for minute in range(1,61):
    before,gen=frame(),generation()
    t.voltage=(2980,2972,2988,2979,3000)[minute%5]
    next_minute()
    assert generation()==gen+1
    if minute%6==0:
        check_clean()
        assert status()[20]==0 and status()[23]==0x81
    else:
        check_strokes(before,frame())
        assert status()[20]==minute%6 and status()[23]==0x82
print("60 minute ticks: 50 masked partials, 10 full maintenance cycles; every pixel, red bypass, gate range and LUT checked.")
next_minute();next_minute(59);check_clean()
for fail_phase in (1,2):
    gen=generation();bus.clear();t.epoch+=60
    for _ in range(500):
        t.advance(10)
        if len(blocks(0x32))==fail_phase:t.busy_pin=False
        assert generation()==gen
        if len(blocks(0x12))==2:break
    else:raise AssertionError(seq())
    t.busy_pin=True;t.advance(4000)
    assert generation()==gen+1 and status()[8:10]==[0,0] and status()[23]==0x83
    assert len(blocks(0x26))==2 and blocks(0x26)[0]==bytes(4000)
    before=frame();next_minute();check_strokes(before,frame())
# Voltage drop after the erase pass must not commit the target.
gen=generation();bus.clear();t.epoch+=60
for _ in range(300):
    t.advance(10)
    if len(blocks(0x32))==2:break
else: raise AssertionError(seq())
t.voltage=2700;t.advance(2500)
assert generation()==gen and status()[9]==4 and seq()==[0xb1,0xc7]
print("Hour change, both BUSY failure phases, full recovery then resumed partials, mid-update low voltage, generation and CRC passed.")

# Digits with many disappearing strokes, including both digits changing
# together at the normal five-minute display cadence.
for interval,start in [(1,8),(5,5)]:
    t=Target(False,False,build=sys.argv[1])
    d=t.d
    t.spi_observer=record
    t.command([0x99,interval,1,0])
    t.command([0x91,0xea,7,10,14,6,start,0,6,0,0,1])
    t.advance(3200)
    for _ in range(3):
        before,gen=frame(),generation()
        next_minute(interval)
        check_strokes(before,frame())
        assert generation()==gen+1
        assert any(byte!=255 for byte in blocks(0x24)[0])
print("Minute transitions 08-09-10-11 and 05-10-15-20: outgoing strokes selected on every transition.")
