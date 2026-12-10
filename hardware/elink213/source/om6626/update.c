/* APP-only transport. Addresses are chosen by the firmware, never by a writer. */
#ifdef EL_ORIGINAL_PRODUCT
#include "product_platform.h"
#include "om_driver.h"
#include "mbr.h"
#include "sha256.h"
#include "om_utils.h"
#include "flash_io.h"
#include <string.h>

enum { APP=0x4000, STAGE=0xb2000, OWNER=0xb1000, MAX_APP=0x26000, SECTOR=4096 };
static const u8 owner[12]="EL213OTA-ZK";
/* The installer validates this target record in the complete staged image. */
#ifdef EL_ZKC21B
#define PANEL_TAG 'B'
#else
#define PANEL_TAG '1'
#endif
const u8 product_identity[16]={'E','L','2','1','3','O','M','1','Z','K','2',PANEL_TAG,0xc6,0xd8,0xed,0x1d};
static u8 expected[32],target_id[4];
static u32 size,cursor,last,reset_at;
bool product_ota_busy;
static u8 committed;

static u32 word(const u8 *p){u32 v;memcpy(&v,p,4);return v;}
static unsigned layout(void)
{
    unsigned reason = product_flash_layout(OWNER, STAGE + MAX_APP, size);
    if (reason)
        return reason;
    if (mbr_probe(false))
        return OTA_TABLE;
    if (!product_flash_blank(0x1200, 0x2000) || !product_flash_blank(0x2200, 0x3000))
        return OTA_MBR_TAIL;
    return OTA_OK;
}

static unsigned claim(void)
{
    u8 mark[sizeof owner];
    el213_sf_read(OWNER, mark, sizeof mark);
    if (!memcmp(mark, owner, sizeof mark))
        return OTA_OK;
    if (!product_flash_blank(OWNER, STAGE + MAX_APP))
        return OTA_STAGE_USED;
    if (board_battery() < 2900)
        return OTA_VOLTAGE;
    el213_sf_write(OWNER, owner, sizeof owner);
    el213_sf_read(OWNER, mark, sizeof mark);
    return memcmp(mark, owner, sizeof mark) ? OTA_MARKER_WRITE : OTA_OK;
}

static bool verify(u16 *crc){
    u8 b[256+15]={0},digest[32];SHA256_CTX h;unsigned identities=0;
    sha256_init(&h);*crc=0;
    for(u32 off=0;off<size;){
        unsigned n=size-off;if(n>256)n=256;
        el213_sf_read(STAGE+off,b+15,n);
        if(!off){
            u32 sp=word(b+15),pc=word(b+19);
            if(sp<=0x20000000||sp>0x20014000||(sp&7)||!(pc&1)||pc<0x404000||
               pc>=0x404000+size||word(b+51)!=0x404000||word(b+55)!=0x46533252||
               word(b+67)!=0x6626a100)return false;
        }
        for(unsigned i=0;i<n;i++)if(!memcmp(b+i,product_identity,12)&&!memcmp(b+i+12,target_id,4))identities++;
        sha256_update(&h,b+15,n);
        *crc=om_crc16_ccitt(*crc,b+15,n);
        memmove(b,b+n,15);off+=n;drv_wdt_keep_alive();
    }
    sha256_final(&h,digest);
    for(unsigned i=0;i<32;i++)if(digest[31-i]!=expected[i])return false;
    return identities==1;
}
static unsigned dispatch(const u8 *p,unsigned n,u32 now,u8 *detail){
    if(n<2||committed)return 2;
    if(p[1]==0 && n==42){
        if(S[8]||(S[7]&31)==1||product_ota_busy)return 2;
        size=word(p+2);
        if (size < 204 || size > MAX_APP)
            *detail = OTA_SIZE;
        else if (board_battery() < 2900)
            *detail = OTA_VOLTAGE;
        else if ((*detail = layout()) == OTA_OK)
            *detail = claim();
        if (*detail)
            return 6;
        memcpy(target_id,p+6,4);memcpy(expected,p+10,32);cursor=0;product_ota_busy=true;
    }else if(p[1]==3&&n==2){product_ota_busy=false;cursor=0;}
    else if(!product_ota_busy)return 2;
    else if(p[1]==1&&n>=7&&n<=134){
        u32 offset=word(p+2),count=n-6;
        if(offset!=cursor||count>size-cursor||count!=((size-cursor)>128?128:size-cursor))return 1;
        if(board_battery()<2800)return 4;
        if(!(cursor%SECTOR))drv_sfs_erase(STAGE+cursor,SECTOR);
        u8 b[128];el213_sf_write(STAGE+cursor,p+6,count);el213_sf_read(STAGE+cursor,b,count);
        if(memcmp(b,p+6,count)){product_ota_busy=false;return 5;}cursor+=count;
    }else if(p[1]==2&&n==2){
        u16 crc,res_crc;u32 a,len;
        if(cursor!=size||!verify(&crc)||layout()!=OTA_OK||board_battery()<2900)return 5;
        if(mbr_write_part(PART_TYPE_APP,STAGE,size,crc)||mbr_probe(false)||
           mbr_read_part(PART_TYPE_APP,&a,&len,&res_crc)||a!=STAGE||len!=size||crc!=res_crc)return 5;
        committed=1;reset_at=now+400;
    }else return 1;
    last=now;return 0;
}
void product_update_command(const u8 *p,unsigned n,u32 now){
    u8 detail=OTA_OK;
    unsigned err=dispatch(p,n,now,&detail);
    u8 b[12]={'E','2','U','1',n>=2?p[1]:255,err,committed,detail};
    memcpy(b+8,&cursor,4);product_publish(b,sizeof b);S[9]=err;
}
void product_update_poll(u32 now){
    if(committed&&(i32)(now-reset_at)>=0)drv_pmu_force_reboot();
    if(!committed&&product_ota_busy&&now-last>=120000)product_ota_busy=false;
}
void product_update_disconnect(void){if(!committed)product_ota_busy=false;}
#endif
