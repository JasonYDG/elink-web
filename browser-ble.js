"use strict";
const portable={device:null,address:"",session:"",connecting:null,paused:sessionStorage.getItem("elink-paused")==="1",reconnect:false,retryAfter:0};
const ELinkBLE = (() => {
    const P=ELinkProtocol,L=ELinkLocal,sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const idleTimeoutMs=5*60*1000;
    let control,volts,caps={},battery={},working=false,closing="",imagePayload=null,lastActivity=0;const knownDevices=new Map();
    async function bounded(promise,label,ms=8000,device=portable.device){let timer,expired=false;try{return await Promise.race([promise.then(value=>{if(expired)device?.gatt.disconnect();return value;}),new Promise((_,reject)=>timer=setTimeout(()=>{expired=true;device?.gatt.disconnect();const e=Error(label+"超时，已断开蓝牙以停止旧命令");e.connection=e.timeout=true;reject(e);},ms))]);}finally{clearTimeout(timer);}}
    async function channels(device){const service=await bounded(device.gatt.getPrimaryService(P.service),"查找屏幕服务",15000,device),nextControl=await bounded(service.getCharacteristic(P.control),"查找屏幕控制通道",15000,device);let nextVolts=null;try{nextVolts=await bounded(service.getCharacteristic(P.volts),"查找屏幕电量通道",15000,device);}catch(e){if(e.timeout)throw e;}control=nextControl;volts=nextVolts;}
    async function write(b,large=false,timeout=8000){
        if(!portable.device?.gatt.connected||!control){const e=Error("屏幕蓝牙已断开");e.connection=true;throw e;}if(!(b instanceof Uint8Array)||!b.length||b.length>(large?136:20))throw Error("蓝牙写入长度不合法");
        try{await bounded(control.writeValueWithResponse?control.writeValueWithResponse(b):control.writeValue(b),"蓝牙写入 "+P.hex(b.subarray(0,2)).toUpperCase()+"（"+b.length+" 字节）",timeout);}catch(e){if(!e.timeout){const cause=e;e=Error("蓝牙写入 "+P.hex(b.subarray(0,2)).toUpperCase()+"（"+b.length+" 字节）："+cause.message,{cause});e.name=cause.name;}e.connection=true;throw e;}
    }
    async function read(characteristic=control,timeout=8000){if(!portable.device?.gatt.connected||!characteristic){const e=Error("屏幕蓝牙已断开");e.connection=true;throw e;}try{const v=await bounded(characteristic.readValue(),"蓝牙读取",timeout);return new Uint8Array(v.buffer,v.byteOffset,v.byteLength);}catch(e){e.connection=true;throw e;}}
    async function query(command,decode,timeout=8000){
        for(let i=0;i<3;i++){await write(command,false,timeout);await sleep(120);const b=await read(control,timeout);try{const value=decode(b);if(command[0]===0xb4&&value.slot!==command[1])throw Error("提醒槽位回执不一致");return value;}catch(e){
            if(i===2)throw Error(e.message+"（指令 "+P.hex(command).toUpperCase()+"，收到 "+b.length+" 字节："+P.hex(b.subarray(0,32))+"）",{cause:e});
            if(command[0]!==0x93)await idle(await status(timeout),190);
        }}
    }
    async function status(timeout=8000){return {...await query(Uint8Array.of(0x93),P.status,timeout),...caps,...battery};}
    function block(size){return b=>{if(b.length!==size)throw Error("像素读回长度不一致");return b;};}
    async function idle(s,seconds=95){const end=Date.now()+seconds*1000;while(true){if(s.error&&s.error!==2)throw Error("设备报错："+s.error);if(!s.busy)return s;if(Date.now()>end)throw Error("屏幕仍忙，请等待后读取状态");await sleep(1000);s=await status();}}
    async function committed(j,phase){await L.updateJob(j,{committed:true,status:"awaiting_display",phase});}
    async function configure(c,s){
        c=P.settings({...c,advertise_minutes:1,window_seconds:0});if(c.mode===1&&!s.global_clock_refresh)throw Error("此固件不支持笔画局刷，请先升级固件");if(c.mode===2&&!s.minute_region_refresh)throw Error("此固件不支持分钟局刷");if(c.clock_timezone!=="local"&&!s.timezone_clock)throw Error("欧洲时钟需要 V1.3.0 固件");
        s=await idle(s);if(s.timezone_clock)await write(P.timezone(c.clock_timezone,new Date(),s.english_clock&&P.englishClock(c.clock_timezone,c.clock_language)));await write(Uint8Array.of(0x94,c.mode,c.full_every));await write(Uint8Array.of(0x99,c.refresh_minutes,1,0));const actual=await status(),wanted={mode:c.mode,full_every:c.full_every,clock_refresh_minutes:c.refresh_minutes,advertise_every_minutes:1,advertise_window_seconds:0};if(s.timezone_clock)wanted.clock_timezone=P.europeanClock(c.clock_timezone)?"Europe/Amsterdam":"local";if(s.english_clock)wanted.clock_language=P.englishClock(c.clock_timezone,c.clock_language)?"en":"zh-CN";if(actual.error||Object.entries(wanted).some(([k,v])=>actual[k]!==v))throw Error("设备设置读回不一致");return actual;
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
            await sleep(1000);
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
    async function slots(){const values=[];for(let i=0;i<8;i++){const s=await query(Uint8Array.of(0xb4,i),P.slot);if(caps.reminder_summary)Object.assign(s,await query(Uint8Array.of(0xbb,i),P.runtime));values.push(s);}return values;}
    async function ram(progress){const frame=new Uint8Array(8000);for(const plane of [0,4000])for(let off=0;off<4000;off+=128){const b=await query(P.packet(0x9a,[[2,plane+off]]),block(128));frame.set(b.subarray(0,Math.min(128,4000-off)),plane+off);if(progress&&((off/128+1)%8===0||off+128>=4000))await progress(plane+Math.min(off+128,4000));}return frame;}
    async function readFrame(s,progress){const frame=await ram(progress),check=await status();if(check.busy||check.error||["display_mode","display_generation","transfer_id","firmware_id"].some(k=>check[k]!==s[k]))throw Object.assign(Error("读回期间页面已变化，请重新读取状态"),{pageChanged:true});return frame;}
    async function capture(j,s,progress){const frame=await readFrame(s,progress);j.payload={...j.payload,display_png:ELinkRenderer.png(frame)};await L.updateJob(j,{payload:j.payload});return frame;}
    async function albumState(){try{return await query(Uint8Array.of(0xbd,0),P.album);}catch(e){if(e.connection)throw e;const s=await status();if(s.error!==6)throw e;caps.offline_album=false;return null;}}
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
        await L.updateJob(j,{payload:{...p,calendar_language:album.calendar_language||"zh-CN",kind:"image",frame:P.bytes64(display),sha256:await P.sha256(display),png:ELinkRenderer.png(display)}});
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
        if((s.max_image_payload||17)<128)return 17;if(imagePayload!==null)return imagePayload;
        try{await capacityProbe(131,s);imagePayload=128;}catch(e){if(e.capacityMismatch||!portable.device?.gatt.connected)throw e;imagePayload=17;}return imagePayload;
    }
    async function uploadFrame(j,frame,transfer,progress){
        const before=await status(),amount=await transferAmount(before),sum=frame.reduce((a,b)=>a+b,0)&65535;
        const begin=P.packet(0x95,[[2,transfer],[2,sum]],P.isApiMode(before.display_mode)?Uint8Array.of(0):undefined);
        await write(begin);let check=await status();if(check.error||check.transfer_id!==transfer||check.display_mode!==1)throw Error("设备拒绝开始传图");
        for(let off=0;off<8000;off+=amount){const packet=new Uint8Array(3+Math.min(amount,8000-off));packet[0]=0x96;P.view(packet).setUint16(1,off,true);packet.set(frame.subarray(off,off+amount),3);await write(packet,amount>17);if((Math.floor(off/amount)+1)%32===0||off+amount>=8000){check=await status();const expected=Math.min(off+amount,8000);if(check.error||check.received!==expected)throw Error("接收位置不一致，已停止发送");await L.updateJob(j,progress(expected));}}
        if(check.sum16!==sum)throw Error("图片校验和不一致");return {...check,pixel_payload_bytes:amount};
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
                try{device.gatt.disconnect();await sleep(1000);await bounded(device.gatt.connect(),"图库提交后重连",15000,device);await channels(device);}catch(e){e.connection=true;throw e;}
                if(portable.paused||portable.device!==device||portable.address!==j.address)throw Error("目标屏幕已变化，图库结果待核对");portable.session=device.id;
            }
            await L.updateJob(j,{phase:"图片已发送，等待屏幕刷新并核对图库清单",progress:91});check=await idle(await status(),190);a=await albumState();
            if(check.firmware_id!==s.firmware_id||check.display_mode!==(english?19:7+mode)||check.display_generation===generation||!a||!a.enabled||!a.running||a.writing||a.index!==0||a.sequence!==sequence||a.count!==frames.length||a.mode!==mode||(a.calendar_language==="en")!==english||a.interval_minutes!==p.interval_minutes||!same(a.crc32,crcs)||!same(a.photo_x,positions))throw Error("播放列表提交后的读回配置不一致，请读取状态核对");
            const actual=await capture(j,check,bytes=>L.updateJob(j,{phase:"正在核对首张画面 · "+bytes+"/8000 字节",progress:93+Math.floor(4*bytes/8000)})),expected=mode?P.photoFrame(frames[0],positions[0]):frames[0];
            if(mode?[0,4000].some(o=>!P.equal(actual.subarray(o+1216,o+4000),expected.subarray(o+1216,o+4000))):!P.equal(actual,expected))throw Error("图库首张像素读回不一致");
            break;
        }catch(e){if(!e.connection||attempt===2)throw e;recovered=true;}
        check={...check,album:a};
        // shortcut: this firmware starts rotation on commit; use a paused commit when firmware supports it.
        if(p.auto_rotate!==true){await L.updateJob(j,{phase:"保存已核对，关闭自动换图",progress:98});check=await stopAlbum(j,check);a=check.album;}
        check.album=await L.restoreAlbum(a,[]);await L.updateState(j.address,check);L.stopPlans(j.address);
        return {...check,result:reuse?"album_config_verified":"album_flash_verified",generation_after:check.display_generation,offline:true,reused_gallery:reuse,recovered_after_disconnect:recovered,transmitted_image_bytes:reuse?0:8000*frames.length,optical_result_verified:false};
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
            if(recovered){try{device.gatt.disconnect();await sleep(1000);await bounded(device.gatt.connect(),"自动换图设置后重连",15000,device);await channels(device);}catch(e){e.connection=true;throw e;}}
            if(portable.paused||portable.device!==device||portable.address!==j.address)throw Error("目标屏幕已变化，自动换图结果待核对");
            check=await idle(await status(),190);after=await albumState();
            if(check.firmware_id!==s.firmware_id||check.display_mode!==(a.calendar_language==="en"?19:7+a.mode)||!after?.enabled||!after.running||after.writing||after.sequence!==((a.sequence+1)>>>0)||after.interval_minutes!==p.interval_minutes||["count","crc32","photo_x","calendar_language","mode"].some(k=>!same(after[k],a[k])))throw Error("自动换图设置读回不一致，请读取状态核对");
            break;
        }catch(e){if(!e.connection||attempt===2)throw e;recovered=true;}
        check.album=await L.restoreAlbum(after,[]);await L.updateState(j.address,check);L.stopPlans(j.address);
        return {...check,result:"album_rotation_verified",transmitted_image_bytes:0,recovered_after_disconnect:recovered,optical_result_verified:false};
    }
    async function upgrade(j,s){
        const meta=await ELinkOTA.validate(j.payload.package),wire=ELinkOTA.image(meta),device=portable.device;if(s.firmware_id===meta.firmware_id)throw Error("设备已是此固件版本，尚未擦写");s=await idle(s,190);
        await L.updateJob(j,{phase:"检查蓝牙写入容量（尚未擦写固件）"});try{await capacityProbe(136,s);}catch(e){throw Error("当前蓝牙连接未通过 136 字节写入检查，尚未擦写固件："+e.message);}
        if(!s.time_initialized){await sync(L.device(j.address).settings,s,true);s=await idle(await status(),190);}
        await committed(j,"写入非活动固件区，旧启动标记保留");let finalized=false;const receipt={firmware_id:meta.firmware_id,sha256:meta.sha256,bytes:meta.bytes,result:"ota_uploading"};
        try{
            await write(P.packet(0xa0,[[1,0],[2,meta.raw.length]]));
            for(let off=0;off<wire.length;off+=256){for(const [command,offset] of [[0xa2,0],[0xa3,128]]){const packet=new Uint8Array(136);packet.fill(255);packet[0]=command;packet.set(wire.subarray(off+offset,off+offset+128),8);await write(packet,true);}await L.updateJob(j,{phase:"上传到非活动固件区",progress:5+Math.floor(55*(off+256)/wire.length)});}
            const expected=wire.slice();expected[2]=255;
            for(let off=0;off<wire.length;off+=128){let verified=false;for(let i=0;i<3;i++){const b=await query(P.packet(0xa1,[[2,off]]),block(128));if(off===0){if(b[3]>127)throw Error("OTA 启动区序号不安全，未提交");expected[3]=b[3];}if(P.equal(b,expected.subarray(off,off+128))){verified=true;break;}}if(!verified)throw Error("OTA 读回不一致，偏移 "+off);await L.updateJob(j,{phase:"逐块读回全部固件",progress:60+Math.floor(30*(off+128)/wire.length)});}
            receipt.result="ota_readback_verified";await L.updateJob(j,{receipt,phase:"提交启动标记，等待设备重启核对版本",progress:92});finalized=true;
            try{await write(Uint8Array.of(0xa4));}catch(e){if(!e.connection)throw e;}device.gatt.disconnect();
            const end=Date.now()+120000;let check,lastError;
            while(Date.now()<end){await sleep(2000);
                if(portable.paused||portable.device!==device||portable.address!==j.address)throw Error("目标屏幕已变化，OTA 结果待核对");
                await L.updateJob(j,{phase:"固件已提交，等待屏幕重启并重连核对版本",progress:92});
                try{
                    try{await bounded(device.gatt.connect(),"OTA 重启后重连",15000,device);await channels(device);}catch(e){e.connection=true;throw e;}
                    if(portable.paused||portable.device!==device||portable.address!==j.address)throw Error("目标屏幕已变化，OTA 结果待核对");
                    caps={};battery={};imagePayload=null;
                    const boot=await status();if(boot.firmware_id!==meta.firmware_id)throw Error("重启后版本与升级包不一致，请读取状态核对");caps=await query(Uint8Array.of(0x9d),P.capabilities);check={...boot,...caps};break;
                }catch(e){if(!e.connection&&!e.timeout)throw e;lastError=e;device.gatt.disconnect();}
            }
            if(!check)throw Error("固件已读回校验，120 秒内未确认新版本启动，请读取状态并核对屏幕"+(lastError?"："+lastError.message:""));
            await L.updateJob(j,{phase:"新固件已启动，正在恢复设置并核对完成",progress:96});
            check=await configure(L.device(j.address).settings,check);await sync(L.device(j.address).settings,check,true);check=await idle(await status(),190);portable.session=device.id;await L.updateState(j.address,check);return {...receipt,result:"ota_boot_verified",physical_display_confirmed:false};
        }catch(e){if(!finalized){try{await write(Uint8Array.of(0xa5));}catch(_){}throw Error("OTA 未提交启动标记，新固件区保持无效："+e.message);}throw Error("OTA 提交后结果待核对（不重复提交）："+e.message);}
    }
    async function previewReminder(j,s,values){
        if(s.display_mode!==2||values[0]?.last_slot<0||s.busy)return;const slot=values[values[0].last_slot];if(!slot||![254,252].includes(slot.state)||s.transfer_id!==(slot.token&65535))return;
        const state=L.summary(),r=state.reminders.find(r=>r.address===j.address&&r.token===slot.token),old=r?.job_id?L.job(r.job_id):null;if(!old||old.status!=="succeeded")return;const frame=await ram(),after=await status();if(after.busy||after.error||after.display_generation!==s.display_generation||after.transfer_id!==s.transfer_id)return;
        old.payload={...old.payload,display_png:ELinkRenderer.png(frame),frame:P.bytes64(frame),png:ELinkRenderer.png(frame),sha256:await P.sha256(frame)};old.receipt={...old.receipt,result:"offline_reminder_ram_verified",generation_after:s.display_generation,transfer_id:s.transfer_id,firmware_id:s.firmware_id,sha256:old.payload.sha256,optical_result_verified:false};await L.persist();
    }
    async function overview(j,s){
        const reason=P.reminderPageError(s);if(reason)throw Error(ui(reason));
        s=await stopAlbum(j,s);
        if(!s.reminder_summary)throw Error("任务汇总需要 V1.5.0 固件");s=await idle(s,190);if(!s.time_initialized)s=await initialized(L.device(j.address).settings,s);
        await write(P.packet(0xb3,[[4,reminderOffset(L.device(j.address).settings.clock_timezone),true]]));const generation=s.display_generation;await committed(j,"切换今日任务汇总，等待屏幕完成");await write(Uint8Array.of(0xb9));const after=await completed(j,generation,5),frame=await ram(),check=await status();if(check.busy||check.display_mode!==5||check.display_generation!==after.display_generation)throw Error("读回期间页面已变化，请重新读取状态");
        j.payload.display_png=ELinkRenderer.png(frame);await L.updateJob(j,{payload:j.payload});L.stopPlans(j.address);return {...check,result:"reminder_summary_ram_verified",generation_after:check.display_generation,summary_sha256:await P.sha256(frame),optical_result_verified:false};
    }
    async function cancelTokens(j,tokens,values){
        for(const token of new Set(tokens.filter(Boolean)))for(const s of values){if(s.token!==token||s.state===248)continue;await committed(j,"取消日程并读回确认");await write(P.packet(0xb5,[[1,s.slot],[4,token]]));const check=await query(Uint8Array.of(0xb4,s.slot),P.slot);if(check.token!==token||check.state!==248)throw Error("设备未确认日程取消");}
    }
    async function install(j,s){
        const reason=P.reminderPageError(s);if(reason&&j.payload.operation!=="cancel")throw Error(ui(reason));
        if(!s.reminder_summary)throw Error("离线重复提醒需要 V1.5.0 或更新固件");s=await idle(s,190);let values=await slots();const p=j.payload;
        const apiActive=P.isApiMode(s.display_mode);
        if(p.operation==="cancel"){await cancelTokens(j,[p.token,p.previous_token],values);const after=await status();return {...((apiActive||reason)?after:await overview(j,after)),result:"reminder_cancel_verified",token:p.token};}
        if(apiActive)throw Error("本屏正在显示 API 推送，请先切换显示页面再写入提醒");
        if(p.options?.led_minutes!==undefined&&!L.reminderDisplay(s))throw Error(ui("此屏幕的固件不支持红底白字提醒。"));
        if(!s.time_initialized)s=await initialized(L.device(j.address).settings,s);await write(P.packet(0xb3,[[4,reminderOffset(L.device(j.address).settings.clock_timezone),true]]));let frame=P.decode64(p.frame);if(frame.length!==8000||await P.sha256(frame)!==p.sha256)throw Error("提醒像素校验失败");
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
            for(let off=0;off<8000;off+=17){await write(P.packet(0xb1,[[2,off]],frame.subarray(off,off+17)));if(Math.floor(off/17)%32===0||off+17>=8000){const check=await query(Uint8Array.of(0xb4,slot),P.slot);if(check.received!==Math.min(off+17,8000)||!check.writing)throw Error("提醒写入位置不一致");await L.updateJob(j,{progress:5+Math.floor(65*Math.min(off+17,8000)/8000)});}}
            await L.updateJob(j,{phase:"全量读回提醒像素，确认后激活"});const readback=new Uint8Array(8000);
            for(let off=0;off<8000;off+=128)readback.set(await query(P.packet(0xb7,[[1,slot],[2,off]]),block(Math.min(128,8000-off))),off);if(!P.equal(readback,frame))throw Error("全量提醒像素读回失败，未启用日程");
            for(let off=0;off<156;off+=18)await write(P.packet(0xb8,[[1,off]],metadata.subarray(off,off+18)));
            await committed(j,"启用已验证的离线提醒，等待设备确认");await write(P.packet(0xb2,[[4,p.token]]));
        }
        const readback=new Uint8Array(metadata.length);for(const off of [0,128])readback.set(await query(P.packet(0xba,[[1,slot],[2,off]]),block(Math.min(128,156-off))),off);if(metadata.length===157)readback.set(await query(P.packet(0xba,[[1,slot],[2,156]]),block(1)),156);if(!P.equal(readback,metadata))throw Error("提醒策略读回不一致");
        const check=await query(Uint8Array.of(0xb4,slot),P.slot);if(check.token!==p.token||![254,252].includes(check.state)||check.due!==p.due||check.crc32!==checksum||!check.clock_ready)throw Error("设备尚未确认离线提醒已启用");
        await cancelTokens(j,[p.previous_token],await slots());const summary=await overview(j,await status()),runtime=await query(Uint8Array.of(0xbb,slot),P.runtime);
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
        let p=j.payload;if(p.kind==="notice"){p={...p,...await ELinkRenderer.noticeBattery(p.png,s.battery_percent),battery};await L.updateJob(j,{payload:p});}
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
        const transferred=Date.now(),amount=uploaded.pixel_payload_bytes,receipt={transfer_id:transfer,sha256:p.sha256,generation_before:generation,bytes:8000,firmware_id:s.firmware_id,battery,pixel_payload_bytes:amount,pixel_packets:Math.ceil(8000/amount),transfer_seconds:(transferred-prepared)/1000};await L.updateJob(j,{receipt,progress:92});await committed(j,"图片已接收，等待清屏和刷新回执");await write(photo?Uint8Array.of(0x9c,english?14:3):P.packet(0x97,[[2,transfer]]),false,190000);const after=await completed(j,generation,photo?(english?18:6):2,transfer),refreshed=Date.now();
        const actual=await capture(j,after);if(photo?[0,4000].some(o=>!P.equal(actual.subarray(o+1216,o+4000),frame.subarray(o+1216,o+4000))):!P.equal(actual,frame))throw Error("刷新后的像素与发送图片不一致，请读取状态核对");L.stopPlans(j.address);return {...receipt,result:"busy_completed",generation_after:after.display_generation,refresh_seconds:(refreshed-transferred)/1000,readback_seconds:(Date.now()-refreshed)/1000,total_seconds:(Date.now()-started)/1000,optical_result_verified:false};
    }
    async function readDevice(){
        caps={};battery={};
        let s;try{s=await query(Uint8Array.of(0x93),P.status);}catch(e){if(e.connection)throw e;s={protocol:0,display_mode:"legacy",note:"原版仅支持校时"};}
        if(s.protocol===1){try{caps=await query(Uint8Array.of(0x9d),P.capabilities);}catch(e){if(e.connection||s.calendar_en)throw e;await query(Uint8Array.of(0x93),P.status);}}
        try{battery={...P.battery(await read(volts)),battery_read_at:Date.now()/1000};}catch(e){battery={battery_mv:null,battery_percent:null,battery_error:e.message,battery_read_at:Date.now()/1000};if(!portable.device?.gatt.connected)throw e;}
        return {...s,...caps,...battery};
    }
    async function readConnection(address){
        let s=await readDevice();
        if(s.offline_album&&!s.busy&&!s.error){
            const album=await albumState();
            s={...s,offline_album:!!album,album:album&&!album.writing?await L.restoreAlbum(album,[]):album};
        }
        await L.updateState(address,s);
    }
    async function execute(j){
        if(working)throw Error("蓝牙事务尚未结束");working=true;
        try{
            if(portable.address!==j.address||!portable.device?.gatt.connected){const e=Error("目标屏幕未连接");e.connection=true;throw e;}
            let s=await readDevice();await L.updateState(j.address,s);const c=L.device(j.address).settings;
            if(j.action==="probe"){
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
            if(large||["default","resume","calendar","api"].includes(j.action)){
                const apiPage=j.action==="api",english=j.action==="calendar"&&calendarEnglish(j.payload,s);
                if(apiPage&&!s.api_page)throw Error("API 显示需要 1.5.32 或更新固件");
                if(large?.compactEnglish&&!s.compact_english_calendar)throw Error("此固件不支持新版英文大字日历");
                if(large?.red&&!s.large_date_red)throw Error("红色日期数字需要 1.5.31 或更新固件");
                if(large?.theme==="large_en"&&!s.large_date_en)throw Error("英文大字日历需要 1.5.29 或更新固件");
                const cap=large?"large_date":{default:"default_page",resume:"bold_clock",calendar:"embedded_calendar",api:"api_page"}[j.action];
                if(!s[cap])throw Error(large?"大字日历需要 1.5.28 或更新固件":"此固件不支持所选页面，请先升级");
                s=await stopAlbum(j,s);s=await idle(s);
                if(j.action!=="default"&&!apiPage){const {calendar_language,...settings}=j.payload;const config=P.settings({...c,...settings});s=await configure(config,s);await sync(config,s,true);s=await idle(await status());await L.saveSettings(j.address,{...config,advertise_minutes:1,window_seconds:0});}
                const [view,mode]=large?[large.view,large.mode]:{default:[2,4],resume:[0,0],calendar:english?[13,17]:[1,3],api:[12,34]}[j.action];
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
                if(apiPage)await stop(false,"已释放蓝牙连接，等待同步工具推送");
                return {...s,result:apiPage?"api_ready":"busy_completed",optical_result_verified:false};
            }
            throw Error("未知设备动作");
        }finally{lastActivity=Date.now();working=false;}
    }
    async function address(device,manual=""){
        if(manual&&!/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(manual))throw Error(ui("手动 MAC 格式不正确，可留空"));
        if(manual&&device.name?.startsWith("ELINK-BWR-")&&device.name!=="ELINK-BWR-"+manual.replaceAll(":","").slice(-6))throw Error(ui("所选屏幕与 MAC 不一致"));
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
            $("portable-status").textContent=ui("已找到 {0} · 请在屏幕卡片点击连接", dev.name);return actual;
        });
    }
    function chooseDevice(){return navigator.bluetooth.requestDevice({filters:[{namePrefix:"ELINK-"},{namePrefix:"DLG-"}],optionalServices:[P.service]});}
    async function connect(expected,choose,restore,initialRead=false){
        if(working)throw Error(ui("屏幕操作尚未完成，请查看顶部执行进度"));
        let dev;
        if(!navigator.bluetooth?.requestDevice)throw Error(ui("此浏览器不支持网页蓝牙；安卓请使用 Chrome"));if(!window.isSecureContext)throw Error(ui("网页蓝牙需要 HTTPS"));
        const manual=expected&&!expected.startsWith("web-")?expected:choose&&!expected?$("portable-address").value.trim().toUpperCase():"";
        if(manual&&!/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(manual))throw Error(ui("手动 MAC 格式不正确，可留空"));
        $("portable-status").textContent=ui("正在连接屏幕…");let prompted=false;
        if(!choose){if(portable.address===expected)dev=portable.device;if(!dev)dev=knownDevices.get(expected);if(!dev&&navigator.bluetooth.getDevices){const known=await navigator.bluetooth.getDevices(),saved=localStorage.getItem("elink-device-"+expected);dev=known.find(d=>d.id===saved);if(!dev)for(const d of known)if(await address(d)===expected){dev=d;break;}}}
        if(!dev){if(restore||navigator.userActivation?.isActive===false)throw Error(ui("请在对应屏幕卡片点击连接"));dev=await chooseDevice();prompted=true;}
        return L.withOwner(async()=>{
            if(working)throw Error(ui("屏幕操作尚未完成，请查看当前执行进度"));
            let actual=await address(dev,manual);
            if(expected&&actual!==expected){
                if(localStorage.getItem("elink-device-"+expected)===dev.id)actual=expected;
                else if(prompted&&L.device(expected).name===dev.name&&await confirmAction(ui("将所选的 {0} 关联到当前屏幕记录？跨站点迁移后浏览器蓝牙标识会变化，请核对设备名称。", dev.name)))actual=expected;
                else throw Error(ui("选择的不是当前屏幕，请核对设备名称"));
            }
            if(portable.device&&portable.device!==dev){if(working||pending(portable.address))throw Error(ui("当前屏幕任务尚未完成，请先等待或取消队列"));await stop();}
            try{
                for(let attempt=0;;attempt++){try{if(!dev.gatt.connected)await bounded(dev.gatt.connect(),ui("连接屏幕"),20000,dev);break;}catch(e){if(e.timeout||attempt===2)throw e;await sleep(500*(attempt+1));}}
                await channels(dev);imagePayload=null;
                if(!L.summary().devices.some(d=>d.address===actual&&d.name===dev.name))await L.api("/api/register",{address:actual,name:dev.name});
                knownDevices.set(actual,dev);portable.device=dev;portable.address=actual;portable.session=dev.id;portable.paused=false;closing="";sessionStorage.removeItem("elink-paused");localStorage.setItem("elink-last-address",actual);localStorage.setItem("elink-device-"+actual,dev.id);
                dev.ongattserverdisconnected=()=>{if(portable.device!==dev||dev.gatt.connected)return;portable.session="";control=volts=null;$("portable-status").textContent=closing||ui("屏幕失联 · 等待自动重连");if(typeof operationLocks==="function")operationLocks();};
                $("portable-status").textContent=ui("已连接 {0} · 本机蓝牙", dev.name);
                if(initialRead)await readConnection(actual);
                lastActivity=Date.now();
                portable.reconnect=true;
                return actual;
            }catch(e){if(dev.gatt.connected)dev.gatt.disconnect();throw e;}
        });
    }
    async function stop(forget=false,reason=ui("屏幕已断开 · 下次操作自动重连")){closing=reason;portable.session="";portable.reconnect=false;if(forget){portable.paused=true;sessionStorage.setItem("elink-paused","1");}portable.device?.gatt.disconnect();control=volts=null;$("portable-status").textContent=reason;if(typeof operationLocks==="function")operationLocks();}
    async function releaseIdle(){
        if(working||portable.connecting||!portable.device?.gatt.connected||Date.now()-lastActivity<idleTimeoutMs)return;
        const current=L.summary();
        if((typeof operationBusy==="function"&&operationBusy())||current.operation?.busy||current.jobs.some(j=>["queued","waiting","running","awaiting_display"].includes(j.status)))return;
        await stop(false,ui("空闲 5 分钟，蓝牙已断开 · 下次操作自动重连"));
    }
    return {execute,connect,discover,stop,releaseIdle,working:()=>working};
})();
async function ensurePortable(address,choose=false,restore=false,initialRead=false){
    if(!restore){portable.paused=false;sessionStorage.removeItem("elink-paused");}
    if(address&&portable.address&&address!==portable.address&&!choose){const deadline=Date.now()+300000;while(ELinkLocal.summary().jobs.some(j=>j.address===portable.address&&["queued","waiting","running","awaiting_display"].includes(j.status))){if(portable.paused||Date.now()>deadline)throw Error(ui("上一台屏幕尚未完成，请查看顶部进度后重试"));await new Promise(r=>setTimeout(r,500));}}
    if(portable.connecting)await portable.connecting;if(!choose&&portable.address===address&&portable.session&&portable.device?.gatt.connected)return address;
    portable.connecting=ELinkBLE.connect(address,choose,restore,initialRead);if(typeof operationLocks==="function")operationLocks();try{return await portable.connecting;}catch(e){$("portable-status").textContent=ELinkI18n.diagnostic(e.message)+(portable.device?.gatt.connected?ui(" · 仍连接 {0}", portable.device.name):ui(" · 屏幕未连接"));throw e;}finally{portable.connecting=null;}
}
async function portableRestore(){const address=localStorage.getItem("elink-last-address");if(!ELinkLocal.isOwner()||portable.paused||!address||!navigator.bluetooth?.getDevices)return;try{await ensurePortable(address,false,true,true);await refresh();}catch{$("portable-status").textContent=ui("屏幕未连接 · 点击连接可恢复");}}
function portableRecover(){
    if(!ELinkLocal.isOwner()||portable.paused||portable.connecting||ELinkBLE.working()||Date.now()<portable.retryAfter)return;
    const queued=state.jobs.find(j=>["queued","waiting"].includes(j.status)&&(portable.address===j.address||localStorage.getItem("elink-device-"+j.address)));
    const connected=!!(portable.device?.gatt.connected&&portable.session);
    const restoreCurrent=!connected&&portable.reconnect&&document.visibilityState==="visible";
    const address=queued?.address||(restoreCurrent?portable.address:"");
    if(!address||(connected&&portable.address===address))return;
    if(connected&&pending(portable.address))return;
    // A foreground interruption gets one recovery cycle. Queued jobs retain their retry policy.
    if(!queued)portable.reconnect=false;
    portable.retryAfter=Date.now()+15000;
    return ensurePortable(address,false,true).then(()=>refresh()).catch(e=>{
        $("portable-status").textContent=ui(queued?"等待连接屏幕 · {0}":"自动重连失败 · {0} · 请在屏幕卡片点击连接",ELinkI18n.diagnostic(e.message));
    });
}
async function connectScreen(address){
    await ELinkLocal.ready;const current=ELinkLocal.summary(),waiting=current.jobs.some(j=>j.address===address&&["queued","waiting"].includes(j.status));
    if(ELinkBLE.working()||portable.connecting||(current.operation?.busy&&!waiting))throw Error(ui("屏幕操作尚未完成，请先等待或取消队列"));
    const actual=await ensurePortable(address,false,false,!waiting);await refresh();selectDevice(actual);void ELinkLocal.tick();
}
async function disconnectScreen(address){
    if(ELinkBLE.working()||portable.connecting||ELinkLocal.summary().operation?.busy)throw Error(ui("屏幕操作尚未完成；等待任务请先取消"));
    if(portable.address!==address||!portable.device?.gatt.connected)throw Error(ui("此屏幕未连接"));await ELinkBLE.stop(true);await refresh();
}
$("scan").onclick=()=>perform($("scan"),async()=>{portable.connecting=ELinkBLE.discover();if(typeof operationLocks==="function")operationLocks();try{const address=await portable.connecting;await refresh();selectDevice(address);message(ui("已加入屏幕列表。请在对应卡片点击连接。"));}finally{portable.connecting=null;}});
$("portable-status").textContent=ui("先搜索附近屏幕，再在对应卡片连接");
window.addEventListener("pagehide",()=>ELinkBLE.stop());window.addEventListener("pageshow",e=>{if(e.persisted)location.reload();});
setInterval(async()=>{
    try{await ELinkLocal.ready;await ELinkBLE.releaseIdle();await ELinkLocal.tick();}
    catch(e){message(e.message,true);}
},1000);
