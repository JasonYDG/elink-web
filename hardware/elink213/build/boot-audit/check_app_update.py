import binascii,ctypes as C,hashlib,random,shutil,struct,subprocess,sys
from pathlib import Path
root=Path(__file__).resolve().parents[2]
build=root/'build'/sys.argv[1]
work=root/'build'/'host-om-dma'/build.parent.name/build.name
work.mkdir(parents=True,exist_ok=True)
sdk=build/'sdk'
strict=(sdk/'projects/elink213_om/src/flash_io.c').is_file()
for name in ['update.c','div64.c']+(['flash_io.c','flash_io.h'] if strict else []):
    shutil.copy(sdk/'projects/elink213_om/src'/name,work/name)
for name in ('sha256.c','sha256.h'):
    shutil.copy(sdk/'components/crypto'/name,work/name)
shutil.copy(sdk/'components/mbr/mbr.h',work/'mbr.h')
# Replay the same SDK functions as the target, including the two-copy MBR commit.
vendor=(sdk/'components/mbr/mbr.c').read_text()
def function(source, signature):
    a=source.index(signature)
    return source[a:source.index(chr(10)+'}',a)+2]
mbr=vendor[:vendor.index('int mbr_validate_app(')]
for name in ('mbr_probe','mbr_read_part','mbr_write_part'):
    mbr+=function(vendor,'int '+name+'(')+chr(10)
(work/'mbr_replay.c').write_text(mbr)
utils=(sdk/'common/om_utils.c').read_text()
(work/'crc.c').write_text('#include <stdint.h>'+chr(10)+function(utils,'uint16_t om_crc16_ccitt('))
(work/'om_utils.h').write_text('uint16_t om_crc16_ccitt(uint16_t,const void*,unsigned);')
(work/'product_platform.h').write_text("""#pragma once
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
typedef uint8_t u8;typedef uint16_t u16;typedef uint32_t u32;typedef int32_t i32;
extern u8 S[32];void product_publish(const u8*,unsigned);int board_battery(void);
""")
(work/'om.h').write_text("""#include "product_platform.h"
#include <errno.h>
#define __ALIGNED(n) __attribute__((aligned(n)))
""")
(work/'om_driver.h').write_text("""#include "product_platform.h"
#define DRV_SF_SECTOR_SHIFT 12
#define drv_sfs_read_sector_n(s,o,b,n) drv_sfs_read((s)*4096+(o),b,n)
#define drv_sfs_write_sector_n(s,o,b,n) drv_sfs_write((s)*4096+(o),b,n)
#define drv_sfs_erase_sector_n(s) drv_sfs_erase((s)*4096,4096)
void drv_sfs_read(unsigned,void*,unsigned);void drv_sfs_write(unsigned,const void*,unsigned);
void drv_sfs_erase(unsigned,unsigned);unsigned drv_sfs_capacity(void);int drv_sfs_is_present(void);
void drv_wdt_keep_alive(void);void drv_pmu_force_reboot(void);
""")
(work/'medium.c').write_text("""#include "product_platform.h"
#include <assert.h>
u8 flash[2<<20],S[32],answer[12];int mv,resets,writes,commits,allow_commit,drop_marker,capacity;
void reset_fixture(void){memset(flash,255,sizeof flash);mv=3000;resets=writes=commits=allow_commit=drop_marker=0;capacity=1<<20;
 u32 length=150000,block=4;u8 *t=flash+4096;t[510]=0x55;t[511]=0xaa;
 t[0x182]=0x60;memcpy(t+0x186,&block,4);memcpy(t+0x18a,&length,4);}
static void writable(unsigned a,unsigned n){
 assert((a>=0xb1000&&a+n<=0xd8000)||(allow_commit&&a>=0x1000&&a+n<=0x3000));
}
void drv_sfs_read(unsigned a,void*p,unsigned n){assert(!STRICT_DMA||!((uintptr_t)p%16));assert(n&&a+n<=(unsigned)capacity);memcpy(p,flash+a,n);}
void drv_sfs_write(unsigned a,const void*p,unsigned n){assert(!STRICT_DMA||!((uintptr_t)p%16));assert(n&&(!STRICT_DMA||n<=256-a%256));writable(a,n);
 if (a==0xb1000&&drop_marker)return;
 for(unsigned i=0;i<n;i++)flash[a+i]&=((const u8*)p)[i];writes++;}
void drv_sfs_erase(unsigned a,unsigned n){assert(!(a%4096)&&n==4096);writable(a,n);if(a<0x3000)commits++;memset(flash+a,255,n);writes++;}
int board_battery(void){return mv;}unsigned drv_sfs_capacity(void){return capacity;}
int drv_sfs_is_present(void){return 1;}void drv_wdt_keep_alive(void){}void drv_pmu_force_reboot(void){resets++;}
void product_publish(const u8*p,unsigned n){assert(n==12);memcpy(answer,p,n);}
""")
quad='-DEL_ZKC21B=1' in (sdk/'projects/elink213_om/gcc/Makefile').read_text()
subprocess.run(['gcc','-shared','-O2','-DEL_ORIGINAL_PRODUCT',*(['-DEL_ZKC21B=1'] if quad else []),f'-DSTRICT_DMA={int(strict)}','update.c','div64.c','medium.c','mbr_replay.c',*(['flash_io.c','crc.c'] if strict else []),'sha256.c','-o','replay.dll'],cwd=work,check=True)
lib=C.CDLL(str(work/'replay.dll'))
d=lib.__udivmoddi4;d.argtypes=[C.c_uint64,C.c_uint64,C.POINTER(C.c_uint64)];d.restype=C.c_uint64
rng=random.Random(1)
for i in range(30000):
    x=rng.getrandbits(64);y=max(1,rng.getrandbits(i%64+1));r=C.c_uint64()
    assert (d(x,y,C.byref(r)),r.value)==divmod(x,y)
