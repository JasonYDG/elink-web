"use strict";
const portable={device:null,address:"",session:"",connecting:null,attempt:null,paused:sessionStorage.getItem("elink-paused")==="1",reconnect:false,retryAfter:0,retryCount:0};
const ELinkBLE = (() => {
    const P=ELinkProtocol,L=ELinkLocal,sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const idleTimeoutMs=3*60*1000;
    // Web Bluetooth has a single active display. Background status refreshes,
    // programmatic clicks and re-rendered controls never extend its lease.
    function noteInteraction(event){
        if(!event.isTrusted||document.hidden||!portable.session||!portable.device?.gatt.connected)return;
        if(event.type==="pointermove"&&!event.movementX&&!event.movementY&&!event.buttons)return;
        lastActivity=Date.now();
    }
    for(const type of ["pointerdown","pointermove","keydown","click","input","change","wheel","touchstart","touchmove"]){
        document.addEventListener?.(type,noteInteraction,{capture:true,passive:true});
    }
    let control,volts,caps={},battery={},working=false,closing="",lastActivity=0,strictPixels=false;
    const knownDevices=new Map(),capCache=new Map(),payloadCache=new Map();
    const rescanAddresses=new Set(),connectAttempts=new WeakMap();
    let limitedChannel=null,batterySample=null;
    const cacheKey=s=>JSON.stringify([portable.device.id,s.firmware_id]);
    let gattTail=Promise.resolve();
    function serialGatt(action){
        const channel=control,device=portable.device;
        const op=gattTail.then(()=>{
            if(!channel||control!==channel||portable.device!==device||!device?.gatt.connected)throw Object.assign(Error("屏幕蓝牙已断开"),{connection:true});
            return action();
        });
        gattTail=op.catch(()=>{});
        return op;
    }
    async function bounded(promise,label,ms=8000,device=portable.device,lateConnect=false){
        let timer,expired=false;
        const attempt=lateConnect?{}:null;
        if(lateConnect)connectAttempts.set(device,attempt);
        try{
            const deadline=new Promise((_,reject)=>{
                const stop=()=>{
                    expired=true;device?.gatt.disconnect();
                    reject(Object.assign(Error(label+"超时，已断开蓝牙以停止旧命令"),{connection:true,timeout:true}));
                };
                // Give an outstanding ATT operation one grace period without issuing another operation.
                timer=setTimeout(stop,ms===8000?ms+1800:ms);
            });
            return await Promise.race([promise.then(value=>{
                if(expired&&lateConnect&&connectAttempts.get(device)===attempt)device.gatt.disconnect();
                return value;
            }),deadline]);
        }finally{clearTimeout(timer);}
    }
    async function channels(device){const service=await bounded(device.gatt.getPrimaryService(P.service),"查找屏幕服务",15000,device),nextControl=await bounded(service.getCharacteristic(P.control),"查找屏幕控制通道",15000,device);let nextVolts=null;try{nextVolts=await bounded(service.getCharacteristic(P.volts),"查找屏幕电量通道",15000,device);}catch(e){if(e.timeout)throw e;}control=nextControl;volts=nextVolts;batterySample=null;limitedChannel=null;liveName=null;}
    async function writeRaw(b,large=false,timeout=8000){
        if(!portable.device?.gatt.connected||!control){const e=Error("屏幕蓝牙已断开");e.connection=true;throw e;}if(!(b instanceof Uint8Array)||!b.length||b.length>(large?136:20))throw Error("蓝牙写入长度不合法");
        try{await bounded(control.writeValueWithResponse?control.writeValueWithResponse(b):control.writeValue(b),"蓝牙写入 "+P.hex(b.subarray(0,2)).toUpperCase()+"（"+b.length+" 字节）",timeout);}catch(e){if(!e.timeout){const cause=e;e=Error("蓝牙写入 "+P.hex(b.subarray(0,2)).toUpperCase()+"（"+b.length+" 字节）："+cause.message,{cause});e.name=cause.name;}e.connection=true;throw e;}
    }
    async function readRaw(characteristic,timeout){if(!portable.device?.gatt.connected||!characteristic){const e=Error("屏幕蓝牙已断开");e.connection=true;throw e;}try{const v=await bounded(characteristic.readValue(),"蓝牙读取",timeout);return new Uint8Array(v.buffer,v.byteOffset,v.byteLength);}catch(e){e.connection=true;throw e;}}
    const write=(...args)=>serialGatt(()=>writeRaw(...args));
    const read=characteristic=>serialGatt(()=>readRaw(characteristic,8000));
    function transient(e){return !e.timeout&&portable.device?.gatt.connected&&(e.name==="NetworkError"||/already in progress/i.test(e.message));}
    async function exchange(command,decode,timeout,delay){
        const channel=control;
        await writeRaw(command,false,timeout);
        for(const wait of [delay,60,150]){
            await sleep(wait);
            const b=await readRaw(channel,timeout);
            try{
                const value=decode(b);
                if(command[0]===0x9d&&b.length===32&&wait!==150)throw Error("显示能力返回无效");
                if(command[0]===0xb4&&value.slot!==command[1])throw Error("提醒槽位回执不一致");
                if(command[0]===0xbd&&command[1]===6&&value!==command[2]+1)throw Error("图库区域检查进度不一致");
                return value;
            }catch(e){
                if(wait===150)throw Error(e.message+"（指令 "+P.hex(command).toUpperCase()+"，收到 "+b.length+" 字节："+P.hex(b.subarray(0,32))+"）",{cause:e});
            }
        }
    }
    async function query(command,decode,timeout=8000,fence=true){
        const code=command[0],preflight=code===0xbd&&command[1]===6;
        const untagged=[0x9a,0xa1,0xb7].includes(code)||(code===0xbd&&command[1]===5);
        const delay=preflight?60:(untagged||code===0xba)?32:20;
        for(let attempt=0;;attempt++){
            try{return await serialGatt(async()=>{
                // Unknown pixels have no offset echo. Observe a different-shaped reply before requesting each block.
                if(untagged&&fence)await exchange(Uint8Array.of(0x93),P.status,timeout,20);
                return exchange(command,decode,timeout,delay);
            });}catch(e){
                if(attempt===2||(e.connection&&!transient(e)))throw e;
                if(code!==0x93)await idle(await status(timeout),190);
                else await sleep(80);
            }
        }
    }
    async function status(timeout=8000){return {...await query(Uint8Array.of(0x93),P.status,timeout),...caps,...battery};}
    function block(size){return b=>{if(b.length!==size)throw Error("像素读回长度不一致");return b;};}
    function matchBlock(expected,message){return b=>{if(!P.equal(b,expected))throw Error(message);return b;};}
    async function idle(s,seconds=95){const start=Date.now();while(true){if(s.error&&s.error!==2)throw Error("设备报错："+s.error);if(!s.busy)return s;if(Date.now()-start>seconds*1000)throw Error("屏幕仍忙，请等待后读取状态");await sleep(Date.now()-start<2000?350:600);s=await status();}}
    async function committed(j,phase){await L.updateJob(j,{committed:true,status:"awaiting_display",phase});}
    // Yellow-paper behaviour exists from firmware 1.5.54; older four-colour builds keep the generic path.
    function yellowLineage(s){const v=typeof firmwareVersions==="undefined"?{}:firmwareVersions;const ver=v[s?.firmware_id];return !!(s?.four_color&&ver&&ver.localeCompare("1.5.54","en",{numeric:true})>=0);}
    async function configure(c,s,weekLanguage){
        c=P.settings({...c,advertise_minutes:1,window_seconds:0});
        if(yellowLineage(s))c={...c,mode:0};else if(s.zkc21v)c={...c,mode:s.minute_region_refresh&&c.mode!==0?2:0,refresh_minutes:s.firmware_id==="7a6b3231"?Math.max(5,c.refresh_minutes):c.refresh_minutes};else if(c.mode===0)c={...c,mode:2};
        if(c.mode===1&&!s.global_clock_refresh)throw Error("此固件不支持笔画局刷，请先升级固件");if(c.mode===2&&!s.minute_region_refresh)throw Error("此固件不支持分钟局刷");if(c.clock_timezone!=="local"&&!s.timezone_clock)throw Error("欧洲时钟需要 V1.3.0 固件");
        s=await idle(s);
        const tz=P.timezone(c.clock_timezone,new Date(),s.english_clock&&(weekLanguage?weekLanguage==="en":P.englishClock(c.clock_timezone,c.clock_language)));
        const policy={mode:c.mode,full_every:c.full_every},timing={clock_refresh_minutes:c.refresh_minutes,advertise_every_minutes:1,advertise_window_seconds:0};
        const zone=s.timezone_clock?{clock_timezone:tz[1]?"Europe/Amsterdam":"local",clock_summer_time:!!tz[2]}:{};
        if(s.english_clock)zone.clock_language=tz[3]?"en":"zh-CN";
        const differs=(state,wanted)=>Object.entries(wanted).some(([k,v])=>state[k]!==v);
        const wanted={...zone,...policy,...timing};
        if(!s.error&&!differs(s,wanted))return s;
        if(differs(s,zone))await write(tz);
        if(s.error||differs(s,policy))await write(Uint8Array.of(0x94,c.mode,c.full_every));
        if(differs(s,timing))await write(Uint8Array.of(0x99,c.refresh_minutes,1,0));
        const actual=await status();
        if(actual.error||differs(actual,wanted))throw Error("设备设置读回不一致");return actual;
    }
    function reminderOffset(zone,now=new Date()){
        return P.europeanClock(zone)?-now.getTimezoneOffset()*60:P.zoneOffset(zone,now);
    }
    async function sync(c,s,quiet){
        const now=new Date();
        const album=s.offline_album&&[7,8,19].includes(s.display_mode)?await albumState():null,resume=album?.enabled&&!album.writing;
        if(s.offline_reminders)await write(P.packet(0xb3,[[4,reminderOffset(c.clock_timezone,now),true]]));const packet=P.sync(c.clock_timezone,now,!!(quiet||resume)&&!!s.quiet_sync);await write(packet);await sleep(300);
        if(resume)try{await write(P.packet(0xbd,[[1,3],[1,album.calendar_language==="en"?9:album.mode],[2,album.interval_minutes]]));const check=await status();if(check.error)throw Error("校时后图库恢复未确认："+check.error);}catch(e){e.submitted=true;throw e;}
        return packet;
    }
    async function initialized(c,s){s=await configure(c,s);if(!s.time_initialized){await sync(c,s,true);s=await status();if(!s.time_initialized)throw Error("首次校时未取得设备确认，未开始传图");}return idle(s);}
    async function completed(j,generation,mode,transfer){
        const end=Date.now()+190000;
        while(Date.now()<end){
            await sleep(end-Date.now()>188000?350:600);
            const s=await status();
            if(j.action==="overview"&&mode===5&&s.error===2&&!s.busy&&s.display_generation===generation){
                await L.updateState(j.address,s);
                await L.updateJob(j,{committed:false});
                throw Error(ui("屏幕暂时无法切换提醒界面，请稍后再点“应用”。"));
            }
            if(s.error)throw Error("提交后设备报错："+s.error);
            if(!s.busy&&s.display_mode===mode&&(transfer===undefined||s.transfer_id===transfer)&&s.display_generation!==generation){
                await L.updateState(j.address,s);
                return s;
            }
        }
        throw Error("190 秒内未取得刷新完成回执，请读取状态并查看屏幕");
    }
    async function slots(includeRuntime=true){const values=[];for(let i=0;i<8;i++){const s=await query(Uint8Array.of(0xb4,i),P.slot);if(includeRuntime&&caps.reminder_summary)Object.assign(s,await query(Uint8Array.of(0xbb,i),P.runtime));values.push(s);}return values;}
    async function ram({progress,expected,photo,error}={}){
        const frame=new Uint8Array(8000);
        for(const plane of [0,4000])for(let off=0;off<4000;off+=128){
            const offset=plane+off,count=Math.min(128,4000-off);
            // The calendar sidebar is rendered by firmware. Only compare supplied image columns.
            const skip=photo?Math.max(0,1216-off):0;
            const bytes=await query(P.packet(0x9a,[[2,offset]]),b=>{
                block(128)(b);
                if(expected&&skip<count&&!P.equal(b.subarray(skip,count),expected.subarray(offset+skip,offset+count)))throw Error(error);
                return b;
            });
            frame.set(bytes.subarray(0,count),offset);
            if(progress&&((off/128+1)%8===0||off+count===4000))await progress(offset+count);
        }
        return frame;
    }
    async function capture(j,s,options){
        const frame=await ram(options),check=await status();
        if(check.busy||check.error||["display_mode","display_generation","transfer_id","firmware_id"].some(k=>check[k]!==s[k]))
            throw Object.assign(Error("读回期间页面已变化，请重新读取状态"),{pageChanged:true});
        await L.updateJob(j,{payload:{...j.payload,display_png:ELinkRenderer.png(frame,yellowLineage(s))}});
        return frame;
    }
    async function albumState(){try{
        const a=await query(Uint8Array.of(0xbd,0),P.album);
        if(Number.isInteger(caps.album_capacity)){
            if(a.count>caps.album_capacity||a.staged_count>caps.album_capacity)throw Error("设备图库数量超出报告容量");
            a.capacity=caps.album_capacity;
        }
        return a;}catch(e){if(e.connection)throw e;const s=await status();if(s.error!==6)throw e;
            if((s.om_app_ota||s.firmware_id==="7a6b3438")){
                if(s.busy)throw e;
                await write(Uint8Array.of(0x99,s.clock_refresh_minutes,
                    s.advertise_every_minutes,s.advertise_window_seconds));
                const checked=await status();
                if(checked.error||checked.busy)throw Error(ui("图库探测后状态未恢复，设备错误码 {0}",checked.error));
                const key=cacheKey(s);
                if(capCache.has(key))capCache.set(key,{...capCache.get(key),offline_album:false});
            }
            caps.offline_album=false;return null;}}
    async function albumSlot(j,s){
        s=await idle(s,190);const a=await albumState(),p=j.payload,index=p.index;
        P.int(index,0,6,"卡槽");P.int(p.sequence,0,4294967295,"图库版本");P.int(p.crc32,0,4294967295,"图片校验值");
        if(!a||a.writing||index<0||index>=a.count||a.sequence!==p.sequence||a.crc32[index]!==p.crc32)throw Error("图库已变化，请重新读取状态，未切换图片");
        let frame=j.action==="album_read"?null:L.albumFrame(a,index);
        if(!frame){
            if(!s.album_readback)throw Error("读取卡槽原图需要 1.5.11 或更新固件");
            frame=new Uint8Array(8000);
            for(let off=0;off<8000;off+=128){
                await L.updateJob(j,{phase:"读取卡槽 "+(index+1)+" 原图 · "+off+"/8000 字节",progress:5+Math.floor(35*off/8000)});
                frame.set(await query(P.packet(0xbd,[[1,5],[1,index],[2,off]]),block(Math.min(128,8000-off))),off);
            }
        }
        if(frame.length!==8000||P.crc32(frame)!==a.crc32[index])throw Error("图库原图CRC32校验失败");
        const after=await albumState();if(!after||["sequence","count","crc32","photo_x","calendar_language","mode","interval_minutes","enabled"].some(k=>JSON.stringify(after[k])!==JSON.stringify(a[k])))throw Error("读回期间图库配置已变化，请重新读取");
        const frames=[];frames[index]=frame;const album=await L.restoreAlbum(after,frames);s={...s,...await status(),album};await L.updateState(j.address,s);
        if(j.action==="album_read")return {result:"album_original_verified",album_slot:index,album,optical_result_verified:false};
        // shortcut: current firmware needs a single-image upload; use native slot selection when the protocol supports it.
        const display=album.mode?P.photoFrame(frame,album.photo_x[index]):frame;
        await L.updateJob(j,{payload:{...p,calendar_language:album.calendar_language||"zh-CN",kind:"image",frame:P.bytes64(display),sha256:await P.sha256(display),png:ELinkRenderer.png(display,yellowLineage(s))}});
        const receipt=await publish(j,s,!!album.mode),check=await albumState();
        if(!check||check.enabled||check.running||check.writing||["count","crc32","photo_x","calendar_language","mode","interval_minutes"].some(k=>JSON.stringify(check[k])!==JSON.stringify(album[k]))||check.sequence!==((album.sequence+Number(album.enabled||album.writing))>>>0))throw Error("切换后图库配置不一致，请读取状态核对");
        const state={...await status(),album:await L.restoreAlbum(check,[])};await L.updateState(j.address,state);
        return {...receipt,result:"album_slot_display_verified",album_slot:index,album:state.album};
    }
    async function stopAlbum(j,s){
        if(!s.offline_album)return s;s=await idle(s,190);let album=await albumState();if(!album)return {...s,offline_album:false};
        if(album.enabled||album.writing){await committed(j,"停止轮播并核对设备配置");await write(Uint8Array.of(0xbd,4));s=await status();album=await albumState();if(s.error||!album||album.enabled||album.running||album.writing)throw Error("停止轮播的回执不一致");}
        s.album=album;await L.updateState(j.address,s);return s;
    }
    async function capacityProbe(size,s){
        const probe=new Uint8Array(size);probe[0]=0x93;
        // ELK1 rejects padded status requests without storage writes; transport acceptance proves this size.
        await write(probe,true);await write(Uint8Array.of(0x94,s.mode,s.full_every));const after=await status();
        if(after.error||after.firmware_id!==s.firmware_id||after.mode!==s.mode||after.full_every!==s.full_every){const e=Error("蓝牙长包检查未完成，尚未写入图像或固件");e.capacityMismatch=true;throw e;}
    }
    async function transferAmount(s){
        if((s.max_image_payload||17)<128||limitedChannel===control)return 17;
        const key=cacheKey(s);
        if(payloadCache.has(key))return payloadCache.get(key);
        try{await capacityProbe(131,s);}catch(e){if(e.capacityMismatch||e.timeout||!portable.device?.gatt.connected)throw e;limitedChannel=control;return 17;}
        payloadCache.set(key,128);return 128;
    }
    // Only offset-addressed writes can recover a lost ATT response from the device cursor.
    async function writeChunk(packet,large,cursor){
        for(let attempt=0;;attempt++){
            try{await write(packet,large);return true;}catch(e){
                const sizeRejected=large&&/length|capacity|size|too long|not supported/i.test(e.cause?.message||e.message);
                if(e.timeout||!portable.device?.gatt.connected||(!sizeRejected&&!transient(e)))throw e;
                const offset=P.view(packet).getUint16(1,true),received=await cursor();
                if(received===offset+packet.length-3)return true;
                if(received!==offset)throw Error("设备接收位置不一致，已停止传输");
                if(large)return false;
                if(attempt===2)throw e;
                await sleep(60*(attempt+1));
            }
        }
    }
    async function uploadFrame(j,frame,transfer,progress){
        const before=await status(),sum=frame.reduce((a,b)=>a+b,0)&65535;
        let amount=await transferAmount(before),packets=0;
        const begin=P.packet(0x95,[[2,transfer],[2,sum]],P.isApiMode(before.display_mode)?Uint8Array.of(0):undefined);
        await write(begin);let check=await status();if(check.error||check.transfer_id!==transfer||check.display_mode!==1)throw Error("设备拒绝开始传图");
        for(let off=0;off<frame.length;){
            const bytes=frame.subarray(off,off+amount),packet=new Uint8Array(3+bytes.length);
            packet[0]=0x96;P.view(packet).setUint16(1,off,true);packet.set(bytes,3);
            const sent=await writeChunk(packet,amount>17,async()=>{
                if(!Object.keys(caps).length)throw Error("设备传输状态不一致");
                await query(Uint8Array.of(0x9d),P.capabilities);
                const cur=await status();
                if(cur.error||cur.display_mode!==1||cur.transfer_id!==transfer)throw Error("设备传输状态不一致");
                return cur.received;
            });
            if(!sent){amount=17;limitedChannel=control;payloadCache.delete(cacheKey(before));continue;}
            off+=packet.length-3;packets++;
            if(packets%32===0||off===frame.length){check=await status();if(check.error||check.transfer_id!==transfer||check.received!==off)throw Error("接收位置不一致，已停止传输");await L.updateJob(j,progress(off));}
        }
        if(check.sum16!==sum)throw Error("图片校验和不一致");return {...check,pixel_payload_bytes:amount,pixel_packets:packets};
    }
    async function installAlbum(j,s){
        const english=j.payload.mode==="calendar"&&calendarEnglish(j.payload,s);
        if(!s.offline_album||!s.album_minute_tick)throw Error("离线轮播需要 1.5.9 或更新固件，请升级后读取状态");
        const p=j.payload,frames=p.items.map(x=>P.decode64(x.frame)),device=portable.device;
        if(!frames.length||frames.length>(s.album_capacity||4)||frames.some(f=>f.length!==8000))throw Error("图库数量超出此固件上限");
        for(let i=0;i<frames.length;i++)if(await P.sha256(frames[i])!==p.items[i].sha256)throw Error("排队图库像素校验失败");
        s=await idle(s,190);let a=await albumState();if(!a||a.protocol_version<2)throw Error("设备不支持分步保存图库");
        const crcs=frames.map(P.crc32),positions=p.items.map(x=>x.photo_x),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),reuse=!a.writing&&a.has_config&&a.count===frames.length&&same(a.crc32,crcs)&&same(a.photo_x,positions);
        if(p.expected_sequence!==undefined&&(a.sequence!==p.expected_sequence||(!reuse&&frames.length>p.max_image_writes)))throw Error("设备图库或写图数量已变化，请重新读取并确认；尚未写入图片");
        if(!reuse&&!a.has_config)for(let part=0;part<120;part++){
            await L.updateJob(j,{phase:"只读检查图库分区 · "+part+"/120 KiB",progress:3});
            let checked;try{checked=await query(Uint8Array.of(0xbd,6,part),P.albumPreflight);}catch(e){if(e.connection)throw e;const check=await status();if(check.error===1)throw Error("首次图库初始化需要固件 1.5.13，请升级后重新保存；尚未写入图库");throw e;}
            if(checked!==part+1)throw Error("图库分区检查进度不一致，尚未初始化图库");
        }
        // Only metadata creation can write here; all first-use region checks have already yielded between requests.
        if(!reuse){await L.updateJob(j,{phase:"检查图库分区，准备非活动图像区（首次检查可能较慢，请保持连接）",progress:3,committed:true});await write(Uint8Array.of(0xbd,1),false,30000);const check=await status(30000);if(check.error)throw Error("图库分区拒绝写入："+check.error);}
        if(p.mode==="calendar"){
            const previous=L.device(j.address).settings;
            const settings=P.settings({...previous,clock_timezone:p.clock_timezone??previous.clock_timezone});
            s=await configure(settings,s);
            if(!reuse||!s.time_initialized||p.clock_timezone!==undefined)await sync(settings,s,true);
            s=await idle(await status(),190);
            await L.saveSettings(j.address,settings);
        }
        a=await albumState();const sequence=(((a.has_config?a.sequence:1)+1)>>>0),generation=s.display_generation;
        for(let i=0;i<(reuse?0:frames.length);i++){
            const transfer=1+crypto.getRandomValues(new Uint16Array(1))[0]%65535;
            await uploadFrame(j,frames[i],transfer,n=>({phase:"上传第 "+(i+1)+"/"+frames.length+" 张 · "+n+"/8000 字节",progress:5+Math.floor(75*(i+n/16000)/frames.length)}));
            for(let step=0;step<32;step++){
                await write(P.packet(0xbd,[[1,2],[1,i],[1,positions[i]],[4,crcs[i]],[1,step]]));
                // Firmware checks every ordered write and accumulates read-back CRC; query each four-block checkpoint.
                if(step%4===3){const check=await status();if(check.error)throw Error("图库块写入或校验失败："+check.error);await L.updateJob(j,{phase:"保存第 "+(i+1)+" 张 · "+(step+1)+"/32 块已校验",progress:5+Math.floor(75*(i+(1+(step+1)/32)/2)/frames.length)});}
            }
            a=await albumState();if(!a?.writing||a.staged_count!==i+1||a.save_step!==0)throw Error("图库保存进度与设备回执不一致");
        }
        const mode=Number(p.mode==="calendar");await committed(j,"提交播放列表，等待首张刷新和读回校验");await L.updateJob(j,{progress:88});
        let recovered=false,check;
        try{await write(P.packet(0xbd,[[1,3],[1,english?9:mode],[2,p.interval_minutes]]),false,190000);}catch(e){if(!e.connection)throw e;recovered=true;}
        for(let attempt=0;;attempt++)try{
            if(recovered){
                if(portable.paused||portable.device!==device||portable.address!==j.address)throw Error("目标屏幕已变化，图库结果待核对");
                await L.updateJob(j,{phase:"图片已发送，正在恢复连接以确认保存结果（"+(attempt+1)+"/3）",progress:90});
                try{device.gatt.disconnect();await sleep(1000);await bounded(device.gatt.connect(),"图库提交后重连",15000,device,true);await channels(device);}catch(e){e.connection=true;throw e;}
                if(portable.paused||portable.device!==device||portable.address!==j.address)throw Error("目标屏幕已变化，图库结果待核对");portable.session=device.id;
            }
            await L.updateJob(j,{phase:"图片已发送，等待屏幕刷新并核对图库清单",progress:91});check=await idle(await status(),190);a=await albumState();
            if(check.firmware_id!==s.firmware_id||check.display_mode!==(english?19:7+mode)||check.display_generation===generation||!a||!a.enabled||!a.running||a.writing||a.index!==0||a.sequence!==sequence||a.count!==frames.length||a.mode!==mode||(a.calendar_language==="en")!==english||a.interval_minutes!==p.interval_minutes||!same(a.crc32,crcs)||!same(a.photo_x,positions))throw Error("播放列表提交后的读回配置不一致，请读取状态核对");
            if(strictPixels){
                await capture(j,check,{
                    expected:mode?P.photoFrame(frames[0],positions[0]):frames[0],photo:!!mode,error:"图库首张像素读回不一致",
                    progress:bytes=>L.updateJob(j,{phase:"正在核对首张画面 · "+bytes+"/8000 字节",progress:93+Math.floor(4*bytes/8000)})
                });
            }
            break;
        }catch(e){if(!e.connection||attempt===2)throw e;recovered=true;}
        check={...check,album:a};
        // shortcut: this firmware starts rotation on commit; use a paused commit when firmware supports it.
        if(p.auto_rotate!==true){await L.updateJob(j,{phase:"保存已核对，关闭自动换图",progress:98});check=await stopAlbum(j,check);a=check.album;}
        check.album=await L.restoreAlbum(a,[]);await L.updateState(j.address,check);L.stopPlans(j.address);
        return {...check,result:reuse?"album_config_verified":"album_flash_verified",display_pixels_read:strictPixels,generation_after:check.display_generation,offline:true,reused_gallery:reuse,recovered_after_disconnect:recovered,transmitted_image_bytes:reuse?0:8000*frames.length,optical_result_verified:false};
    }
    async function rotateAlbum(j,s){
        if(!s.offline_album||!s.album_minute_tick)throw Error("自动换图需要 1.5.9 或更新固件");
        P.int(j.payload.sequence,0,4294967295,"图库版本");P.int(j.payload.interval_minutes,60,10080,"轮播间隔");if(typeof j.payload.auto_rotate!=="boolean")throw Error("自动换图开关无效");
        s=await idle(s,190);const p=j.payload,a=await albumState(),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),keys=["sequence","count","crc32","photo_x","calendar_language","mode","interval_minutes","enabled"];
        if(!a?.count||a.writing||keys.some(k=>!same(a[k],p.expected_album?.[k]))||a.sequence!==p.sequence)throw Error("设备图库已变化，请重新读取设置；尚未提交");
        if(!p.auto_rotate){const stopped=await stopAlbum(j,{...s,album:a});stopped.album=await L.restoreAlbum(stopped.album,[]);await L.updateState(j.address,stopped);return {...stopped,result:"album_rotation_stopped",transmitted_image_bytes:0};}
        const device=portable.device;let recovered=false,check,after;
        await committed(j,"仅保存自动换图设置，不上传图片");
        try{await write(P.packet(0xbd,[[1,3],[1,a.calendar_language==="en"?9:a.mode],[2,p.interval_minutes]]),false,190000);}catch(e){if(!e.connection)throw e;recovered=true;}
        for(let attempt=0;;attempt++)try{
            if(portable.paused||portable.device!==device||portable.address!==j.address)throw Error("目标屏幕已变化，自动换图结果待核对");
            if(recovered){try{device.gatt.disconnect();await sleep(1000);await bounded(device.gatt.connect(),"自动换图设置后重连",15000,device,true);await channels(device);}catch(e){e.connection=true;throw e;}}
            if(portable.paused||portable.device!==device||portable.address!==j.address)throw Error("目标屏幕已变化，自动换图结果待核对");
            check=await idle(await status(),190);after=await albumState();
            if(check.firmware_id!==s.firmware_id||check.display_mode!==(a.calendar_language==="en"?19:7+a.mode)||!after?.enabled||!after.running||after.writing||after.sequence!==((a.sequence+1)>>>0)||after.interval_minutes!==p.interval_minutes||["count","crc32","photo_x","calendar_language","mode"].some(k=>!same(after[k],a[k])))throw Error("自动换图设置读回不一致，请读取状态核对");
            break;
        }catch(e){if(!e.connection||attempt===2)throw e;recovered=true;}
        check.album=await L.restoreAlbum(after,[]);await L.updateState(j.address,check);L.stopPlans(j.address);
        return {...check,result:"album_rotation_verified",transmitted_image_bytes:0,recovered_after_disconnect:recovered,optical_result_verified:false};
    }
    async function omUpdatePacket(packet,cursor){
        return serialGatt(async()=>{
            await writeRaw(packet,true,18000);
            const reply=await readRaw(control,8000);
            if(reply.length!==12||P.hex(reply.subarray(0,4))!=="45325531"||reply[4]!==packet[1])
                throw Error("OM6626 升级回执不匹配");
            if(!reply[5]&&reply[7])throw Error("OTA 明细与成功回执不符");
            if(reply[5])throw Object.assign(Error("OM6626 升级失败，设备错误码 "+reply[5]),{deviceCode:reply[5],deviceDetail:reply[7],guardSample:P.view(reply).getUint32(8,true)});
            if(P.view(reply).getUint32(8,true)!==cursor||!!reply[6]!== (packet[1]===2))
                throw Error("OM6626 升级回执的写入位置或提交标记不符");
        });
    }
    async function omBeginFailure(code,detail,meta,sourceId,guardSample){
        // FF02 on T2 reports filtered voltage. The guard uses a separate ADC reading.
        let mv=null;
        try{mv=P.battery(await read(volts)).battery_mv;}catch(_){}
        const receipt={result:"ota_begin_rejected",source_firmware_id:sourceId,firmware_id:meta.firmware_id,
            sha256:meta.sha256,device_error:code,bytes_sent:0,battery_mv_after_rejection:mv};
        let message="OM6626 拒绝开始升级（错误码 "+code+"），已发送 0 字节固件。";
        // Byte 7 is zero on legacy receivers. Only a recognized receiver detail is authoritative.
        const reasons=[null,
            "固件长度超出应用区范围",
            "升级检查时电压读数无效或低于 2900 mV",
            "Flash 未就绪或容量不足",
            "无法读取有效的启动分区表",
            "当前应用的启动记录不符合升级要求",
            "分区范围无效或与升级区域重叠",
            "启动分区表扇区尾部含有需保留的数据",
            "暂存区已有未知数据",
            "写入暂存区标记后回读不一致"
        ];
        if(code===6 && reasons[detail]){
            receipt.device_detail=detail;
            message=ui("OM6626 拒绝开始升级，已发送 0 字节固件。原因是{0}。",ui(reasons[detail]));
            if(detail===2){
                if(["1.5.60","1.5.61","1.5.62","1.5.63","1.5.64","1.5.65","1.5.66","1.5.67","2.0.0","2.0.1","2.0.2"].includes(firmwareVersions[sourceId]))receipt.guard_mv=guardSample>=1500&&guardSample<=3600?guardSample:null;
                message=otaPowerInfo(receipt,sourceId);
            }
        }else if(code===6){
            if(mv===null)message="OM6626 拒绝开始升级（错误码 6），已发送 0 字节固件。未取得有效电压。设备会检查 2900 mV 门槛、Flash 分区和暂存区。";
            else if(mv<2900)message="OM6626 拒绝开始升级（错误码 6），已发送 0 字节固件。随后读到 "+mv+" mV，低于 2900 mV 升级门槛。";
            else message="OM6626 拒绝开始升级（错误码 6），已发送 0 字节固件。随后读到 "+mv+" mV。设备未区分瞬时电压、Flash 分区或暂存区检查失败。";
        }
        return Object.assign(Error(message),{otaBeginReceipt:receipt});
    }
    // A new firmware only needs the archive once, even after an interrupted OTA restart.
    const useCourse=s=>typeof ELinkLessons!=="undefined"&&ELinkLessons.match(s);
    async function resourceCursor(){
        for(let i=0;i<85;i++){
            const reply=await query(Uint8Array.of(0xbe),b=>{
                if(b.length!==6||b[0]!==0xbe||b[1]!==0x65)throw Error("资源状态无效");
                const cursor=P.view(b).getUint16(4,true);
                if(cursor>32768||cursor%16||b[3]!==Number(cursor===32768))throw Error("资源位置无效");
                return {cursor,error:b[2]};
            });
            if(!reply.error)return reply.cursor;
            if(reply.error===6)throw Error("安装资源需要至少 2.80 V，请更换电池后重连");
            if(reply.error!==2)throw Error("设备存储区不可用，已停止资源写入");
            await sleep(450);
        }
        throw Error("屏幕正在刷新，请稍后重连以继续安装资源");
    }
    // 1.5.65/66 can boot without their archive but will then refuse BC and BD.
    // Accept only the exact BE 7 response with zero cursor on these OM releases.
    async function oldArchiveDenied(s){
        if(!["528036ff","2fc67394","c5b8acc7","5fc13e09"].includes(s.firmware_id)||
           !s.om_app_ota||!useCourse(s)||s.busy||(s.display_mode&31)===1)return false;
        return query(Uint8Array.of(0xbe),v=>{
            if(v.length!==6||v[0]!==190||v[1]!==101)throw Error("旧版资源回执无效");
            return P.hex(v)==="be6507000000";
        });
    }
    async function courseStart(theme){
        const set=theme!==undefined;
        const cmd=set?Uint8Array.of(0xc4,1,theme):Uint8Array.of(0xc4);
        const b=await query(cmd,v=>{
            if(v.length!==10||P.hex(v.slice(0,5))!=="45444c3101"||v[5]!==Number(set)||
               !ELinkLessons.valid(v[7])||P.view(v).getUint16(8,true)>=261)throw Error("每日英语进度回执无效");
            return v;
        });
        if(b[6])throw Error(({1:"起始类目无效",2:"屏幕忙，请稍后重试",3:"请先校时",5:"每日英语进度写入校验失败",6:"保存起始类目至少需要 2.80 V",7:"屏幕存储区不可用，未保存类目",8:"起始类目记录已满，保留原进度"})[b[6]]||"无法读取每日英语进度");
        if(set&&b[7]!==theme)throw Error("屏幕未确认所选类目");
        return {theme:b[7],anchor:P.view(b).getUint16(8,true)};
    }
    async function installResources(s,j){
        if(!useCourse(s))return s;
        const compat=omStorageVersions[s.firmware_id];
        const prior=firmwareVersions[s.firmware_id]==="1.5.67";
        if(compat||prior){
            if(compat&&compat.hardware!==s.hardware_code)throw Error("当前屏幕与兼容版型号不符");
            const device=portable.device,address=portable.address,channel=control;
            const guard=()=>{if(portable.paused||!device?.gatt.connected||portable.device!==device||portable.address!==address||control!==channel)throw Error("蓝牙连接已改变，请重连原屏幕");};
            const report=()=>query(Uint8Array.of(0xbf),v=>{
                if(v.length!==12||P.hex(v.slice(0,5))!=="45324d3101"||v[5]>2||v[9]>1||v[10]>(prior?7:3)||v[11]<1||v[11]>(prior?3:4))throw Error("分区检查回执无效");
                return v;
            });
            let b=await report();
            guard();
            if(compat){
                const prev=L.device(address).state?.firmware_id;
                if(j||b[11]===4||(prev&&prev!==s.firmware_id)){
                    await L.resetForUpgrade(address,s.firmware_id);
                }
                if(b[11]===4){
                    for(let k=0;k<47;k++){
                        guard();
                        const r=await query(Uint8Array.of(0xbf,1),v=>{
                            if(v.length!==8||P.hex(v.slice(0,4))!=="45324331"||v[7]>1||v[6]>47||v[5]>v[6])throw Error("清理回执无效");
                            return v;
                        });
                        if(r[4]===6)throw Error("电量不足，清理已暂停。至少需要 2.80 V，供电稳定后重连继续。");
                        if(r[4]||!r[6]||!r[5]||!!r[7]!==!!(r[5]<r[6]))throw Error("旧数据清理未完成，请重连核对。错误码 "+r[4]);
                        if(j)await L.updateJob(j,{phase:"正在清空本屏旧数据 "+r[5]+" / "+r[6],progress:93});
                        if(!r[7])break;
                    }
                    guard();
                    b=await report();
                    if(b[11]===4)throw Error("清理未完成，请保持供电并重连。");
                    caps={...caps,...await query(Uint8Array.of(0x9d),P.capabilities)};
                }
                guard();
            }
            const msg=b[5]===2?"空间不足或未确认安全分区。使用内存字库，断电后请用本页重连。暂不支持图库、离线提醒和每日英语。":
                (b[5]===1?"已跳过 "+b[7]+" 个分区占用扇区和 "+b[8]+" 个其他扇区。":"标准存储布局。")+"图库 "+b[10]+" 张，离线提醒"+(b[9]?"可用。":"不可用。");
            Object.assign(caps,{storage_message:msg,storage_mode:b[5],album_capacity:b[10],offline_album:!!b[10],offline_reminders:!!b[9]});
            s={...s,...caps};
        }
        const classic=s.firmware_id===da201;
        if(classic){
            const device=portable.device,address=portable.address,channel=control;
            const guard=()=>{if(portable.paused||!device?.gatt.connected||portable.device!==device||portable.address!==address||control!==channel||(j&&address!==j.address))throw Error("蓝牙连接已改变，请重连原屏幕");};
            guard();
            if(s.hardware_code!==3||s.om_app_ota)throw Error("ZKC21S 身份核验失败");
            const off=await resourceCursor();
            const prev=L.device(address).state?.firmware_id;
            if(j||off!==32768||(prev&&prev!==da201))await L.resetForUpgrade(address,da201);
            if(off!==32768){
                await ELinkLessons.archive(s);
                const fresh=await status();
                if(fresh.firmware_id!==da201||fresh.hardware_code!==3||fresh.busy||(fresh.display_mode&31)===1)throw Error("ZKC21S 状态已改变，请重新连接");
                let step=0;
                for(let i=0;i<38&&step<38;i++){
                    guard();
                    const b=await query(Uint8Array.of(0xbf,1),v=>{
                        if(v.length!==7||P.hex(v.slice(0,4))!=="45445231"||v[6]!==38||v[5]>38)throw Error("ZKC21S 清理回执无效");
                        return v;
                    });
                    if(b[4]===6)throw Error("电量偏低，旧数据清理已暂停，请供电稳定后重连。");
                    if(b[4]||b[5]<=step)throw Error("ZKC21S 旧数据清理未完成，请重连。错误码 "+b[4]);
                    step=b[5];
                    if(j)await L.updateJob(j,{phase:"正在清空 ZKC21S 旧数据 "+step+" / 38",progress:93});
                }
                guard();
                if(step!==38)throw Error("ZKC21S 未完成清理");
            }
        }
        if(ELinkLessons.canChoose(s)&&!classic){
            caps.lesson_start=await courseStart();
            s={...s,...caps};
        }
        let off=await resourceCursor();
        if(off===32768)return classic?readDA201(s):s;
        const bytes=await ELinkLessons.archive(s);
        let retries=0,short=false;
        while(off<bytes.length){
            if(portable.paused||!portable.device?.gatt.connected||(j&&portable.address!==j.address))throw Error("连接已中断，请重新连接以继续安装资源");
            if(j)await L.updateJob(j,{phase:ui("安装字库、图形和每日英语 {0}%",Math.floor(100*off/bytes.length)),progress:93+Math.floor(6*off/bytes.length)});
            const end=off+4096-off%4096;
            for(let p=off;p<end;){
                const n=short||p%128?16:128,packet=new Uint8Array(n+3);
                packet.set([190,p&255,p>>8]);packet.set(bytes.subarray(p,p+n),3);
                try{await write(packet,true);}
                catch(e){
                    if(e.timeout||!portable.device?.gatt.connected||short)throw e;
                    short=true;break;
                }
                p+=n;
            }
            const next=await resourceCursor();
            if(next===end||(s.storage_mode===2&&end===12288&&next===32768))retries=0;
            else if(++retries>3)throw Error("资源写入或校验未通过，请重连后继续");
            off=next;
        }
        const ready=await idle({...s,...await status()},190);
        if((classic||compat)&&ready.firmware_id!==s.firmware_id)throw Error("安装资源时设备身份发生变化");
        return classic?readDA201(ready):ready;
    }
    async function readDA201(s){
        const post=await query(Uint8Array.of(0xbc),b=>{
            if(b.length!==16||P.hex(b.slice(0,6))!=="454644310180")throw Error("ZKC21S 存储回执无效");
            return P.view(b).getUint16(6,true);
        });
        const gallery=post===0xa112;
        Object.assign(caps,{lesson_start:await courseStart(),album_capacity:gallery?3:0,offline_album:gallery,storage_mode:0,
            storage_message:"ZKC21S / DA14585 · 字库与每日英语已就绪。"+(gallery?"图库 3 张。":"未匹配图库存储芯片，已停用图库。")});
        return {...s,...caps};
    }
    function knownOmStorage(s,versions){
        return s.om_app_ota&&["1.5.60","1.5.61","1.5.62","1.5.63","1.5.64","1.5.65","1.5.66","1.5.67","2.0.0","2.0.1","2.0.2"].includes(versions[s.firmware_id]);
    }
    async function readOmStorage(s,versions,board){
        // A failed BC leaves the previous GATT value in place. Keep the request
        // and its 93 in the same transaction. query() would discard the cause
        // by running idle() on the latched code before giving it to the caller.
        const report={command:"93",initial_error:s.error,device_error:s.error,checks:[]};
        const channel=control,session=portable.session;
        function rowMatch(r){
            return r.checks.length===3&&r.checks.every((x,i)=>!x.valid&&x.length===32&&x.header==="454c4b31"&&x.error===[1,6,1][i]&&x.sameDevice);
        }
        function guard(v){
            if(channel!==control||session!==portable.session||!board||!knownOmStorage(s,versions)||
                v.firmware_id!==s.firmware_id||v.hardware_code!==s.hardware_code||
                P.otaBoard(v,versions)!==board||v.busy||(v.display_mode&31)===1)
                throw Error(ui("屏幕状态已改变，请重新连接后再升级"));
        }
        function storage(b){
            if(b.length!==16||P.hex(b.subarray(0,6))!=="454644310180"||P.view(b).getUint16(6,true)!==0xa112)
                throw Error("EFD1");
            return true;
        }
        async function probe(cmd,decode){
            const row={command:P.hex(cmd).toUpperCase(),valid:false};
            report.checks.push(row);
            report.command=row.command;
            let reply;
            try{
                reply=await exchange(cmd,b=>{
                    row.length=b.length;
                    row.header=P.hex(b.subarray(0,4));
                    if(row.header==="454c4b31"&&b.length===32){guard(P.status(b));row.sameDevice=true;}
                    return decode(b);
                },8000,20);
                row.valid=true;
            }catch(e){if(e.connection||row.length===undefined)throw e;}
            report.command="93";
            const v=await exchange(Uint8Array.of(0x93),P.status,8000,20);
            guard(v);
            report.command=row.command;
            report.device_error=row.error=v.error;
            return {v,reply};
        }
        return serialGatt(async()=>{
            try{
                guard(s);
                if(s.error&&s.error!==1&&s.error!==2)throw Error(ui("设备报错：{0}",s.error));
                const bc=()=>probe(Uint8Array.of(0xbc),storage);
                let check=await bc();
                if(!check.reply&&(check.v.error===1||!check.v.error)){
                    // Independently check the read-only gallery header. Never
                    // call albumState here: it may send 99 to change settings.
                    const album=await probe(Uint8Array.of(0xbd,0),P.album);
                    if(album.reply?.writing||album.v.error===2)throw Error(ui("图库正在写入，请稍后再试"));
                    if(album.v.error&&album.v.error!==6)throw Error(ui("图库读取失败（BD00），设备错误码 {0}",album.v.error));
                    // The old firmware latches 6 on a denied BD00. A second BC
                    // retests the required path and avoids stranding that code.
                    check=await bc();
                    if(!check.reply&&check.v.error===1&&!album.reply&&album.v.error===6){
                        if(rowMatch(report))return {...s,...check.v,protectedStorage:true};
                        report.reason="storage_unavailable";
                        throw Error(ui("旧固件无法读取资源区（BC 错误 1，BD00 错误 6）。未发送固件，请勿格式化。"));
                    }
                }
                if(!check.reply)throw Error(ui("资源区检查未通过（BC），设备错误码 {0}，未发送固件。",check.v.error));
                if(check.v.error)throw Error(ui("存储复查未通过，设备报错：{0}",check.v.error));
                return {...s,...check.v};
            }catch(e){e.storageReport=report;throw e;}
        });
    }
    async function checkArchiveTarget(meta,s,versions){
        const code=s.hardware_code||Number(Object.keys(P.branches).find(k=>P.branches[k].board===meta.board));
        const target={...s,hardware_code:code,firmware_id:meta.firmware_id};
        if(!useCourse(target)){
            if(["1.5.65","1.5.66","1.5.67","2.0.0","2.0.1","2.0.2"].includes(meta.version))throw Error("升级包与控制台的资源版本不匹配");
            return idle(s,190);
        }
        await ELinkLessons.archive(target);
        // OM storage must be empty or owned by this application family.
        if(await oldArchiveDenied(s)){
            const v=await status();
            if(v.firmware_id!==s.firmware_id||v.hardware_code!==s.hardware_code||v.error||
               P.otaBoard(v,versions)!==meta.board||v.busy||(v.display_mode&31)===1)
                throw Error("旧版资源和设备状态不一致，尚未发送固件");
            return {...s,...v};
        }
        const probe=knownOmStorage(s,versions);
        // Status (93) retains the previous command's result. Only the read-only
        // storage query may precede idle() on a known, idle OM reporting code 1.
        if(!(probe&&s.error===1&&!s.busy&&(s.display_mode&31)!==1))s=await idle(s,190);
        if(probe){
            if((s.display_mode&31)===1)throw Error("屏幕正在接收画面，请完成传图后再升级");
            return readOmStorage(s,versions,meta.board);
        }
        return s;
    }

    async function upgrade(j,s){
        const versions=typeof firmwareVersions==="undefined"?{}:firmwareVersions;
        const board=P.otaBoard(s,versions);
        if(!board)throw Error(ui("此硬件分支尚无可用 OTA"));
        const om=board===ELinkOTA.om||board===ELinkOTA.quad,meta=await ELinkOTA.validate(j.payload.package,board),wire=om?null:ELinkOTA.image(meta),device=portable.device;
        // This test build keeps the production release ID. Only T2 reports the last clock waveform.
        const clockPartialT2=om&&meta.sha256==="3a1457a33b49a8156b235b1366db572eb23fcd8933b59a5eca5d62f31be95bd4";
        if(s.firmware_id===meta.firmware_id&&(!clockPartialT2||s.last_clock_wave!==undefined))throw Error("设备已是此固件版本，尚未擦写");
        try{
            if(j.payload.source&&s.firmware_id!==j.payload.source)throw Error("当前版本已变化，请重新读取状态");
            const accepted=upgradeTargets[meta.firmware_id],unit=portable.device,session=portable.session;
            const exactBranch=om?s.om_app_ota&&knownOmStorage(s,versions)&&Object.hasOwn(omCompat,meta.firmware_id):
                board===ELinkOTA.da&&meta.firmware_id===da201&&s.hardware_code===3&&!s.om_app_ota;
            if(!accepted||!exactBranch||!session||meta.version!==(om?"2.0.2":"2.0.1")||
               !accepted.source.includes(s.firmware_id)||accepted.hardware!==s.hardware_code||accepted.sha256!==meta.sha256||
               !["1.5.63","1.5.64","1.5.65","1.5.66","1.5.67","2.0.0","2.0.1"].includes(versions[s.firmware_id])||!useCourse({...s,firmware_id:meta.firmware_id}))
                throw Error("只允许安装与本屏型号、主控、原版本及校验值匹配的内置固件");
            s=await checkArchiveTarget(meta,s,versions);
            const samples=[];
            for(let k=0;k<8;k++){
                if(unit!==portable.device||session!==portable.session||portable.address!==j.address||portable.paused||!unit.gatt.connected)
                    throw Error("设备已改变，未升级");
                const mv=P.battery(await read(volts)).battery_mv;
                if(!Number.isInteger(mv)||mv<2800)throw Error("电压不足或读数无效，最低为 2.80 V。读数 "+String(mv)+" mV");
                samples.push(mv);
                await L.updateJob(j,{phase:"升级前电压 "+samples.length+"/8 · "+(mv/1000).toFixed(3)+" V · 平均 "+(samples.reduce((x,y)=>x+y,0)/samples.length/1000).toFixed(3)+" V"});
                if(k!==7)await sleep(1020);
            }
            const fresh=await status();
            if(unit!==portable.device||session!==portable.session||portable.address!==j.address||portable.paused||
                fresh.firmware_id!==s.firmware_id||fresh.hardware_code!==s.hardware_code||fresh.busy||
                (fresh.display_mode&31)===1||fresh.error!==(s.protectedStorage?1:0))throw Error("升级前屏幕状态发生变化，已停止");
        }catch(e){
            if(!e.connection)e.otaBeginReceipt={result:"ota_preflight_failed",bytes_sent:0,firmware_id:s.firmware_id,device_error:s.error};
            throw e;
        }
        await L.updateJob(j,{phase:"检查蓝牙写入容量（尚未擦写固件）"});try{if(!om)await capacityProbe(136,s);}catch(e){throw Error("当前蓝牙连接未通过 136 字节写入检查，尚未擦写固件："+e.message);}
        if(!om&&!s.time_initialized&&!useCourse(s)){await sync(L.device(j.address).settings,s,true);s=await idle(await status(),190);}
        if(!om)await committed(j,"写入非活动固件区，旧启动标记保留");
        let finalized=false,omStarted=false;const receipt={firmware_id:meta.firmware_id,sha256:meta.sha256,bytes:meta.bytes,result:"ota_uploading"};
        try{
            if(om){
                const begin=new Uint8Array(42);
                begin.set([0xcd,0]);P.view(begin).setUint32(2,meta.bytes,true);
                begin.set(Uint8Array.from(meta.firmware_id.match(/../g),x=>parseInt(x,16)),6);
                begin.set(Uint8Array.from(meta.sha256.match(/../g),x=>parseInt(x,16)),10);
                try{await omUpdatePacket(begin,0);}catch(e){
                    if(e.deviceCode===undefined)throw e;
                    const failure=await omBeginFailure(e.deviceCode,e.deviceDetail,meta,s.firmware_id,e.guardSample);
                    // Code 6 occurs before opening a session. Acknowledge the latched error.
                    // A busy reply may refer to an existing transfer and must not cancel it.
                    if(e.deviceCode===6)try{await omUpdatePacket(Uint8Array.of(0xcd,3),0);}catch(_){}
                    throw failure;
                }
                omStarted=true;
                for(let offset=0;offset<meta.bytes;offset+=128){
                    const data=meta.raw.subarray(offset,offset+128),packet=new Uint8Array(6+data.length);
                    packet.set([0xcd,1]);P.view(packet).setUint32(2,offset,true);packet.set(data,6);
                    await omUpdatePacket(packet,offset+data.length);
                    if(!(offset%4096))await L.updateJob(j,{progress:5+Math.floor(85*offset/meta.bytes)});
                }
                await L.updateJob(j,{phase:"设备校验完整镜像并提交升级",progress:92});
                await committed(j,"提交启动标记，等待设备重启核对版本");
                finalized=true;
                try{await omUpdatePacket(Uint8Array.of(0xcd,2),meta.bytes);}
                catch(e){if(!e.connection)throw e;}
            }else{
            await write(P.packet(0xa0,[[1,0],[2,meta.raw.length]]));
            for(let off=0;off<wire.length;off+=256){for(const [command,offset] of [[0xa2,0],[0xa3,128]]){const packet=new Uint8Array(136);packet.fill(255);packet[0]=command;packet.set(wire.subarray(off+offset,off+offset+128),8);await write(packet,true);}await L.updateJob(j,{phase:"上传到非活动固件区",progress:5+Math.floor(55*(off+256)/wire.length)});}
            const expected=wire.slice();expected[2]=255;
            for(let off=0;off<wire.length;off+=128){
                const bytes=expected.subarray(off,off+128);
                await query(P.packet(0xa1,[[2,off]]),b=>{
                    if(b.length!==128)throw Error("像素读回长度不一致");
                    if(off===0){
                        if(b[3]>127)throw Error("OTA 启动区序号不安全，未提交");
                        bytes[3]=b[3];
                    }
                    if(!P.equal(b,bytes))throw Error("OTA 读回不一致，偏移 "+off);
                    return b;
                },8000,off===0||P.equal(expected.subarray(off-128,off),bytes));
                await L.updateJob(j,{phase:"逐块读回全部固件",progress:60+Math.floor(30*(off+128)/wire.length)});
            }
            receipt.result="ota_readback_verified";await L.updateJob(j,{receipt,phase:"提交启动标记，等待设备重启核对版本",progress:92});finalized=true;
            try{await write(Uint8Array.of(0xa4));}catch(e){if(!e.connection)throw e;}}device.gatt.disconnect();
            const end=Date.now()+120000;let check,lastError;
            while(Date.now()<end){await sleep(2000);
                if(portable.paused||portable.device!==device||portable.address!==j.address)throw Error("目标屏幕已变化，OTA 结果待核对");
                await L.updateJob(j,{phase:"固件已提交，等待屏幕重启并重连核对版本",progress:92});
                try{
                    try{await bounded(device.gatt.connect(),"OTA 重启后重连",15000,device,true);await channels(device);}catch(e){e.connection=true;throw e;}
                    if(portable.paused||portable.device!==device||portable.address!==j.address)throw Error("目标屏幕已变化，OTA 结果待核对");
                    caps={};battery={};
                    const boot=await status();if(P.otaBoard(boot,versions)!==board||boot.firmware_id!==meta.firmware_id||(clockPartialT2&&boot.last_clock_wave===undefined))throw Error("重启后版本与升级包不一致，请读取状态核对");caps=await query(Uint8Array.of(0x9d),P.capabilities);check={...boot,...caps};break;
                }catch(e){if(!e.connection&&!e.timeout)throw e;lastError=e;device.gatt.disconnect();}
            }
            if(!check)throw Error("固件已读回校验，120 秒内未确认新版本启动，请读取状态并核对屏幕"+(lastError?"："+lastError.message:""));
            check=await installResources(check,j);
            await L.updateJob(j,{phase:"新固件已启动，正在应用默认设置并校时",progress:99});
            await readName(check,true);check=await configure(P.settings(),check);await sync(P.settings(),check,true);check=await idle(await status(),190);portable.session=device.id;
            if(check.offline_album){
                check.album=await albumState();
                if(!check.album||check.album.count||check.album.writing||check.album.enabled)throw Error("新版本已启动，图库尚未确认清空");
            }
            if(check.offline_reminders){
                check.reminder_slots=await slots(false);
                if(check.reminder_slots.some(t=>t.writing||t.state!==255))throw Error("新版本已启动，提醒尚未确认清空");
            }
            const finalState=await status();
            if(finalState.firmware_id!==meta.firmware_id||finalState.error||finalState.busy)throw Error("请重连核对新版本状态");
            await L.updateState(j.address,{...check,...finalState});
            if(targets.size===1&&targets.has(j.address)){
                albumSelection.splice(0);albumDraftSlot=0;restoredAlbumKey="";
                $("album-save").checked=$("album-auto").checked=false;
                $("album-interval").value="1440";$("album-hours").value="24";saveAlbumSettings();
            }
            return {...receipt,user_data_reset:true,result:"ota_boot_verified",storage:check.storage_message,physical_display_confirmed:false};
        }catch(e){
            if(om&&!omStarted){
                if(e.otaBeginReceipt)throw e;
                throw Error("未收到有效的 OTA 开始回执，已发送 0 字节固件："+e.message);
            }
            if(!finalized){try{await write(om?Uint8Array.of(0xcd,3):Uint8Array.of(0xa5));}catch(_){}if(!om)throw Object.assign(Error("升级已停止，未提交启动标记，继续使用原固件。"+e.message),{otaUncommitted:{...receipt,result:"ota_not_committed"}});
                throw Error("OTA 未提交启动标记，新固件区保持无效："+e.message);}
            throw Error("OTA 提交后结果待核对（不重复提交）："+e.message);
        }
    }
    async function overview(j,s){
        if((s.om_app_ota||s.firmware_id==="7a6b3438")&&!s.busy&&s.error===6){
            const album=await albumState();
            if(!album)s={...s,...await status(),offline_album:false};
        }
        if(P.isApiMode(s.display_mode)&&j.action!=="overview")return {...s,result:"api_page_preserved"};
        const reason=P.reminderPageError(s);if(reason)throw Error(ui(reason));
        s=await stopAlbum(j,s);
        if(!s.reminder_summary)throw Error("任务汇总需要 V1.5.0 固件");s=await idle(s,190);if(!s.time_initialized)s=await initialized(L.device(j.address).settings,s);
        await write(P.packet(0xb3,[[4,reminderOffset(L.device(j.address).settings.clock_timezone),true]]));const generation=s.display_generation;await committed(j,"切换今日任务汇总，等待屏幕完成");await write(P.textReminder(s)&&j.action==="overview"?Uint8Array.of(0xb9,1):Uint8Array.of(0xb9));
        const after=await completed(j,generation,5),frame=strictPixels?await capture(j,after):null;
        L.stopPlans(j.address);
        return {...after,result:frame?"reminder_summary_ram_verified":"reminder_summary_display_confirmed",display_pixels_read:!!frame,generation_after:after.display_generation,...(frame?{summary_sha256:await P.sha256(frame)}:{}),optical_result_verified:false};
    }
    async function cancelTokens(j,tokens,values){
        for(const token of new Set(tokens.filter(Boolean)))for(const s of values){if(s.token!==token||s.state===248)continue;await committed(j,"取消日程并读回确认");await write(P.packet(0xb5,[[1,s.slot],[4,token]]));const check=await query(Uint8Array.of(0xb4,s.slot),P.slot);if(check.token!==token||check.state!==248)throw Error("设备未确认日程取消");}
    }
    async function installText(j,s,values){
        const p=j.payload, raw=P.decode64(p.text_record||"");
        if(raw.length<36||raw.length>3960||raw[0]!==169||await P.sha256(raw)!==p.sha256)
            throw Error(ui("请重新保存提醒，以匹配屏幕当前的固件"));
        const checksum=P.crc32(raw),previous=values.find(v=>v.token===p.token&&[254,252].includes(v.state));
        if(previous&&(previous.due!==p.due||previous.crc32!==checksum))throw Error("提醒标识与设备内容冲突");
        const entry=previous||values.find(v=>v.state!==254);
        if(!entry)throw Error("设备提醒存储已满，请先取消旧提醒");
        const slot=entry.slot, readSlot=()=>query(Uint8Array.of(0xb4,slot),P.slot);
        if(!previous){
            await L.updateJob(j,{phase:ui("写入提醒文字和时间")});
            await write(Uint8Array.of(0xb6));
            await write(P.packet(0xb0,[[1,slot],[4,p.token],[4,p.due],[4,checksum],[2,raw.length]]));
            const cursor=async()=>{
                const c=await readSlot();
                if(!c.writing||c.active_slot!==slot||c.crc32!==checksum)
                    throw Error("提醒写入位置不一致");
                return c.received;
            };
            if(await cursor()!==0)throw Error("提醒写入位置不一致");
            for(let off=0;off<raw.length;off+=17){
                const end=Math.min(off+17,raw.length);
                await writeChunk(P.packet(0xb1,[[2,off]],raw.subarray(off,end)),false,async()=>{await status();return cursor();});
                if((off/17+1)%32===0||end===raw.length){
                    if(await cursor()!==end)throw Error("提醒写入位置不一致");
                    await L.updateJob(j,{progress:5+Math.floor(65*end/raw.length)});
                }
            }
        }
        if(strictPixels){
            for(let off=0;off<raw.length;off+=128){
                const part=raw.subarray(off,off+128);
                await query(P.packet(0xb7,[[1,slot],[2,off],[1,part.length]]),matchBlock(part,ui("提醒文字读回不一致")));
            }
        }
        if(!previous){
            await committed(j,"启用已验证的离线提醒，等待设备确认");
            await write(P.packet(0xb2,[[4,p.token]]));
        }
        const check=await readSlot();
        if(check.token!==p.token||![254,252].includes(check.state)||check.due!==p.due||check.crc32!==checksum||!check.clock_ready)
            throw Error("设备尚未确认离线提醒已启用");
        const runtime=await query(Uint8Array.of(0xbb,slot),P.runtime);
        if(!runtime.metadata_ready||["repeat_mask","duration_minutes","check_minutes","utc_offset"].some(k=>runtime[k]!==P.options(p.options)[k]))
            throw Error("提醒策略读回不一致");
        for(const old of values.filter(v=>p.previous_token&&v.token===p.previous_token&&v.slot!==slot))
            await cancelTokens(j,[p.previous_token],[await query(Uint8Array.of(0xb4,old.slot),P.slot)]);
        const current=await status(),summary=P.isApiMode(current.display_mode)?current:await overview(j,current);
        return {...summary,...runtime,result:"reminder_flash_verified",encoding:"text",slot,token:p.token,due:p.due,
            crc32:checksum,sha256:p.sha256,bytes:raw.length+20,offline:true,slot_state:check.state,optical_result_verified:false};
    }

    async function install(j,s){
        const reason=P.reminderPageError(s);if(reason&&j.payload.operation!=="cancel")throw Error(ui(reason));
        if(!s.reminder_summary)throw Error("离线重复提醒需要 V1.5.0 或更新固件");s=await idle(s,190);const values=await slots(false),p=j.payload;
        const apiActive=P.isApiMode(s.display_mode);
        if(p.operation==="cancel"){await cancelTokens(j,[p.token,p.previous_token],values);const after=await status();return {...((apiActive||reason)?after:await overview(j,after)),result:"reminder_cancel_verified",token:p.token};}
        if(apiActive)throw Error("本屏正在显示 API 推送，请先切换显示页面再写入提醒");
        if(p.options?.led_minutes!==undefined&&!L.reminderDisplay(s))throw Error(ui("此屏幕的固件不支持红底白字提醒。"));
        if(!s.time_initialized)s=await initialized(L.device(j.address).settings,s);await write(P.packet(0xb3,[[4,reminderOffset(L.device(j.address).settings.clock_timezone),true]]));
        if(P.textReminder(s))return await installText(j,s,values);
        if(p.text_record)throw Error(ui("请重新保存提醒，以匹配屏幕当前的固件"));
        let frame=P.decode64(p.frame);if(frame.length!==8000||await P.sha256(frame)!==p.sha256)throw Error("提醒像素校验失败");
        if(P.options(p.options).led_blink&&!s.reminder_led)throw Error("LED提醒需要 V1.5.27 或更新固件，请先升级；尚未写入日程");
        const existing=values.find(v=>v.token===p.token&&[254,252].includes(v.state));
        let metadata=await rendererForFirmware(s).metadata(p.title,p.options,s.reminder_large_text);
        // A retry after OTA may find the same token committed in its original encoding.
        if(p.options?.led_minutes!==undefined&&L.nativeReminderList(s)&&(!existing||existing.crc32!==P.crc32(frame)))
            ({frame,metadata}=await rendererForFirmware(s).nativeListRecord(p.title,frame,metadata));
        const checksum=P.crc32(frame);let slot;
        if(existing){if(existing.due!==p.due||existing.crc32!==checksum)throw Error("提醒标识与设备内容冲突");slot=existing.slot;}
        else{
            const free=values.find(v=>v.state!==254);if(!free)throw Error("设备提醒存储已满，请先取消旧提醒");slot=free.slot;
            await L.updateJob(j,{phase:"提前写入提醒画面到设备 Flash"});await write(Uint8Array.of(0xb6));await write(P.packet(0xb0,[[1,slot],[4,p.token],[4,p.due],[4,checksum]]));
            const cursor=async()=>{
                const check=await query(Uint8Array.of(0xb4,slot),P.slot);
                if(!check.writing||check.active_slot!==slot||check.crc32!==checksum)throw Error("提醒写入位置不一致");
                return check.received;
            };
            for(let off=0;off<8000;off+=17){
                const end=Math.min(off+17,8000);
                await writeChunk(P.packet(0xb1,[[2,off]],frame.subarray(off,end)),false,async()=>{await status();return cursor();});
                if((off/17+1)%32===0||end===8000){
                    if(await cursor()!==end)throw Error("提醒写入位置不一致");
                    await L.updateJob(j,{progress:5+Math.floor(65*end/8000)});
                }
            }
        }
        if(strictPixels){
            await L.updateJob(j,{phase:"核对设备上的提醒像素"});
            for(let off=0;off<8000;off+=128)await query(P.packet(0xb7,[[1,slot],[2,off]]),matchBlock(frame.subarray(off,off+128),"提醒像素读回失败"));
        }
        if(!existing){
            for(let off=0;off<156;off+=18)await write(P.packet(0xb8,[[1,off]],metadata.subarray(off,off+18)));
            await committed(j,"启用已验证的离线提醒，等待设备确认");await write(P.packet(0xb2,[[4,p.token]]));
        }
        for(const off of metadata.length===157?[0,128,156]:[0,128]){
            const end=off===156?157:Math.min(off+128,156);
            await query(P.packet(0xba,[[1,slot],[2,off]]),matchBlock(metadata.subarray(off,end),"提醒策略读回不一致"));
        }
        const check=await query(Uint8Array.of(0xb4,slot),P.slot);if(check.token!==p.token||![254,252].includes(check.state)||check.due!==p.due||check.crc32!==checksum||!check.clock_ready)throw Error("设备尚未确认离线提醒已启用");
        for(const old of values.filter(v=>p.previous_token&&v.token===p.previous_token&&v.slot!==slot)){
            await cancelTokens(j,[p.previous_token],[await query(Uint8Array.of(0xb4,old.slot),P.slot)]);
        }
        const summary=await overview(j,await status()),runtime=await query(Uint8Array.of(0xbb,slot),P.runtime);
        return {...summary,...runtime,result:"reminder_flash_verified",slot,token:p.token,due:p.due,crc32:checksum,sha256:await P.sha256(frame),bytes:8000,offline:true,slot_state:check.state,optical_result_verified:false};
    }
    function calendarEnglish(payload,s){
        if(payload.calendar_language!=="en")return false;
        if(!s.calendar_en)throw Error("英文月历和图片日历需要固件 1.5.36，请升级并读取状态");
        return true;
    }
    async function publish(j,s,photo=j.action==="photo_calendar"){
        if(j.payload.scheduled&&P.isApiMode(s.display_mode)){L.stopPlans(j.address);return {...s,result:"api_page_preserved"};}
        const english=photo&&calendarEnglish(j.payload,s);
        s=await stopAlbum(j,s);const started=Date.now();
        if(photo&&!s.photo_calendar_wide)throw Error("新版图片日历需要 1.5.9 或更新固件");
        let p=j.payload;if(p.kind==="notice"){p={...p,...await rendererForFirmware(s).noticeBattery(p.png,s.battery_percent),battery};await L.updateJob(j,{payload:p});}
        const frame=P.decode64(p.frame);if(frame.length!==8000||await P.sha256(frame)!==p.sha256)throw Error("排队画面像素校验失败");
        if(p.scheduled){const old=L.summary().jobs.find(old=>old.address===j.address&&old.action==="publish"&&old.status==="succeeded");if(old?.sha256===p.sha256&&s.display_mode===2&&!s.busy&&old.receipt.transfer_id===s.transfer_id&&old.receipt.generation_after===s.display_generation&&old.receipt.firmware_id===s.firmware_id)return {...old.receipt,result:"content_unchanged"};}
        const previous=L.device(j.address).settings;
        if(photo){
            const settings=P.settings({...previous,clock_timezone:p.clock_timezone??previous.clock_timezone});
            s=await configure(settings,s);await sync(settings,s,true);s=await idle(await status());
            await L.saveSettings(j.address,settings);
        }else s=await initialized(previous,s);
        const transfer=1+crypto.getRandomValues(new Uint16Array(1))[0]%65535,generation=s.display_generation,prepared=Date.now();
        const uploaded=await uploadFrame(j,frame,transfer,n=>({phase:"传输已核对 "+n+"/8000 字节",progress:5+Math.floor(85*n/8000)}));
        const transferred=Date.now(),amount=uploaded.pixel_payload_bytes,receipt={transfer_id:transfer,sha256:p.sha256,generation_before:generation,bytes:8000,firmware_id:s.firmware_id,battery,pixel_payload_bytes:amount,pixel_packets:uploaded.pixel_packets,transfer_seconds:(transferred-prepared)/1000};await L.updateJob(j,{receipt,progress:92});await committed(j,"图片已接收，等待清屏和刷新回执");await write(photo?Uint8Array.of(0x9c,english?14:3):P.packet(0x97,[[2,transfer]]),false,190000);const after=await completed(j,generation,photo?(english?18:6):2,transfer),refreshed=Date.now();
        if(strictPixels){
            await capture(j,after,{expected:frame,photo,error:"刷新后的像素与发送图片不一致，请读取状态核对"});
        }
        L.stopPlans(j.address);return {...receipt,result:"busy_completed",generation_after:after.display_generation,refresh_seconds:(refreshed-transferred)/1000,display_mode:after.display_mode,display_pixels_read:strictPixels,readback_seconds:strictPixels?(Date.now()-refreshed)/1000:null,total_seconds:(Date.now()-started)/1000,optical_result_verified:false};
    }
    // Name is live RAM state. Never include it in the firmware capability cache.
    let liveName=null;
    const validTail=s=>typeof s==="string" && /^[A-Za-z0-9]{1,10}$/.test(s);
    const modelPrefix=s=>s.hardware_code===5?"ELINK-BWRY-":"ELINK-BWR-";
    const canName=s=>typeof firmwareVersions!=="undefined"&&[1,3,5].includes(s.hardware_code)&&s.firmware_id!=="ad009a3f"&&["1.5.62","1.5.63","1.5.64","1.5.65","1.5.66","1.5.67","2.0.0","2.0.1","2.0.2"].includes(firmwareVersions[s.firmware_id]);
    function decodeTail(bytes){
        const tail=String.fromCharCode(...bytes);
        if(!validTail(tail))throw Error(ui("设备返回的名称无效"));
        return tail;
    }
    async function readName(s,fresh){
        if(!canName(s))return;
        if(!liveName||fresh||liveName.firmware!==s.firmware_id){
            const addr=portable.address, session=portable.session;
            const mac=await query(Uint8Array.of(0xc2),bytes=>{
                if(bytes.length!==6)throw Error(ui("设备地址读取失败"));
                return Array.from(bytes,x=>x.toString(16).padStart(2,"0")).reverse().join(":").toUpperCase();
            });
            if(!addr.startsWith("web-")&&addr.toUpperCase()!==mac)throw Error(ui("所选屏幕与 MAC 不一致"));
            const tail=await query(Uint8Array.of(0xc1),decodeTail);
            if(portable.address!==addr||portable.session!==session)throw Error(ui("此屏幕未连接"));
            liveName={firmware:s.firmware_id,prefix:modelPrefix(s),tail,original:mac.replaceAll(":","").slice(-6)};
        }
        caps.ble_name=liveName.prefix+liveName.tail;
    }
    function locate(address){return nameOperation(address,null,true);}
    function setSuffix(address,tail){return nameOperation(address,tail,false);}
    async function nameOperation(address,tail,identify){
        if(tail!==null&&!validTail(tail))throw Error(ui("请输入 1～10 位英文字母或数字"));
        return L.withOwner(async()=>{
            const session=portable.session;
            function guard(){
                if(portable.address!==address||!session||portable.session!==session||!portable.device?.gatt.connected)
                    throw Error(ui("此屏幕未连接"));
                if(targets.size!==1||!targets.has(address)||operationBusy()||batching||portable.connecting)
                    throw Error(ui("请只连接并选中一台空闲屏幕"));
            }
            guard();
            if(working)throw Error(ui("屏幕操作尚未完成，请查看顶部执行进度"));
            working=true;
            try{
                const s=await readDevice(true);
                guard();
if(identify){
                    const manual=typeof identify==="object";
                    if(!P.canLocate(s))throw Error(ui("此设备无法闪灯识别"));
                    const cmd=manual?Uint8Array.of(0xc3,identify.channel,identify.seconds,identify.duty):Uint8Array.of(0xc3);
                    if(manual){
                        const count=P.lampChannels(s);
                        if(!count)throw Error(ui("灯光控制需要 V1.5.66 固件。"));
                        if(identify.channel===0){
                            if(identify.seconds!==0||identify.duty!==0)throw Error(ui("灯光参数无效"));
                        }else if(!Number.isInteger(identify.channel)||identify.channel<1||identify.channel>count||
                            ![3,10,30].includes(identify.seconds)||![1,5,10].includes(identify.duty))throw Error(ui("灯光参数无效"));
                    }
                    if(s.busy&&(!manual||identify.channel))throw Error(ui("屏幕正在执行其他操作，请稍后重试。"));
                    const ok=await query(cmd,b=>{
                        if(b.length!==cmd.length+1||b[0]!==0xc3||b[1]>1||
                           manual&&cmd.slice(1).some((v,i)=>b[i+2]!==v))throw Error(ui("未收到闪灯确认"));
                        return b[1]===1;
                    });
                    guard();
                    if(!ok)throw Error(ui("屏幕正在执行其他操作，请稍后重试。"));
                    return;
                }
                if(!canName(s)||!liveName)throw Error(ui("请升级至 1.5.64 并重新读取状态"));
                if(s.busy)throw Error(ui("屏幕操作尚未完成，请查看顶部执行进度"));
                const value=tail===null?liveName.original:tail;
                const check=bytes=>{
                    if(decodeTail(bytes)!==value)throw Error(ui("名称回读不一致，请重新读取状态"));
                };
                if(value!==liveName.tail){
                    await query(Uint8Array.of(0xc1,...new TextEncoder().encode(value)),check);
                    await query(Uint8Array.of(0x93),P.status);
                    await query(Uint8Array.of(0xc1),check);
                }
                if(portable.address!==address||session!==portable.session)throw Error(ui("此屏幕未连接"));
                liveName.tail=value;
                caps.ble_name=liveName.prefix+value;
                await L.updateState(address,{...L.device(address).state,...s,ble_name:caps.ble_name});
                return caps.ble_name;
            }catch(e){liveName=null;throw e;}
            finally{working=false;lastActivity=Date.now();}
        });
    }

    async function readDevice(freshBattery=false){
        caps={};battery={};
        let s;try{s=await query(Uint8Array.of(0x93),P.status);}catch(e){if(e.connection)throw e;s={protocol:0,display_mode:"legacy",note:"原版仅支持校时"};}
        if(s.protocol===1){
            const key=cacheKey(s);
            if(freshBattery&&(s.om_app_ota||s.firmware_id==="7a6b3438"))
                capCache.delete(key);
            if(capCache.has(key))caps={...capCache.get(key)};
            else try{
                caps=await query(Uint8Array.of(0x9d),P.capabilities);
                if(Object.keys(caps).length)capCache.set(key,{...caps});
            }catch(e){if(e.connection||s.calendar_en)throw e;await query(Uint8Array.of(0x93),P.status);}
        }
        const key=cacheKey(s);
        if(!freshBattery&&batterySample?.key===key&&Date.now()-batterySample.time<30000)battery=batterySample.value;
        else try{
            battery={...P.battery(await read(volts)),battery_read_at:Date.now()/1000};
            batterySample={key,time:Date.now(),value:battery};
        }catch(e){battery={battery_mv:null,battery_percent:null,battery_error:e.message,battery_read_at:Date.now()/1000};if(!portable.device?.gatt.connected)throw e;}
        // 1.5.62 DA only: mutable gallery data may overwrite the extended command handler.
        if(s.firmware_id==="ad009a3f"){
            liveName=null;
            caps={...caps,offline_album:false,offline_reminders:false};
            return {...s,...caps,...battery,offline_album:false,offline_reminders:false};
        }
        await readName(s,freshBattery);
        if(caps.offline_album&&s.four_color&&!yellowLineage(s)){caps.offline_album=false;capCache.set(key,{...caps});}
        return {...s,...caps,...battery};
    }
    async function readConnection(address){
        let s=await readDevice(true);
        if(await oldArchiveDenied(s)){
            await L.updateState(address,{...s,offline_album:false,offline_reminders:false,archive_denied:true});
            return;
        }
        s=await installResources(s);
        if(s.offline_album&&!s.busy&&!s.error){
            const album=await albumState();
            s={...s,offline_album:!!album,album:album&&!album.writing?await L.restoreAlbum(album,[]):album};
        }
        await L.updateState(address,s);
    }
    async function execute(j){
        if(working||portable.connecting)throw Error("蓝牙事务尚未结束");working=true;
        strictPixels=localStorage.getItem("elink-strict-pixels")==="1";
        try{
            if(portable.address!==j.address||!portable.device?.gatt.connected){const e=Error("目标屏幕未连接");e.connection=true;throw e;}
            let s=await readDevice(j.action==="probe");
            if(j.action!=="ota")s=await installResources(s);
            if(s.firmware_id==="ad009a3f"&&j.action!=="ota"){
                if(j.action!=="probe")throw Error(ui("请先升级到 1.5.64，再操作这台屏幕。"));
                await L.updateState(j.address,s);
                return {...s,generation_after:s.display_generation,result:"state_read_verified",optical_result_verified:false};
            }
            await L.updateState(j.address,s);const c=L.device(j.address).settings;
            if(j.action==="probe"||j.action==="storage_ack"){
                const versions=typeof firmwareVersions==="undefined"?{}:firmwareVersions;
                if(s.error===1&&!s.busy&&(s.display_mode&31)!==1&&knownOmStorage(s,versions)){
                    s=await readOmStorage(s,versions,P.otaBoard(s,versions));
                    await L.updateState(j.address,s);
                }
                if(j.action==="storage_ack")return {...s,result:"state_read_verified"};
                s=await idle(s,190);if(s.offline_album){s.album=await albumState();s.offline_album=!!s.album;if(s.album&&!s.album.writing)s.album=await L.restoreAlbum(s.album,[]);}
                if(s.offline_reminders){const values=await slots();s.reminder_slots=values;await L.reconcile(j.address,values);}
                if(s.protocol===1){
                    await L.updateJob(j,{phase:"读取屏幕画面…",progress:65});
                    for(let attempt=0;attempt<2;attempt++){
                        s={...s,...await idle(await status(),190)};
                        try{await capture(j,s);break;}catch(e){
                            if(e.pageChanged&&attempt===0)continue;
                            await L.updateState(j.address,{...s,preview_error:"画面未读到，请重试"});throw e;
                        }
                    }
                }
                await L.updateState(j.address,s);return {...s,generation_after:s.display_generation,result:j.payload.display_png?"pixel_readback_verified":"state_read_verified",optical_result_verified:false};
            }
            if(j.action==="sync"){
                if(s.protocol===1)s=await configure(c,s);else if(c.clock_timezone!=="local")throw Error("此固件不支持欧洲时间");const quiet=![0,3,17].includes(s.display_mode);await committed(j,"校时已提交，等待屏幕完成回执");const packet=await sync(c,s,quiet);if(s.protocol===1){await L.updateJob(j,{progress:95});s=await idle(await status(),190);if(s.display_mode===5&&!P.reminderPageError(s))s=await overview(j,s);await L.updateState(j.address,s);if(s.offline_reminders)await L.reconcile(j.address,await slots());}return {result:"gatt_write_confirmed",packet_hex:P.hex(packet),physical_display_confirmed:false};
            }
            if(s.protocol!==1)throw Error("此操作需要 ELK1 优化固件，原版仅能校时");
            if(["resume","settings"].includes(j.action)&&j.payload.clock_language&&P.englishClock(j.payload.clock_timezone??c.clock_timezone,j.payload.clock_language)&&!s.english_clock)throw Error("英文节日时钟需要固件 1.5.38，请升级并读取状态");
            if(j.action==="settings"){
                const settings=P.settings(j.payload);let actual=await configure(settings,s);if(!s.time_initialized||s.clock_language!==actual.clock_language||(c.clock_timezone!==settings.clock_timezone||s.clock_timezone!==(P.europeanClock(settings.clock_timezone)?"Europe/Amsterdam":"local"))){await committed(j,"设置已提交，等待校时和屏幕完成回执");await sync(settings,actual,![0,3,17].includes(s.display_mode));actual=await status();if(s.display_mode===5&&!P.reminderPageError(actual))actual=await overview(j,actual);}await L.updateJob(j,{progress:95});actual=await idle(actual,190);await L.saveSettings(j.address,{...settings,advertise_minutes:1,window_seconds:0});await L.updateState(j.address,actual);return actual;
            }
            if(j.action==="overview")return await overview(j,s);if(j.action==="reminder")return await install(j,s);if(["publish","photo_calendar"].includes(j.action))return await publish(j,s);
            if(j.action==="album")return await installAlbum(j,s);if(j.action==="album_stop")return await stopAlbum(j,s);if(j.action==="album_rotation")return await rotateAlbum(j,s);
            if(j.action==="album_read"||j.action==="album_show")return await albumSlot(j,s);
            if(j.action==="ota")return await upgrade(j,s);
            const large=Object.hasOwn(P.largeDates,j.action)?P.largeDates[j.action]:null;
            const weekly=j.action==="week_zh"||j.action==="week_en";
            if(weekly&&(typeof firmwareVersions==="undefined"||!["1.5.57","1.5.58","1.5.59","1.5.60","1.5.61","1.5.62","1.5.63","1.5.64","1.5.65","1.5.66","1.5.67","2.0.0","2.0.1","2.0.2"].includes(firmwareVersions[s.firmware_id])))throw Error(ui("周历需要先升级至 1.5.57 或更新版并重新读取状态"));
            const pick=weekly?P.weekView(s,j.payload.week_layout,firmwareVersions):null;
            if(pick?.desk&&!pick.supported)throw Error(ui("台历式周历需先升级至 1.5.61 并重新读取状态"));
            if(j.action==="daily"&&j.payload.lesson_theme!==undefined&&(!ELinkLessons.canChoose(s)||!ELinkLessons.valid(j.payload.lesson_theme)))throw Error("此屏幕无法设置起始类目，请先升级至 2.0.1 或更新版本");
            if(j.action==="daily"&&!useCourse(s))throw Error(ui("请先升级至 1.5.65 并重新读取状态"));
            if(weekly||large||["default","resume","calendar","api","daily"].includes(j.action)){
                const apiPage=j.action==="api",english=j.action==="calendar"&&calendarEnglish(j.payload,s);
                if(apiPage&&!s.api_page)throw Error("API 显示需要 1.5.32 或更新固件");
                if(large?.compactEnglish&&!s.compact_english_calendar)throw Error("此固件不支持新版英文大字日历");
                if(large?.red&&!s.large_date_red)throw Error("红色日期数字需要 1.5.31 或更新固件");
                if(large?.theme==="large_en"&&!s.large_date_en)throw Error("英文大字日历需要 1.5.29 或更新固件");
                const cap=weekly?"embedded_calendar":large?"large_date":{default:"default_page",resume:"bold_clock",calendar:"embedded_calendar",daily:"embedded_calendar",api:"api_page"}[j.action];
                if(!s[cap])throw Error(large?"大字日历需要 1.5.28 或更新固件":"此固件不支持所选页面，请先升级");
                s=await stopAlbum(j,s);s=await idle(s);
                if(j.action!=="default"&&!apiPage){const {calendar_language,week_layout,lesson_theme,...settings}=j.payload;const config=P.settings({...c,...settings});s=await configure(config,s,weekly?config.clock_language:null);await sync(config,s,true);s=await idle(await status());await L.saveSettings(j.address,{...config,advertise_minutes:1,window_seconds:0});}
                if(j.action==="daily"&&j.payload.lesson_theme!==undefined){
                    await committed(j,"保存起始类目并核对屏幕进度");
                    const set=await courseStart(j.payload.lesson_theme),read=await courseStart();
                    if(set.theme!==read.theme||set.anchor!==read.anchor)throw Error("起始类目读回不一致，请重连后检查");
                    caps.lesson_start=read;
                    s={...s,...caps};
                    await L.updateState(j.address,s);
                }
                const [view,mode]=weekly?[pick.view,pick.mode]:large?[large.view,large.mode]:{default:[2,4],resume:[0,0],calendar:english?[13,17]:[1,3],daily:[23,28],api:[12,34]}[j.action];
                if(!apiPage||s.display_mode!==mode){
                    await committed(j,"切换页面，等待屏幕刷新完成");
                    let generation;
                    for(let attempt=0;attempt<3;attempt++){
                        s=await idle(s,190);generation=s.display_generation;await write(Uint8Array.of(0x9c,view));const check=await status();
                        if(check.error!==2){s=check;break;}
                        if(attempt===2||check.display_mode!==s.display_mode)throw Error("切页被设备忙状态拒绝，请等待后重试");
                        s=check;await L.updateJob(j,{phase:"等待时钟刷新结束后切换页面"});
                    }
                    s=await completed(j,generation,mode);
                }
                L.stopPlans(j.address);
                if(apiPage)await stop(false,ui("已释放蓝牙连接，等待 API 推送"));
                return {...s,result:apiPage?"api_ready":"busy_completed",optical_result_verified:false};
            }
            throw Error("未知设备动作");
        }finally{lastActivity=Date.now();working=false;}
    }
    async function address(device,manual=""){
        if(manual&&!/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(manual))throw Error(ui("手动 MAC 格式不正确，可留空"));
        if(manual&&localStorage.getItem("elink-device-"+manual)!==device.id&&/^ELINK-BWRY?-/.test(device.name)&&device.name.split("-").pop()!==manual.replaceAll(":","").slice(-6))throw Error(ui("所选屏幕与 MAC 不一致"));
        return manual||"web-"+(await P.sha256(new TextEncoder().encode(device.id))).slice(0,32);
    }
    async function discover(){
        if(portable.connecting)throw Error(ui("正在搜索或连接屏幕，请稍候"));if(working||(L.isOwner()&&L.summary().operation?.busy))throw Error(ui("屏幕操作尚未完成，请先等待或取消队列"));
        if(!navigator.bluetooth?.requestDevice)throw Error(ui("此浏览器不支持网页蓝牙；安卓请使用 Chrome"));if(!window.isSecureContext)throw Error(ui("网页蓝牙需要 HTTPS"));
        const manual=$("portable-address").value.trim().toUpperCase();if(manual&&!/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(manual))throw Error(ui("手动 MAC 格式不正确，可留空"));
        const dev=await chooseDevice();
        return L.withOwner(async()=>{
            if(L.summary().operation?.busy)throw Error(ui("屏幕操作尚未完成，请先等待或取消队列"));
            const saved=L.summary().devices.find(d=>localStorage.getItem("elink-device-"+d.address)===dev.id),actual=manual?await address(dev,manual):saved?.address||await address(dev);
            await L.api("/api/register",{address:actual,name:dev.name});knownDevices.set(actual,dev);localStorage.setItem("elink-device-"+actual,dev.id);$("portable-address").value="";
            return actual;
        });
    }
    function chooseDevice(name){
        const filters=/^ELINK-BWRY?-/.test(name)?[{namePrefix:"ELINK-BWR"}]:/^(ELINK-|DLG-)/.test(name)?[{name}]:[{namePrefix:"ELINK-"},{namePrefix:"DLG-"}];
        return navigator.bluetooth.requestDevice({filters,optionalServices:[P.service]});
    }
    async function openChannels(device,address,restore){
        // Manual reconnects ride out Windows BLE stale-link windows, which outlast the old three-second ladder.
        const waits=[1000,2000,4000];
        for(let attempt=0;;attempt++){
            try{
                if(!device.gatt.connected)await bounded(device.gatt.connect(),ui("连接屏幕"),20000,device,true);
                await channels(device);
                if(!device.gatt.connected)throw Object.assign(Error(ui("屏幕蓝牙已断开")),{connection:true});
                return;
            }catch(e){
                const linkFailure=e.connection||e.name==="NetworkError"||/connection (?:error|attempt failed)|gatt server is disconnected/i.test(e.message);
                if(!linkFailure)throw e;
                if(device.gatt.connected)device.gatt.disconnect();
                if(restore||e.timeout||attempt===waits.length){
                    rescanAddresses.add(address);
                    throw e;
                }
                $("portable-status").textContent=ui("正在重试连接 {0}（{1}/{2}）",device.name,attempt+2,waits.length+1);
                await sleep(waits[attempt]);
            }
        }
    }
    async function authorizedDevice(expected,allowChooser){
        if(!expected)return;
        const cached=knownDevices.get(expected);
        if(cached)return cached;
        if(portable.address===expected&&portable.device)return portable.device;
        if(!navigator.bluetooth.getDevices)return;
        let granted;
        try{granted=await navigator.bluetooth.getDevices();}
        catch(e){if(!allowChooser)throw e;return;}
        const saved=localStorage.getItem("elink-device-"+expected);
        const associated=granted.find(device=>device.id===saved);
        if(associated)return associated;
        if(expected.startsWith("web-")){
            for(const device of granted)if(await address(device)===expected)return device;
        }
    }
    async function connect(expected,options={}){
        const attempt={address:expected,pending:true,error:""};
        portable.attempt=attempt;
        if(typeof displayDevice==="function")displayDevice();
        try{return await openScreen(expected,options);}
        catch(e){attempt.error=e.message;throw e;}
        finally{
            attempt.pending=false;
            if(typeof displayDevice==="function")displayDevice();
        }
    }
    async function openScreen(expected,{allowChooser=false,restore=false,initialRead=false}){
        if(working)throw Error(ui("屏幕操作尚未完成，请查看顶部执行进度"));
        let dev;
        if(!navigator.bluetooth?.requestDevice)throw Error(ui("此浏览器不支持网页蓝牙；安卓请使用 Chrome"));if(!window.isSecureContext)throw Error(ui("网页蓝牙需要 HTTPS"));
        const manual=expected&&!expected.startsWith("web-")?expected:allowChooser&&!expected?$("portable-address").value.trim().toUpperCase():"";
        if(manual&&!/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(manual))throw Error(ui("手动 MAC 格式不正确，可留空"));
        $("portable-status").textContent=ui("正在连接屏幕…");let prompted=false;
        const rescan=allowChooser&&rescanAddresses.has(expected);
        if(!rescan)dev=await authorizedDevice(expected,allowChooser);
        if(!dev){
            if(!allowChooser||navigator.userActivation?.isActive===false)throw Error(ui("请在对应屏幕卡片点击连接"));
            dev=await chooseDevice(rescan?L.device(expected).name:undefined);prompted=true;
        }
        return L.withOwner(async()=>{
            if(working)throw Error(ui("屏幕操作尚未完成，请查看当前执行进度"));
            let actual=await address(dev,manual);
            if(expected&&actual!==expected){
                if(localStorage.getItem("elink-device-"+expected)===dev.id)actual=expected;
                else if(prompted&&L.device(expected).name===dev.name&&await confirmAction(ui("将所选的 {0} 关联到当前屏幕记录？跨站点迁移后浏览器蓝牙标识会变化，请核对设备名称。", dev.name)))actual=expected;
                else throw Error(ui("选择的不是当前屏幕，请核对设备名称"));
            }
            // Authorization survives a failed service discovery or a dropped GATT link.
            knownDevices.set(actual,dev);
            localStorage.setItem("elink-device-"+actual,dev.id);
            if(portable.device&&portable.device!==dev){if(working||pending(portable.address))throw Error(ui("当前屏幕任务尚未完成，请先等待或取消队列"));await stop();}
            try{
                await openChannels(dev,actual,restore);
                if(!L.summary().devices.some(d=>d.address===actual&&d.name===dev.name))await L.api("/api/register",{address:actual,name:dev.name});
                await L.recordConnection?.(actual);
                portable.device=dev;portable.address=actual;portable.session=dev.id;portable.paused=false;closing="";sessionStorage.removeItem("elink-paused");localStorage.setItem("elink-last-address",actual);
                dev.ongattserverdisconnected=()=>{if(portable.device!==dev||dev.gatt.connected)return;portable.session="";control=volts=null;$("portable-status").textContent=closing||ui("屏幕失联 · 等待自动重连");if(typeof displayDevice==="function")displayDevice();if(typeof operationLocks==="function")operationLocks();};
                $("portable-status").textContent=ui("已连接 {0} · 本机蓝牙", dev.name);
                if(initialRead){
                    try{await readConnection(actual);
                        if(liveName)$("portable-status").textContent=ui("已连接 {0} · 本机蓝牙",liveName.prefix+liveName.tail);}
                    catch(e){
                        if(dev.gatt.connected)$("portable-status").textContent=ui("已连接 {0} · 状态读取失败：{1}",dev.name,ELinkI18n.diagnostic(e.message));
                        // A link lost after GATT success belongs to auto-reconnect: the device is already
                        // authorized, so the picker dead end and its misleading error must not fire.
                    }
                }
                rescanAddresses.delete(actual);
                lastActivity=Date.now();
                portable.reconnect=true;portable.retryCount=portable.retryAfter=0;
                return actual;
            }catch(e){if(dev.gatt.connected)dev.gatt.disconnect();throw e;}
        });
    }
    async function stop(forget=false,reason=ui("屏幕已断开 · 下次操作自动重连")){closing=reason;portable.session="";portable.reconnect=false;if(forget){portable.paused=true;sessionStorage.setItem("elink-paused","1");}portable.device?.gatt.disconnect();control=volts=null;$("portable-status").textContent=reason;if(typeof operationLocks==="function")operationLocks();}
    // execute() keeps working true through the entire OTA, including voltage
    // checks, reboot, reconnect, resource installation and verification.
    // Its finally block starts a fresh interval on both success and failure.
    async function releaseIdle(){
        if(working||portable.connecting||!portable.device?.gatt.connected||Date.now()-lastActivity<idleTimeoutMs)return;
        const current=L.summary();
        if((typeof operationBusy==="function"&&operationBusy())||current.operation?.busy||current.jobs.some(j=>["queued","waiting","running","awaiting_display"].includes(j.status)))return;
        await stop(false,ui("网页 3 分钟无操作，已断开蓝牙。下次操作时自动重连。"));
    }
    async function displayVoltage(address){
        if(working||portable.address!==address||!portable.device?.gatt.connected||!volts)throw Error(ui("此屏幕未连接"));
        const b=await read(volts);
        if(portable.address!==address)throw Error(ui("此屏幕未连接"));
        try{return P.battery(b).battery_mv;}catch(_){return null;}
    }
    return {setSuffix,locate,lamp:(address,channel,seconds,duty)=>nameOperation(address,null,{channel,seconds,duty}),displayVoltage,execute,connect,discover,stop,releaseIdle,working:()=>working,needsRescan:address=>rescanAddresses.has(address)};
})();
async function ensurePortable(address,{allowChooser=false,restore=false,initialRead=false}={}){
    if(!restore){portable.paused=false;sessionStorage.removeItem("elink-paused");}
    if(address&&portable.address&&address!==portable.address){const deadline=Date.now()+300000;while(ELinkLocal.summary().jobs.some(j=>j.address===portable.address&&["queued","waiting","running","awaiting_display"].includes(j.status))){if(portable.paused||Date.now()>deadline)throw Error(ui("上一台屏幕尚未完成，请查看顶部进度后重试"));await new Promise(r=>setTimeout(r,500));}}
    if(portable.connecting)await portable.connecting;
    if(portable.address===address&&portable.session&&portable.device?.gatt.connected&&(!initialRead||!ELinkLocal.device(address).state?.capabilities_stale))return address;
    portable.connecting=ELinkBLE.connect(address,{allowChooser,restore,initialRead});
    if(typeof operationLocks==="function")operationLocks();
    try{return await portable.connecting;}
    catch(e){
        $("portable-status").textContent=ELinkI18n.diagnostic(e.message)+(portable.device?.gatt.connected?ui(" · 仍连接 {0}",portable.device.name):ui(" · 屏幕未连接"));
        throw e;
    }finally{
        portable.connecting=null;
        if(typeof operationLocks==="function")operationLocks();
    }
}
async function portableRestore(){
    const address=localStorage.getItem("elink-last-address");
    if(!ELinkLocal.isOwner()||portable.paused||!address||!navigator.bluetooth?.getDevices)return;
    try{
        await ensurePortable(address,{restore:true,initialRead:true});
        await refresh();
        if(!targets.size&&portable.address===address&&portable.device?.gatt.connected)selectDevice(address);
    }catch{$("portable-status").textContent=ELinkBLE.needsRescan(address)?ui("请点“重新搜索并连接”，在蓝牙列表中选择 {0}。",ELinkLocal.device(address).name):ui("屏幕未连接 · 点击连接可恢复");}
}
function portableRecover(){
    if(!ELinkLocal.isOwner()||portable.paused||portable.connecting||ELinkBLE.working()||Date.now()<portable.retryAfter)return;
    const queued=state.jobs.find(j=>["queued","waiting"].includes(j.status)&&(portable.address===j.address||localStorage.getItem("elink-device-"+j.address)));
    const connected=!!(portable.device?.gatt.connected&&portable.session);
    const restoreCurrent=!connected&&portable.reconnect&&portable.retryCount<4&&document.visibilityState==="visible";
    const address=queued?.address||(restoreCurrent?portable.address:"");
    if(!address||(connected&&portable.address===address))return;
    if(connected&&pending(portable.address))return;
    return ensurePortable(address,{restore:true}).then(()=>refresh()).catch(e=>{
        portable.retryCount++;
        portable.retryAfter=Date.now()+Math.min(15000,2000*2**Math.min(3,portable.retryCount-1));
        $("portable-status").textContent=ui(queued||portable.retryCount<4?"等待连接屏幕 · {0}":"自动重连失败 · {0} · 请在屏幕卡片点击连接",ELinkI18n.diagnostic(e.message));
    });
}
async function connectScreen(address){
    await ELinkLocal.ready;const current=ELinkLocal.summary(),waiting=current.jobs.some(j=>j.address===address&&["queued","waiting"].includes(j.status));
    if(ELinkBLE.working()||portable.connecting||(current.operation?.busy&&!waiting))throw Error(ui("屏幕操作尚未完成，请先等待或取消队列"));
    const actual=await ensurePortable(address,{allowChooser:true,initialRead:!waiting});await refresh();selectDevice(actual);void ELinkLocal.tick();
}
async function disconnectScreen(address){
    if(ELinkBLE.working()||portable.connecting||ELinkLocal.summary().operation?.busy)throw Error(ui("屏幕操作尚未完成；等待任务请先取消"));
    if(portable.address!==address||!portable.device?.gatt.connected)throw Error(ui("此屏幕未连接"));await ELinkBLE.stop(true);await refresh();
}
$("scan").onclick=()=>perform($("scan"),async()=>{
    portable.connecting=(async()=>{
        const address=await ELinkBLE.discover();
        await refresh();
        selectDevice(address);
        await ELinkBLE.connect(address,{initialRead:true});
    })();
    if(typeof operationLocks==="function")operationLocks();
    try{await portable.connecting;}
    finally{portable.connecting=null;await refresh();}
    void ELinkLocal.tick();
});
$("portable-status").textContent=ui("在列表中连接已登记屏幕，或搜索并连接附近屏幕");
document.addEventListener?.("visibilitychange",()=>{
    if(document.visibilityState==="visible"&&!portable.paused){
        // Check elapsed wall time before attempting recovery after a suspended tab.
        void ELinkBLE.releaseIdle().catch(e=>message(e.message,true));
        portable.retryAfter=portable.retryCount=0;void portableRecover();
    }
});
window.addEventListener("pagehide",()=>ELinkBLE.stop());window.addEventListener("pageshow",e=>{if(e.persisted)location.reload();});
setInterval(async()=>{
    try{await ELinkLocal.ready;await ELinkBLE.releaseIdle();await ELinkLocal.tick();}
    catch(e){message(e.message,true);}
},1000);
