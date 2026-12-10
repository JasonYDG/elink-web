import os,sys,io,base64,json,struct
from pathlib import Path
from PIL import Image
work=sys.argv[1] if len(sys.argv)>1 else 'release-149-pair'
base=(Path('build')/work).resolve();os.environ["ELINK_TEST_FIRMWARE_DIR"]=str(base/'da14585')
sys.path[:0]=['build/boot-audit','F:/AI/2.13-Elink/source/tests','F:/AI/2.13-Elink/source/tools','F:/AI/2.13-Elink/source/backend']
sys.stdin=io.StringIO('')
from test_product_ui import ProductMachine,BASE
from preview_firmware import frame_image
from summary_target import Target
from arm_boot import load_hex
manifest=json.loads((base/'da14585/manifest.json').read_text())
version=manifest['version']
release=Path(sys.argv[2]) if len(sys.argv)>2 and not sys.argv[2].startswith('--') else Path('releases')/version
ids={x.name[:6]:json.loads(x.read_text())['firmware_id'] for x in release.glob('*.ota.json')}
for ota in release.glob('*-OM6626-*.ota.json'):
    package=json.loads(ota.read_text())
    wired=ota.with_name(ota.name.removesuffix('.ota.json')+'.hex')
    assert load_hex(wired)==base64.b64decode(package['application']), wired.name
m=ProductMachine();m.uc.mem_write(BASE+0x10520,bytes(range(6)));m.run(BASE+0x2224)
da=bytes(m.uc.mem_read(BASE+0xdedc,4000))+bytes(m.uc.mem_read(BASE+0xf15c,4000));m.cmd(bytes([0x93]))
t=Target(False,False,build=work+'/om6626');d=t.d;t.command([0x93])
om=bytes(d.u.mem_read(d.addr('frames')+8000*d.u.mem_read(d.addr('front'),1)[0],8000))
rom=next((base/'da14585').glob('*-app.bin')).read_bytes()
def expected(label,offset,w,h,color):
    im=Image.new('RGB',(w,h),'white')
    glyphs={code:offset+pos for code,pos in struct.iter_unpack('<HH',rom[offset+2:offset+2+4*struct.unpack_from('<H',rom,offset)[0]])}
    x=0
    for c in label:
        at=glyphs[ord(c)]
        adv,gw,gh,bx,by=struct.unpack_from('<BBBbb',rom,at)
        for j in range(gh):
            for i in range(gw):
                if rom[at+5+j*((gw+7)//8)+i//8]&(128>>(i%8)):im.putpixel((x+bx+i,by+j),color)
        x+=adv
    return im
boards=[(da,'ZKC21S / DA14585',3,m.published,ids['ZKC21S']),(om,'ZKC21V / OM6626',1,t.read(),ids['ZKC21V'])]
if 'ZKC21B' in ids:
    quad=Target(False,False,build=str(base/'zkc21b'),quad=True)
    d=quad.d
    f=bytes(d.u.mem_read(d.addr('frames')+8000*d.u.mem_read(d.addr('front'),1)[0],8000))
    quad.command([0x93])
    boards.append((f,'ZKC21B / OM6626',5,quad.read(),ids['ZKC21B']))
for frame,label,code,receipt,fid in boards:
    im=frame_image(frame)
    if code==5:
        for x in range(250):
            for y in range(122):
                i=(249-x)*16+y//8
                if frame[i]&frame[i+4000]&(128>>(y%8)):
                    im.putpixel((x,y),(255,215,0))
    assert bytes(receipt[28:]).hex()==fid and receipt[25]&15==code
    for txt,font,x,y,w,h,color in [(label,0xa48c,19,61,210,20,(0,0,0)),('V'+version,0x7eb4,148,28,90,20,(190,0,0))]:
        crop=im.crop((x,y,x+w,y+h))
        if code==5 and txt==label:
            crop.putdata([(255,255,255) if p==(255,215,0) else p for p in crop.getdata()])
        assert crop.tobytes()==expected(txt,font,w,h,color).tobytes(),txt
    name=label.replace(' / ','-')
    if '--preview' in sys.argv:
        im.save(Path('build/pages-zkc21v-compat/assets')/(name+'-'+version+'.png'))
    print(label,'home model, chip and red version pixel-exact; status',fid)