target=Path(sys.argv[2]) if len(sys.argv)>2 else next(build.glob('*.bin'))
tag=b'EL213OM1ZK2B' if quad else b'EL213OM1ZK21'
raw=target.read_bytes();fid=raw[raw.index(tag)+12:][:4]
assert raw.count(tag+fid)==1
def var(k):return C.c_int.in_dll(lib,k)
def issue(sub,p=b'',err=0,detail=0):
    b=bytes([205,sub])+p;lib.product_update_command(b,len(b),100)
    a=bytes((C.c_ubyte*12).in_dll(lib,'answer'))
    assert a[:6]==b'E2U1'+bytes([sub,err]),(sub,err,a)
    assert a[7]==(detail if strict else 0),(sub,err,detail,a)
    return int.from_bytes(a[8:],'little')
def begin(data=raw,err=0,detail=0):
    return issue(0,struct.pack('<I',len(data))+fid+hashlib.sha256(data).digest(),err,detail)
def upload(data):
    for i in range(0,len(data),128):
        b=data[i:i+128];assert issue(1,i.to_bytes(4,'little')+b)==i+len(b)
lib.reset_fixture();flash=(C.c_ubyte*(2<<20)).in_dll(lib,'flash')
def refusal(reason):
    begin(err=6,detail=reason)
    assert not var('writes').value
def at(address,data): flash[address:address+len(data)]=data
def partition(index,sector,length,kind):
    offset=0x117e+16*index
    flash[offset+4]=kind
    at(offset+8,struct.pack('<II',sector,length))
begin(bytes(203),6,1);begin(bytes(0x26001),6,1)
var('mv').value=2899;refusal(2);var('mv').value=0;refusal(2);var('mv').value=2910
var('capacity').value=0x80000;refusal(3);var('capacity').value=0x100000
flash[0x11ff]=0;refusal(4);flash[0x11ff]=0xaa
partition(0,0xb2,len(raw),0x60);refusal(5)
lib.reset_fixture();partition(1,0xb1,4096,0x62);refusal(6)
partition(1,0x10,4096,0x62);refusal(6)
partition(1,0xffffffff,4096,0x62);refusal(6)
lib.reset_fixture();flash[0x17ff]=0;refusal(7)
lib.reset_fixture();flash[0xb3000]=17;refusal(8)
lib.reset_fixture();var('drop_marker').value=1;refusal(9)
# The factory configuration can be placed above the first MiB on a 2 MiB part.
lib.reset_fixture();var('capacity').value=0x200000;partition(2,508,4096,0x62)
var('mv').value=2910
if strict:
    begin();issue(3)
else:
    refusal(6)
# A damaged primary must select the backup; seed a real secondary record.
lib.reset_fixture();at(0x2000,bytes(flash[0x1000:0x1200]));flash[0x11ff]=0
begin();issue(1,(128).to_bytes(4,'little')+raw[:128],1)
issue(1,bytes(4)+raw[:128]);lib.product_update_disconnect();issue(2,err=2)
begin();upload(raw);flash[0xb2000+900]^=1;issue(2,err=5);assert not var('commits').value;issue(3)
other=raw.replace(tag,b'EL213OM1????');begin(other);upload(other);issue(2,err=5);issue(3)
if len(sys.argv)>3:
    other=Path(sys.argv[3]).read_bytes()
    other_tag=b'EL213OM1ZK21' if quad else b'EL213OM1ZK2B'
    ident=other[other.index(other_tag)+12:][:4]
    issue(0,struct.pack('<I',len(other))+ident+hashlib.sha256(other).digest())
    upload(other);issue(2,err=5);assert not var('commits').value;issue(3)
begin();upload(raw);var('mv').value=2600;issue(2,err=5);assert not var('commits').value
var('mv').value=3000;var('allow_commit').value=1;issue(2);lib.product_update_poll(499);assert not var('resets').value
lib.product_update_poll(501);assert var('resets').value==1
assert var('commits').value==2
assert bytes(flash[0x11fe:0x1200])==bytes(2) and bytes(flash[0x21fe:0x2200])==b'\x55\xaa'
assert struct.unpack_from('<HII',bytes(flash[0x217e:0x218e]),6)==(binascii.crc_hqx(raw,0),0xb2,len(raw))
assert bytes(flash[0xb2000:0xb2000+len(raw)])==raw
print('PASS APP upload, SDK primary/backup MBR swap, wrong model, corruption, offset, occupied stage, disconnect, voltage, CRC16, SHA256 and reset.', 'Verified 9 BEGIN diagnostics, DMA alignment and 2 MiB layout.' if strict else 'Legacy diagnostic and 1 MiB limits reproduced.')
