"use strict";
const ELinkOTA=(()=>{
    const P=ELinkProtocol;
    const da=P.branches[3].board,om=P.branches[1].board,quad=P.branches[5].board;
    async function validate(p,target){
        if(p?.format==="elink-update-2"){
            if(!Array.isArray(p.images)||![2,3].includes(p.images.length)||!p.images.every(x=>x?.version===p.version&&x.format==="elink-update-1")||
                !(p.images.length===3?[da,om,quad]:[da,om]).every(board=>p.images.filter(x=>x.board===board).length===1))throw Error("升级包硬件清单无效");
            if(target){
                const entry=p.images.find(x=>x.board===target);
                if(!entry)throw Error("升级包与屏幕硬件不匹配");
                return validate(entry,target);
            }
            const images=await Promise.all(p.images.map(x=>validate(x,x.board)));
            return {version:p.version,bytes:images.reduce((n,i)=>n+i.bytes,0),targets:images.length};
        }
        if(target&&p?.board!==target)throw Error("升级包与屏幕硬件不匹配");
        if((p?.board===om||p?.board===quad)&&p.format==="elink-update-1"){
            const raw=P.decode64(p.application),v=P.view(raw);
            if(raw.length<204||raw.length>0x26000||!/^([a-f0-9]{8})$/.test(p.firmware_id)||
                v.getUint32(36,true)!==0x404000||v.getUint32(40,true)!==0x46533252||
                v.getUint32(52,true)!==0x6626a100||await P.sha256(raw)!==p.sha256)throw Error("OM6626 镜像校验失败");
            const sp=v.getUint32(0,true),pc=v.getUint32(4,true);
            if(sp<=0x20000000||sp>0x20014000||(sp&7)||!(pc&1)||pc<0x404000||pc>=0x404000+raw.length)throw Error("OM6626 启动向量无效");
            const tag=p.board===quad?"EL213OM1ZK2B":"EL213OM1ZK21";let count=0;
            for(let i=0;i+16<=raw.length;i++)if(raw[i]===69&&[...tag].every((c,j)=>raw[i+j]===c.charCodeAt(0))&&P.hex(raw.subarray(i+12,i+16))===p.firmware_id)count++;
            if(count!==1)throw Error("升级包与屏幕硬件不匹配");
            return {board:p.board,raw,version:p.version,firmware_id:p.firmware_id,sha256:p.sha256,bytes:raw.length};
        }
        if(!p||p.board!=="da14585-5pad-bwr-250x122"||p.format!=="elink-update-1")throw Error("请选择此屏幕专用的 .elink-update.json 升级包");
        const raw=P.decode64(p.application),v=P.view(raw),state=0xe2d4;
        if(p.firmware_id==="bc461390"||P.hex(raw.subarray(state+28,state+32))==="bc461390")throw Error("固件 1.5.41 已撤回，请勿安装。");
        if(raw.length<state+32||raw.length>65472||v.getUint32(4,true)!==0x07fc0111||P.hex(raw.subarray(state,state+5))!=="454c4b3101")throw Error("升级包不是受支持的应用镜像，不能使用完整 SPI 镜像");
        if(await P.sha256(raw)!==p.sha256||P.hex(raw.subarray(state+28,state+32))!==p.firmware_id)throw Error("固件 SHA256 或版本标识不一致");
        const magic=[121,19,165,249,134,236,90,6];let pos=-1;for(let i=0;i<=raw.length-10;i++)if(magic.every((x,j)=>raw[i+j]===x)){pos=i;break;}if(pos<0)throw Error("缺少 HMCLOCK 版本标记");
        return {board:da,raw,version:p.version,firmware_id:p.firmware_id,sha256:p.sha256,bytes:raw.length,native_version:0xa50f0000+v.getUint16(pos+8,true)};
    }
    function image(meta){const size=Math.ceil((meta.raw.length+64)/256)*256,b=new Uint8Array(size),v=P.view(b);b.fill(255);v.setUint32(0,0x00aa5170,true);v.setUint32(4,meta.raw.length,true);v.setUint32(8,P.crc32(meta.raw),true);v.setUint32(28,meta.native_version,true);b[32]=0;b.set(meta.raw,64);return b;}
    return {validate,image,da,om,quad};
})();
if(typeof module!=="undefined")module.exports=ELinkOTA;
