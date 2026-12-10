"""Verify ZKC21B page colours at the panel, including the image area of photo calendars."""
import io
import json
import struct
import sys
import zlib
from pathlib import Path
from PIL import Image
sys.stdin=io.StringIO("")
from summary_target import Target

t=Target("reminders", True, build=sys.argv[1], quad=True)
output=Path(sys.argv[2]) if len(sys.argv)>2 else None
if output: output.mkdir(parents=True,exist_ok=True)
samples=[]
bus=[]
def observe(data,value):
    if data: bus[-1][1].extend(value)
    else: bus.append((value[0],bytearray()))
t.spi_observer=observe

def page(packet,mode,name,region):
    bus.clear()
    t.command(packet)
    t.advance(4600)
    t.command([0x93])
    status=bytes(t.read())
    assert status[7:10]==bytes([mode,0,0]),(name,status[7:10])
    wire,=[b for c,b in bus if c==0x10]
    assert len(wire)==8000
    colors=((0,0,0),(255,255,255),(255,215,0),(190,0,0))
    im=Image.new("RGB",(250,122))
    im.putdata([colors[(wire[x*32+(121-y)//4]>>(6-2*((121-y)%4)))&3] for y in range(122) for x in range(250)])
    left,top,right,bottom=region
    count=sum(p==colors[2] for p in im.crop(region).getdata())
    assert count>(right-left)*(bottom-top)//3,(name,count)
    if output:
        im.save(output/(name+'.png'))
        d=t.d
        index=d.u.mem_read(d.addr('front'),1)[0]
        (output/(name+'.bin')).write_bytes(d.u.mem_read(d.addr('frames')+8000*index,8000))
        g=struct.unpack('<16I',d.u.mem_read(d.addr('G'),64))
        e=struct.unpack('<16I',d.u.mem_read(d.addr('E'),64))
        samples.append(dict(name=name,mode=mode,args=[mode,int(bool(status[25]&16)),g[2],e[7]+1,e[8]+1,g[3],e[9],e[10],g[4]-12,g[5],g[6]+1,t.voltage]))
    return im

home=page([0x9c,2],4,'home',(16,58,141,79))
assert home.getpixel((140,68))==(255,215,0) and home.getpixel((141,68))==(255,255,255)
page([0x9c,0],0,'clock',(8,2,94,20))
# 27 November 2026 is the Friday of the fourth displayed week.
for view,mode in [(1,3),(13,17)]:
    im=page([0x9c,view],mode,'month-'+str(mode),(117,89,137,104))
    assert (0,0,0) in set(im.crop((117,89,137,104)).getdata())
for view in list(range(4,12))+list(range(15,21)):
    mode=view+(5 if view>=15 or view<12 else 0)
    page([0x9c,view],mode,'large-'+str(mode),(136,118,238,121))

uploaded=bytes((i*17+i//5)&255 for i in range(8000))
for view,mode in [(3,6),(14,18)]:
    t.command(b'\x95'+struct.pack('<HH',17,sum(uploaded)&65535))
    for i in range(0,8000,128): t.command(b'\x96'+struct.pack('<H',i)+uploaded[i:i+128])
    im=page([0x9c,view],mode,'photo-'+str(mode),(174,0,250,19))
    for x in range(174):
        for y in range(122):
            pos=(249-x)*16+y//8
            bit=128>>(y%8)
            expected=(((0,0,0),(255,255,255)),((190,0,0),(255,215,0)))[bool(uploaded[pos+4000]&bit)][bool(uploaded[pos]&bit)]
            assert im.getpixel((x,y))==expected
t.command([0xb3,0,0,0,0])
page([0xb9],5,'reminders',(5,5,83,25))
# A saved alert has its own checksum and a red field beneath its date.
medium=bytearray(b'\xff'*0x80000)
slot=0x26000
alert=bytearray(b'\xff'*4000+b'\0'*4000)
for x in range(250):
    for y in range(32,122):
        pos=x*16+y//8
        bit=128>>(y%8)
        alert[pos]&=255^bit
        alert[pos+4000]|=bit
struct.pack_into('<IIIIB',medium,slot,0x314d5245,17,t.epoch-60,zlib.crc32(alert),0xfe)
medium[slot+176]=0xc0
medium[slot+192:slot+8192]=alert
t=Target(medium,True,build=sys.argv[1],quad=True)
t.spi_observer=observe
t.d.stub('product_flash_write')  # The emulated alert can complete its FIRED transition.
t.command([0xb3,0,0,0,0])
alert_image=page([0x9c,0],2,'alert',(5,5,83,25))
assert alert_image.getpixel((100,80))==(190,0,0)
if output: (output/'samples.json').write_text(json.dumps(samples))
print('Passed ZKC21B yellow on home, clock, two month calendars, fourteen large dates, two photo calendars and reminder list; both uploaded photo areas are pixel-exact.')
