"""Exercise the ZKC21B ARM image and trace the full four-colour SPI transaction."""
import io
import struct
import sys
from pathlib import Path
sys.stdin=io.StringIO("")
from summary_target import Target
from PIL import Image

t=Target(False,False,build=sys.argv[1],quad=True)
def status():
    t.command([0x93])
    return bytes(t.read())
initial=status()
assert initial[25]&15==5 and initial[8:10]==bytes(2) and initial[18]==1
t.command([0x9d])
assert t.read()[:6]==[*b'ELUI',1,0xf5]
t.command([0x94,2,6])
assert status()[9] and status()[5]==0
def front():
    d=t.d
    p=d.addr("frames")+8000*d.u.mem_read(d.addr("front"),1)[0]
    return bytes(d.u.mem_read(p,8000))
def palette(frame,x,y):
    i=(249-x)*16+y//8
    bit=128>>(y%8)
    return ((0,1),(3,2))[bool(frame[4000+i]&bit)][bool(frame[i]&bit)]
if len(sys.argv)>2:
    home=front()
    colors=[(0,0,0),(255,255,255),(255,215,0),(190,0,0)]
    image=Image.new("RGB",(250,122))
    image.putdata([colors[palette(home,x,y)] for y in range(122) for x in range(250)])
    image.save(sys.argv[2])
bus=[]
def observe(data,value):
    if data:bus[-1][1].extend(value)
    else:bus.append((value[0],bytearray()))
t.spi_observer=observe
frame=bytearray((i*181+i//11)%256 for i in range(8000))
# Four distinct logical corners make reflections, rotations and colour swaps observable.
for x,y,white,pigment in [(0,0,0,0),(249,0,0,1),(0,121,1,0),(249,121,1,1)]:
    offset=(249-x)*16+y//8
    bit=128>>(y%8)
    for plane,enabled in [(0,white),(4000,pigment)]:
        if enabled: frame[plane+offset]|=bit
        else: frame[plane+offset]&=255^bit
frame=bytes(frame)
def send():
    t.command(b'\x95'+struct.pack('<HH',17,sum(frame)&65535))
    for i in range(0,8000,128):t.command(b'\x96'+struct.pack('<H',i)+frame[i:i+128])
    t.command([0x97,17,0]);t.advance(4600)
send()
assert status()[8:10]==bytes(2) and status()[18]==2 and front()==frame
assert [c for c,_ in bus]==[0x4d,0,6,0x30,0x50,0x61,0xae,0xb0,0xbd,0xbe,0xe9,4,0x83,0x10,0x83,0x12,2,7]
assert [bytes(b).hex() for _,b in bus[:13]]==['78','0f29','0d122425122910','08','37','008000fa','cf','13','07','fe','01','','0000007f000000f901']
assert [bytes(b).hex() for _,b in bus[14:]]==['0000007f000000f901','00','00','a5']
def wire_color(wire,x,source):
    return wire[32*x+source//4]>>(6-2*(source%4))&3
def check_scan(wire,logical):
    assert len(wire)==8000
    for x in range(250):
        for source in range(128):
            assert wire_color(wire,x,source)==(palette(logical,x,121-source) if source<122 else 1)
wire=bus[13][1]
assert [wire_color(wire,x,source) for x,source in [(0,0),(0,121),(249,0),(249,121)]]==[1,0,2,3], "ZKC21B corner orientation"
check_scan(wire,frame)
t.busy_pin=False;send()
assert status()[18]==2 and status()[9]==4
t.busy_pin=True
bus.clear()
t.command([0x9c,2]);t.advance(4600)
home=front()
assert home!=frame
home_wire,=[payload for command,payload in bus if command==0x10]
check_scan(home_wire,home)
print('ZKC21B ARM home and four-colour GATT image: both 32,000-position SPI scans, asymmetric corners, BUSY fault and full-only capabilities passed.')
