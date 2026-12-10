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
frame=bytes((i*181+i//11)%256 for i in range(8000))
def send():
    t.command(b'\x95'+struct.pack('<HH',17,sum(frame)&65535))
    for i in range(0,8000,128):t.command(b'\x96'+struct.pack('<H',i)+frame[i:i+128])
    t.command([0x97,17,0]);t.advance(4600)
send()
assert status()[8:10]==bytes(2) and status()[18]==2 and front()==frame
assert [c for c,_ in bus]==[0x4d,0,6,0x30,0x50,0x61,0xae,0xb0,0xbd,0xbe,0xe9,4,0x83,0x10,0x83,0x12,2,7]
assert [bytes(b).hex() for _,b in bus[:13]]==['78','0f29','0d122425122910','08','37','008000fa','cf','13','07','fe','01','','0000007f000000f901']
assert [bytes(b).hex() for _,b in bus[14:]]==['0000007f000000f901','00','00','a5']
wire=bus[13][1];assert len(wire)==8000
for x in range(250):
    for y in range(128):
        value=wire[32*x+y//4]>>(6-2*(y%4))&3
        assert value==(palette(frame,x,y) if y<122 else 1)
t.busy_pin=False;send()
assert status()[18]==2 and status()[9]==4
print('ZKC21B ARM home/status, four-colour image over GATT, 32,000 panel pixels, native command sequence, BUSY fault and full-only capabilities passed.')
