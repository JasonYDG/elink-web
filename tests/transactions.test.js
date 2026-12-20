"use strict";
const localeContext = require("./locale-context.cjs");
// Protocol emulator tests the real transaction engine; it is not a hardware test.
const test=require("node:test"),assert=require("node:assert/strict"),vm=require("node:vm"),fs=require("node:fs"),path=require("node:path"),P=require("../protocol.js");
const root=path.join(__dirname,".."),frame=Uint8Array.from(fs.readFileSync(path.join(root,"image/13-space-rabbit.bin")));
async function harness(options={}){
    const model={mode:1,every:60,page:2,generation:9,received:0,transfer:0,sum:0,expected:0,time:1,window:0,advertise:1,refresh:5,error:0,firmware:Uint8Array.of(1,2,3,4)},commands=[],jobs=[],updates=[],values=new Map(),device={id:"test-device",name:"ELINK-BWR-EE0001",gatt:{connected:true,disconnect(){this.connected=false;},async connect(){this.connected=true;return this;}}};
    const slots=Array.from({length:8},(_,slot)=>({slot,state:255,token:0,due:0,crc:0,received:0,frame:new Uint8Array(8000),metadata:new Uint8Array(157),writing:false}));let currentSlot=0,answer=new Uint8Array(32),commitCount=0;
    const pixels=new Uint8Array(8000),album={sequence:0,count:0,mode:0,minutes:1440,enabled:false,running:false,index:255,writing:false,step:0,staged:[],frames:[],positions:[]};pixels.fill(255,0,4000);
    function albumData(){const b=new Uint8Array(64),v=P.view(b);b.set([69,76,65,49,3,Number(!!album.sequence),Number(album.running),album.index,Number(album.writing),album.staged.length]);v.setUint16(10,album.step,true);if(album.sequence){const c=b.subarray(12),cv=P.view(c);c.set([69,76,71,50]);cv.setUint32(4,album.sequence,true);cv.setUint16(12,album.minutes,true);c[14]=album.count;c[15]=album.mode+Number(album.enabled)*4;album.frames.forEach((f,i)=>cv.setUint32(16+i*4,P.crc32(f),true));c.set(album.positions,44);c[51]=254;cv.setUint32(8,P.crc32(Uint8Array.from([...c.subarray(0,8),...c.subarray(12,51)])),true);}return b;}
    function state(){const busy=model.busyReads>0;if(busy)model.busyReads--;const b=new Uint8Array(32);b.set([69,76,75,49,1,model.mode,model.every,model.page&31,Number(busy),model.error]);const v=P.view(b);v.setUint16(10,model.received,true);v.setUint16(12,model.transfer,true);v.setUint16(14,model.sum,true);v.setUint16(16,model.expected,true);v.setUint16(18,model.generation,true);b[21]=model.window;b[22]=model.advertise;b[24]=model.refresh;b[25]=options.englishClock?(224|(model.clockEnglish?16:0)):options.compactEnglish?192:options.calendarEnglish?128:0;b[25]|=model.bootHardwareCode??options.hardwareCode??(options.om?1:3);b[27]=model.time|(model.zone?2:0)|(model.summer?4:0)|(options.apiPage?16:0)|(model.page&32?8:0)|(options.largeDate?128:0)|(options.largeDateEnglish?64:0)|(options.largeDateRed?32:0);b.set(model.firmware,28);return b;}
    function slotData(i){const s=slots[i],b=new Uint8Array(24),v=P.view(b);b.set([69,82,77,49,1,i,s.state,Number(s.writing)]);v.setUint32(8,s.token,true);v.setUint32(12,s.due,true);v.setUint32(16,s.crc,true);v.setUint16(20,s.received,true);b[22]=currentSlot;b[23]=1;return b;}
    function runtime(i){const s=slots[i],b=new Uint8Array(20),v=P.view(b);b.set([69,82,77,50,s.metadata[1]||0,(s.metadata[2]&127)||1,s.metadata[3]||5,s.metadata[0]||255]);v.setUint32(8,s.due,true);return b;}
    const characteristic={async writeValueWithResponse(b){
        if(b.length>(options.maxWrite||((options.album||options.ota)?136:20)))throw Error("GATT write capacity exceeded");commands.push(Uint8Array.from(b));const v=P.view(b),code=b[0];
        if(options.om&&code===0xcd){
            const sub=b[1];
            if(sub===0&&options.omBeginError){
                answer=Uint8Array.of(69,50,85,49,sub,options.omBeginError,0,options.omBeginDetail||0,0,0,0,0);return;
            }
            if(sub===options.omRejectPhase){
                answer=Uint8Array.of(69,50,85,49,sub,5,0,0,0,0,0,0);return;
            }
            if(sub===0){model.omBytes=new Uint8Array(v.getUint32(2,true));model.omId=b.slice(6,10);model.omCursor=0;}
            if(sub===1){assert.equal(v.getUint32(2,true),model.omCursor);model.omBytes.set(b.subarray(6),model.omCursor);model.omCursor+=b.length-6;}
            if(sub===2){assert.equal(model.omCursor,model.omBytes.length);model.firmware=model.omId;}
            answer=Uint8Array.of(69,50,85,49,sub,0,Number(sub===2),0,0,0,0,0);P.view(answer).setUint32(8,model.omCursor,true);return;
        }
        if(options.beforeWrite)await options.beforeWrite(b,album);
        if(code===options.rejectBusyCommand&&options.rejectBusyCount>0){options.rejectBusyCount--;model.busyReads=3;model.error=2;return;}
        if(code===0x93){if(b.length!==1)model.error=1;answer=state();}
        else if(code===0x9d){
            if(options.staleCapabilities>0){options.staleCapabilities--;answer=state();}
            else answer=Uint8Array.from([69,76,85,73,1,options.capabilityFlags??255,options.reminderLed?63:options.album||options.ota?31:3,0]);
        }
        else if(code===0x9f){model.zone=b[1];model.summer=b[2];model.clockEnglish=!!(b[1]||b[3]);}
        else if(code===0x94){model.mode=b[1];model.every=b[2];model.error=0;}
        else if(code===0xa0){model.ota=new Uint8Array(Math.ceil((v.getUint16(2,true)+64)/256)*256);model.otaOffset=0;}
        else if(code===0xa2){model.ota.set(b.subarray(8),model.otaOffset);}
        else if(code===0xa3){model.ota.set(b.subarray(8),model.otaOffset+128);model.otaOffset+=256;}
        else if(code===0xa1){const off=v.getUint16(1,true);answer=model.ota.slice(off,off+128);if(!off){answer[2]=255;answer[3]=7;}if(options.corruptOTA&&off===128)answer[0]^=1;}
        else if(code===0xa4){model.firmware=model.ota.slice(64+0xe2d4+28,64+0xe2d4+32);if(options.wrongBoot)model.firmware[0]^=1;model.page=4;device.gatt.connected=false;commitCount++;if(options.disconnectOTACommit)throw Error("OTA commit reset before ATT reply");}
        else if(code===0x99){model.refresh=b[1];model.advertise=b[2];model.window=b[3];}
        else if(code===0x95){model.page=1;model.transfer=v.getUint16(1,true);model.expected=v.getUint16(3,true);model.received=0;model.sum=0;}
        else if(code===0x96){assert.equal(v.getUint16(1,true),model.received);const bytes=b.subarray(3);pixels.set(bytes,model.received);model.received+=bytes.length;model.sum=(model.sum+bytes.reduce((a,b)=>a+b,0))&65535;if(options.badPosition&&model.received>=544)model.received--;}
        else if(code===0x97){assert.equal(model.received,8000);assert.equal(model.sum,model.expected);model.page=2;model.generation++;commitCount++;if(options.disconnectCommit){device.gatt.connected=false;throw Error("disconnected after device accepted commit");}}
        else if(code===0x9c){model.error=0;model.page={0:0,1:3,2:4,3:6,4:9,5:10,6:11,7:12,8:13,9:14,10:15,11:16,12:34,13:17,14:18,15:20,16:21,17:22,18:23,19:24,20:25}[b[1]];model.generation++;commitCount++;}
        else if(code===0xbd){
            if(b[1]===0)answer=albumData();
            else if(b[1]===6){if(options.preflightUnsupported){model.error=1;answer=state();}else answer=Uint8Array.of(69,76,65,80,b[2]+(options.badPreflight?2:1),120,0,0);}
            else if(b[1]===1){if(!album.sequence)album.sequence=1;album.writing=true;album.staged=[];album.stagedPositions=[];album.step=0;}
            else if(b[1]===2){assert.equal(b[2],album.staged.length);assert.equal(b[8],album.step);assert.equal(v.getUint32(4,true),P.crc32(pixels));if(options.badAlbumStep&&album.step===3)throw Error("Flash step failed");album.step++;if(album.step===32){album.staged.push(pixels.slice());album.stagedPositions.push(b[3]);album.step=0;model.page=2;}}
            else if(b[1]===3){assert.equal(album.step,0);if(options.disconnectBeforeAlbumCommit){device.gatt.connected=false;throw Error("album commit never reached device");}if(album.writing){album.frames=album.staged;album.positions=album.stagedPositions;}album.count=album.frames.length;album.mode=b[2];album.minutes=v.getUint16(3,true);album.sequence++;album.enabled=album.running=true;album.writing=false;album.index=0;pixels.set(album.mode?P.photoFrame(album.frames[0],album.positions[0]):album.frames[0]);model.page=album.mode===9?19:7+album.mode;model.generation++;commitCount++;if(options.disconnectAlbumCommit){device.gatt.connected=false;throw Error("album commit disconnected");}}
            else if(b[1]===4){album.enabled=album.running=album.writing=false;album.sequence++;}
            else if(b[1]===5){const off=v.getUint16(3,true);answer=album.frames[b[2]].slice(off,off+128);if(options.corruptAlbumReadback)answer[0]^=1;}
        }
        else if(code===0x91||code===0x9e){model.time=1;model.page=code===0x91?0:2;album.running=false;model.busyReads=options.busyAfterSync||0;model.error=options.syncError||0;}
        else if(code===0xb4){model.error=0;answer=slotData(options.staleSlot&&b[1]===1?0:b[1]);if(options.invalidSlot)answer[22]=255;}
        else if(code===0xbb){model.error=0;answer=runtime(b[1]);}
        else if(code===0xb0){currentSlot=b[1];const s=slots[currentSlot];s.token=v.getUint32(2,true);s.due=v.getUint32(6,true);s.crc=v.getUint32(10,true);s.received=0;s.writing=true;}
        else if(code===0xb1){const s=slots[currentSlot],off=v.getUint16(1,true);assert.equal(off,s.received);s.frame.set(b.subarray(3),off);s.received+=b.length-3;}
        else if(code===0xb7){const s=slots[b[1]],off=v.getUint16(2,true);answer=s.frame.slice(off,Math.min(8000,off+128));if(options.corruptReadback)answer[0]^=1;}
        else if(code===0xb8)slots[currentSlot].metadata.set(b.subarray(2),b[1]);
        else if(code===0xb2){const s=slots[currentSlot];assert.equal(s.crc,P.crc32(s.frame));assert.equal(s.received,8000);assert.equal(s.token,v.getUint32(1,true));s.state=254;s.writing=false;commitCount++;}
        else if(code===0xba){const off=v.getUint16(2,true);answer=slots[b[1]].metadata.slice(off,off===156?157:Math.min(156,off+128));}
        else if(code===0xb9){model.page=5;model.generation++;commitCount++;}
        else if(code===0xb5){const s=slots[b[1]];assert.equal(s.token,v.getUint32(2,true));s.state=248;}
        else if(code===0x9a){const off=v.getUint16(1,true);answer=new Uint8Array(128);answer.set(pixels.subarray(off,Math.min(off+128,off<4000?4000:8000)));if(options.corruptRAM)answer[0]^=1;if(options.changeDuringReadback||options.keepChanging){model.generation++;options.changeDuringReadback=false;}}
    },async readValue(){if(options.beforeRead)await options.beforeRead(album);return new DataView(answer.buffer,answer.byteOffset,answer.byteLength);}};
    device.gatt.getPrimaryService=async()=>({getCharacteristic:async id=>id===P.control?characteristic:{readValue:async()=>{
        const mv=options.voltage?.()??3044;return new DataView(Uint8Array.of(mv&255,mv>>8).buffer);
    }}});
    const store={ready:Promise.resolve(),withOwner:fn=>fn(),isOwner:()=>true,assertOwner(){},summary:()=>({jobs,reminders:[],devices:[]}),device:()=>({settings:P.settings()}),job:ident=>jobs.find(j=>j.id===ident),async updateJob(j,change){updates.push({...change});Object.assign(j,change);},async updateState(address,s){values.set(address,s);},async saveSettings(){},async reconcile(){},async persist(){},stopPlans(){},albumMatches:a=>a.crc32.map(()=>null),albumFrame:(a,index)=>options.cachedAlbum?album.frames[index]:null,async restoreAlbum(a,frames){store.restored=frames;return {...a,items:Array.from({length:a.count},(_,i)=>({template_id:frames[i]?"read-"+i:null,photo_x:a.photo_x[i]})),editable:Array.from({length:a.count},(_,i)=>!!frames[i]).every(Boolean)};},async api(){return {address:"AA:BB:CC:DD:EE:01"};},async tick(){}};
    const elements=new Map(),storage=new Map(),intervals=[],context=localeContext({ELinkProtocol:P,ELinkLocal:store,ELinkRenderer:{metadata:async(title,options)=>{const b=new Uint8Array(options.led_blink?157:156);b.set([166,127,1,5]);if(options.led_blink)b[156]=165;P.view(b).setUint32(152,P.crc32(b.subarray(0,152)),true);return b;},png:()=>"preview",noticeBattery:async()=>{throw Error("unexpected notice render");}},console,crypto,Uint8Array,Uint16Array,Uint32Array,DataView,Date:options.clock?class extends Date{static now(){return options.clock();}}:Date,Math,Set,Map,TextEncoder,Promise,Error,Number,Array,String,Object,location:{reload(){}},document:{visibilityState:"visible",addEventListener(type,fn){if(options.documentEvents)options.documentEvents[type]=fn;}},window:{isSecureContext:true,addEventListener(){}},navigator:{bluetooth:{requestDevice:async()=>device,getDevices:async()=>[device]},userActivation:{isActive:true}},sessionStorage:{getItem:()=>null,setItem(){},removeItem(){}},localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},setInterval(fn){intervals.push(fn);},setTimeout(fn,ms){if(ms<=1000)queueMicrotask(fn);return 0;},clearTimeout(){},pending:()=>false,refresh:async()=>{},selectDevice(){},message(){},confirmAction:async()=>options.confirmRebind!==false,state:{jobs:[]},targets:new Set(),$:id=>{if(!elements.has(id))elements.set(id,{value:"",disabled:false,textContent:""});return elements.get(id);}});
    if(options.fireConnectTimeout)context.setTimeout=(fn,ms)=>{if(ms<=1000||ms===20000)queueMicrotask(fn);return 0;};
    const pendingTimers=new Map(),timers=context.setTimeout;let timerId=0;
    context.setTimeout=(fn,ms)=>(ms===2000||ms===4000)?(queueMicrotask(fn),0):ms>2000&&!options.fireConnectTimeout?(pendingTimers.set(++timerId,{fn,ms}),timerId):timers(fn,ms);
    context.clearTimeout=id=>pendingTimers.delete(id);
    // Pre-1.5.63 OTA fixtures use the separate legacy client. All other cases use the main client.
    const client=options.legacyOTA?path.join(root,"v1"):root;
    vm.runInContext(fs.readFileSync(path.join(client,"ota.js"),"utf8"),context);vm.runInContext(fs.readFileSync(path.join(client,"browser-ble.js"),"utf8"),context);
    const actualAddress=options.freshTab?"web-"+(await P.sha256(new TextEncoder().encode(device.id))).slice(0,32):await vm.runInContext('ELinkBLE.connect("",{allowChooser:true})',context);
    if(options.freshTab)device.gatt.disconnect();
    return {context,actualAddress,model,commands,slots,jobs,updates,values,store,storage,device,pixels,album,intervals,commitCount:()=>commitCount,expire(ms){for(const [id,t] of pendingTimers)if(t.ms<=ms){pendingTimers.delete(id);t.fn();}},async execute(action,payload={}){const j={id:String(jobs.length),address:actualAddress,action,payload,status:"running",committed:false};jobs.push(j);context.nextJob=j;return {job:j,promise:vm.runInContext("ELinkBLE.execute(nextJob)",context)};}};
}
test("publish sends exact native bytes, checks offsets/checksum and generation",async()=>{
    const h=await harness();h.model.window=30;const {job,promise}=await h.execute("publish",{kind:"image",frame:P.bytes64(frame),sha256:await P.sha256(frame)}),receipt=await promise;
    assert.equal(receipt.result,"busy_completed");assert.equal(receipt.generation_after,10);assert.equal(receipt.bytes,8000);assert.equal(h.commitCount(),1);assert.equal(job.committed,true);
    const sent=Buffer.concat(h.commands.filter(c=>c[0]===0x96).map(c=>Buffer.from(c.subarray(3))));assert.deepEqual(sent,Buffer.from(frame));assert.equal(h.commands.find(c=>c[0]===0x99)[3],0);
});
test("wrong receive offset stops before committing",async()=>{const h=await harness({badPosition:true}),{job,promise}=await h.execute("publish",{kind:"image",frame:P.bytes64(frame),sha256:await P.sha256(frame)});await assert.rejects(promise,/接收位置/);assert.equal(h.commitCount(),0);assert.equal(job.committed,false);});

test("GATT DOMException retains command context without assigning its read-only message",async()=>{
    const cause=new DOMException("GATT operation failed for unknown reason.","NetworkError");
    const h=await harness({beforeWrite:async b=>{if(b[0]===0x95)throw cause;}}),r=await h.execute("publish",{kind:"image",frame:P.bytes64(frame),sha256:await P.sha256(frame)});
    await assert.rejects(r.promise,e=>{assert.match(e.message,/蓝牙写入 95.*GATT operation failed/);assert.equal(e.name,"NetworkError");assert.equal(e.cause,cause);assert.equal(e.connection,true);return true;});
    assert.equal(h.commitCount(),0);
});
test("disconnect after accepted commit remains uncertain and cannot be auto-replayed",async()=>{const h=await harness({disconnectCommit:true}),{job,promise}=await h.execute("publish",{kind:"image",frame:P.bytes64(frame),sha256:await P.sha256(frame)});await assert.rejects(promise,/disconnected/);assert.equal(job.committed,true);assert.equal(job.status,"awaiting_display");assert.equal(h.commitCount(),1);assert.equal(h.commands.filter(c=>c[0]===0x97).length,1);});
test("page selection waits for the matching display generation",async()=>{const h=await harness(),{promise}=await h.execute("calendar",{}),receipt=await promise;assert.equal(receipt.display_mode,3);assert.equal(receipt.display_generation,10);assert.equal(receipt.result,"busy_completed");});
test("API selection stops rotation, enters the dedicated page and releases Bluetooth for the EXE",async()=>{
    const h=await harness({apiPage:true,album:true});
    const saved=await h.execute("album",await albumPayload(1));
    await saved.promise;
    const start=h.commands.length;
    const receipt=await (await h.execute("api")).promise;
    assert.equal(receipt.display_mode,34);
    assert.equal(receipt.result,"api_ready");
    assert.equal(h.album.enabled,false);
    assert.equal(h.device.gatt.connected,false);
    h.device.ongattserverdisconnected();
    await vm.runInContext("portableRecover()",h.context);
    assert.equal(h.device.gatt.connected,false);
    const writes=h.commands.slice(start);
    assert.ok(writes.some(b=>b[0]===0x9c&&b[1]===12));
    assert.ok(writes.every(b=>![0x95,0x96,0x97,0xb0,0xb9].includes(b[0])));
});
test("reselecting API keeps the last push and an unsupported screen receives no page change",async()=>{
    const h=await harness({apiPage:true});h.model.page=34;
    const receipt=await (await h.execute("api")).promise;
    assert.equal(receipt.display_generation,9);
    assert.equal(h.commands.some(b=>b[0]===0x9c),false);
    const old=await harness({album:true});
    await assert.rejects((await old.execute("api")).promise,/1\.5\.32/);
    assert.ok(old.commands.every(b=>b[0]!==0x9c&&b[0]!==0xbd));
});
test("reminder verifies every Flash pixel and metadata before reporting offline readiness",async()=>{
    const h=await harness();h.storage.set("elink-strict-pixels","1");const payload={operation:"install",token:87654,due:1900000000,title:"Reminder",options:{repeat_mask:127,check_minutes:1,duration_minutes:5,utc_offset:0},frame:P.bytes64(frame),sha256:await P.sha256(frame)},r=await h.execute("reminder",payload),receipt=await r.promise;
    assert.equal(receipt.result,"reminder_flash_verified");assert.equal(receipt.slot_state,254);assert.equal(receipt.offline,true);assert.deepEqual(h.slots[0].frame,frame);assert.equal(h.commands.filter(c=>c[0]===0xb7).length,63);assert.equal(h.commands.filter(c=>c[0]===0xba).length,2);
    const again=await h.execute("reminder",payload);await again.promise;assert.equal(h.commands.filter(c=>c[0]===0xb0).length,1,"idempotent recheck does not rewrite an armed slot");
});
test("corrupt Flash readback never activates the reminder",async()=>{const h=await harness({corruptReadback:true});h.storage.set("elink-strict-pixels","1");const r=await h.execute("reminder",{operation:"install",token:123,due:1900000000,title:"Reminder",options:{},frame:P.bytes64(frame),sha256:await P.sha256(frame)});await assert.rejects(r.promise,/读回失败/);assert.equal(h.commands.filter(c=>c[0]===0xb2).length,0);assert.equal(r.job.committed,false);});

test("cross-origin migration rebinds only the explicitly chosen matching screen",async()=>{
    const h=await harness(),old="web-"+"ab".repeat(16);h.store.device=()=>({name:h.device.name,settings:P.settings()});h.context.oldAddress=old;
    assert.equal(await vm.runInContext('ELinkBLE.connect(oldAddress,{allowChooser:true})',h.context),old);assert.equal(h.storage.get("elink-device-"+old),h.device.id);
    assert.equal(await vm.runInContext('ELinkBLE.connect(oldAddress,{restore:true})',h.context),old,"remembered association reconnects without another prompt");
});
test("migration rejects a different screen or declined association",async()=>{
    const h=await harness();h.store.device=()=>({name:"ELINK-BWR-OTHER",settings:P.settings()});h.context.oldAddress="web-"+"cd".repeat(16);
    await assert.rejects(vm.runInContext('ELinkBLE.connect(oldAddress,{allowChooser:true})',h.context),/不是当前屏幕/);
    const declined=await harness({confirmRebind:false});declined.store.device=()=>({name:declined.device.name,settings:P.settings()});declined.context.oldAddress=h.context.oldAddress;
    await assert.rejects(vm.runInContext('ELinkBLE.connect(oldAddress,{allowChooser:true})',declined.context),/不是当前屏幕/);
});

test("choosing a screen switches to it and reads its status without another picker or card click",async()=>{
    const h=await harness(),old=vm.runInContext('portable.address',h.context),registered=[];
    const other={id:"second-screen",name:"ELINK-BWR-EE0002",gatt:{connected:false,disconnect(){this.connected=false;},async connect(){this.connected=true;return this;},getPrimaryService:h.device.gatt.getPrimaryService}};
    let prompts=0;h.context.navigator.bluetooth={requestDevice:async()=>{prompts++;return other;}};h.context.targets.add(old);h.context.perform=async(button,fn)=>fn();
    h.store.summary=()=>({jobs:[],devices:registered});
    h.store.api=async(path,b)=>{registered.push({path,...b});return {address:b.address};};let selected;h.context.selectDevice=a=>selected=a;
    await vm.runInContext('$("scan").onclick()',h.context);const next=selected;
    assert.notEqual(next,old);assert.equal(registered.length,1);assert.equal(registered[0].address,next);
    assert.equal(prompts,1);assert.equal(h.device.gatt.connected,false);assert.equal(other.gatt.connected,true);
    assert.equal(vm.runInContext('portable.address',h.context),next);assert.equal(h.values.get(next).protocol,1);
    assert.ok(h.commands.some(b=>b[0]===0x93));assert.equal(h.jobs.length,0);
});

test("a failed picker connection exposes the service error on the selected card and allows retry",async()=>{
    const h=await harness({freshTab:true}),c=h.context;
    let prompts=0,selected;
    c.navigator.bluetooth={requestDevice:async()=>{prompts++;return h.device;}};
    c.perform=async(button,fn)=>fn();c.selectDevice=address=>selected=address;
    const service=h.device.gatt.getPrimaryService;
    h.device.gatt.getPrimaryService=async()=>{throw Error("service unavailable");};
    await assert.rejects(vm.runInContext('$("scan").onclick()',c),/service unavailable/);
    assert.equal(selected,h.actualAddress);
    assert.equal(vm.runInContext('portable.attempt.address',c),selected);
    assert.equal(vm.runInContext('portable.attempt.error',c),"service unavailable");
    assert.equal(h.device.gatt.connected,false);
    h.device.gatt.getPrimaryService=service;c.addr=selected;
    await vm.runInContext('connectScreen(addr)',c);
    assert.equal(prompts,1);assert.equal(vm.runInContext('portable.attempt.error',c),"");
    assert.equal(h.device.gatt.connected,true);
});

test("cancelled or busy search and a mismatched card preserve the current connection",async()=>{
    const h=await harness(),old=vm.runInContext('portable.address',h.context);h.context.oldAddress="web-"+"ef".repeat(16);h.store.device=()=>({name:h.device.name,settings:P.settings()});
    h.context.navigator.bluetooth.requestDevice=async()=>{throw Error("chooser cancelled");};await assert.rejects(vm.runInContext('ELinkBLE.discover()',h.context),/cancelled/);assert.equal(h.device.gatt.connected,true);
    const base=h.store.summary;h.store.summary=()=>({...base(),operation:{busy:true}});await assert.rejects(vm.runInContext('ELinkBLE.discover()',h.context),/尚未完成/);h.store.summary=base;
    h.context.navigator.bluetooth.requestDevice=async()=>({id:"wrong-device",name:"ELINK-BWR-EE0002",gatt:{connected:false}});
    await assert.rejects(vm.runInContext('ELinkBLE.connect(oldAddress,{allowChooser:true})',h.context),/选择的不是当前屏幕/);assert.equal(h.device.gatt.connected,true);assert.equal(vm.runInContext('portable.address',h.context),old);assert.equal(h.commands.length,0);
});

test("searching an associated screen reuses its imported identity instead of adding a duplicate",async()=>{
    const h=await harness(),old="web-"+"ab".repeat(16);h.storage.set("elink-device-"+old,h.device.id);h.store.summary=()=>({devices:[{address:old,name:h.device.name}],jobs:[]});let registered;
    h.store.api=async(path,b)=>registered=b;assert.equal(await vm.runInContext('ELinkBLE.discover()',h.context),old);assert.equal(registered.address,old);assert.equal(h.device.gatt.connected,true);assert.equal(h.commands.length,0);
});

test("only the card requests permission, then actions reuse the screen after a dropped link",async()=>{
    const h=await harness({freshTab:true,om:true}),c=h.context;
    c.addr="web-4523c192e55961ff138fb24e47c399d9";
    h.store.device=()=>({name:h.device.name,settings:P.settings()});
    let prompts=0;
    c.navigator.bluetooth={requestDevice:async()=>{prompts++;return h.device;}};
    c.selectDevice=addr=>c.targets.add(addr);
    const run=code=>vm.runInContext(code,c);
    await assert.rejects(run("ensurePortable(addr)"),/卡片点击连接/);
    assert.equal(prompts,0);
    await run("connectScreen(addr)");
    assert.equal(prompts,1);
    assert.ok(c.targets.has(c.addr));
    assert.equal(h.storage.get("elink-device-"+c.addr),h.device.id);
    for(const action of ["probe","default","settings"]){
        h.device.gatt.disconnect();
        h.device.ongattserverdisconnected();
        await run("ensurePortable(addr)");
        c.job={id:action,address:c.addr,action,status:"running",payload:{}};
        await run("ELinkBLE.execute(job)");
        assert.equal(prompts,1,action);
    }
    await assert.rejects(run('ensurePortable("web-"+"ef".repeat(16))'),/卡片点击连接/);
    assert.equal(prompts,1);
    assert.equal(run("portable.address"),c.addr);
});

test("retry after initial GATT service discovery fails reuses the authorized handle",async()=>{
    const h=await harness({freshTab:true}),c=h.context;let prompts=0;
    c.addr=h.actualAddress;
    c.navigator.bluetooth={requestDevice:async()=>{prompts++;return h.device;}};
    const service=h.device.gatt.getPrimaryService;
    h.device.gatt.getPrimaryService=async()=>{throw Error("service unavailable");};
    await assert.rejects(vm.runInContext("connectScreen(addr)",c),/service unavailable/);
    h.device.gatt.getPrimaryService=service;
    await vm.runInContext("connectScreen(addr)",c);
    assert.equal(prompts,1);
    assert.equal(h.device.gatt.connected,true);
});

test("an unreadable first status retains a live connection and selects its card",async()=>{
    const h=await harness({freshTab:true,beforeRead:async()=>{throw Error("status unavailable");}}),c=h.context;
    c.addr=h.actualAddress;
    c.selectDevice=addr=>c.targets.add(addr);
    await vm.runInContext("connectScreen(addr)",c);
    assert.ok(c.targets.has(c.addr));
    assert.equal(h.device.gatt.connected,true);
    assert.match(c.$("portable-status").textContent,/status unavailable/);
});

test("restoring an authorized screen after reload selects it only if selection is empty",async()=>{
    for(const selection of [[],["another-screen"]]){
        const h=await harness({freshTab:true}),c=h.context;
        const addr="web-4523c192e55961ff138fb24e47c399d9";
        h.storage.set("elink-last-address",addr);
        h.storage.set("elink-device-"+addr,h.device.id);
        for(const item of selection)c.targets.add(item);
        c.selectDevice=id=>{c.targets.clear();c.targets.add(id);};
        c.navigator.bluetooth.requestDevice=async()=>assert.fail("unexpected chooser");
        await vm.runInContext("portableRestore()",c);
        assert.deepEqual([...c.targets],selection.length?selection:[addr]);
        assert.equal(vm.runInContext("portable.address",c),addr);
    }
});
test("connection timeout stops retries and disconnects a late completion",async()=>{
    const h=await harness({fireConnectTimeout:true});let finish,calls=0;h.device.gatt.connected=false;h.device.gatt.connect=()=>{calls++;return new Promise(resolve=>finish=resolve);};
    await assert.rejects(vm.runInContext('ELinkBLE.connect("",{allowChooser:true})',h.context),/超时/);assert.equal(calls,1);
    h.device.gatt.connected=true;finish(h.device.gatt);await Promise.resolve();assert.equal(h.device.gatt.connected,false);
});

test("card rescans the same screen after repeated Windows connection errors and keeps the record on cancellation",async()=>{
    const h=await harness({freshTab:true,om:true}),c=h.context;
    c.addr=h.actualAddress;
    h.store.device=()=>({name:h.device.name,settings:P.settings()});
    const failure=new DOMException("Connection Error: Connection attempt failed.","NetworkError");
    const stale=h.device;
    const nearby={id:stale.id,name:"ELINK-BWR-Office1234",gatt:{...stale.gatt}};
    let calls=0,pickers=0;
    stale.gatt.connect=async()=>{calls++;throw failure;};
    c.navigator.bluetooth.requestDevice=async options=>{
        pickers++;
        assert.deepEqual(Array.from(options.filters,f=>f.namePrefix),["ELINK-BWR"]);
        if(pickers===1)throw new DOMException("User cancelled","NotFoundError");
        return nearby;
    };
    const run=()=>vm.runInContext("connectScreen(addr)",c);
    await assert.rejects(run(),/Connection attempt failed/);
    assert.equal(calls,4);
    assert.equal(pickers,0);
    await assert.rejects(run(),/cancelled/);
    assert.equal(h.storage.get("elink-device-"+c.addr),stale.id);
    await run();
    assert.equal(calls,4);
    assert.equal(pickers,2);
    assert.equal(vm.runInContext("portable.device",c),nearby);
    assert.equal(vm.runInContext("portable.address",c),c.addr);
    assert.equal(h.values.get(c.addr).protocol,1);
});

test("a link lost during the first status read keeps auto-reconnect instead of the picker dead end",async()=>{
    let dropped=false,pickers=0;
    const h=await harness({freshTab:true,om:true,beforeRead:()=>{
        if(!dropped){dropped=true;h.device.gatt.connected=false;h.device.ongattserverdisconnected?.();throw new DOMException("GATT Server is disconnected.","NetworkError");}
    }}),c=h.context;
    c.addr=h.actualAddress;
    h.store.device=()=>({name:h.device.name,settings:P.settings()});
    c.navigator.bluetooth.requestDevice=()=>{pickers++;throw Error("unexpected chooser");};
    await vm.runInContext("connectScreen(addr)",c);
    assert.equal(dropped,true);
    assert.equal(pickers,0);
    assert.equal(vm.runInContext("ELinkBLE.needsRescan(addr)",c),false);
    assert.equal(vm.runInContext("portable.reconnect",c),true);
    assert.equal(vm.runInContext("portable.session",c),"");
    assert.match(c.$("portable-status").textContent,/屏幕失联 · 等待自动重连/);
    await vm.runInContext("portableRecover()",c);
    assert.equal(pickers,0);
    assert.equal(h.device.gatt.connected,true);
    assert.equal(vm.runInContext("portable.session",c),h.device.id);
    assert.match(c.$("portable-status").textContent,/已连接/);
});

test("a late timed-out connect cannot disconnect a second attempt that is discovering services",async()=>{
    const h=await harness({freshTab:true}),c=h.context;
    c.addr=h.actualAddress;
    let finishOld,started,discovering,releaseService;
    const oldStarted=new Promise(resolve=>started=resolve);
    const newDiscovery=new Promise(resolve=>discovering=resolve);
    const gatt=h.device.gatt,service=gatt.getPrimaryService;
    gatt.connect=()=>new Promise(resolve=>{finishOld=resolve;started();});
    const first=vm.runInContext("connectScreen(addr)",c);
    await oldStarted;
    h.expire(20000);
    await assert.rejects(first,/超时/);
    gatt.connect=async()=>{gatt.connected=true;return gatt;};
    gatt.getPrimaryService=async id=>{
        await new Promise(resolve=>{releaseService=resolve;discovering();});
        return service(id);
    };
    const second=vm.runInContext("connectScreen(addr)",c);
    await newDiscovery;
    finishOld(gatt);
    await new Promise(setImmediate);
    assert.equal(gatt.connected,true);
    releaseService();
    await second;
    assert.equal(vm.runInContext("portable.session",c),h.device.id);
});

test("a dropped link during service discovery is retried before reading the card status",async()=>{
    const h=await harness({freshTab:true,om:true}),c=h.context;
    c.addr=h.actualAddress;
    const service=h.device.gatt.getPrimaryService;
    let calls=0,disconnects=0;
    h.device.gatt.disconnect=function(){disconnects++;this.connected=false;};
    h.device.gatt.getPrimaryService=async id=>{
        if(++calls===1)throw new DOMException("GATT Server is disconnected.","NetworkError");
        return service(id);
    };
    c.navigator.bluetooth.requestDevice=()=>assert.fail("unexpected chooser");
    await vm.runInContext("connectScreen(addr)",c);
    assert.equal(calls,2);
    assert.equal(disconnects,1);
    assert.equal(h.values.get(c.addr).protocol,1);
});

test("a background GATT failure never opens a picker and a permission denial is not retried",async()=>{
    const h=await harness({freshTab:true}),c=h.context;
    c.addr=h.actualAddress;
    c.navigator.bluetooth.requestDevice=()=>assert.fail("unexpected chooser");
    const locks=[];
    c.operationLocks=()=>locks.push(vm.runInContext("!!portable.connecting",c));
    let calls=0;
    h.device.gatt.connect=async()=>{calls++;throw new DOMException("Connection attempt failed","NetworkError");};
    await assert.rejects(vm.runInContext("ensurePortable(addr,{restore:true})",c),/Connection attempt failed/);
    await assert.rejects(vm.runInContext("ensurePortable(addr,{restore:true})",c),/Connection attempt failed/);
    assert.equal(calls,2);
    assert.deepEqual(locks,[true,false,true,false]);
    const fresh=await harness({freshTab:true});
    fresh.context.addr=fresh.actualAddress;
    let denied=0;
    fresh.device.gatt.connect=async()=>{denied++;throw new DOMException("Access denied","SecurityError");};
    await assert.rejects(vm.runInContext("connectScreen(addr)",fresh.context),/Access denied/);
    assert.equal(denied,1);
});

test("an unexpected loss reconnects the foreground tab without a probe or chooser",async()=>{
    const h=await harness();let connects=0;const before=h.commands.length;
    h.device.gatt.connect=async()=>{connects++;h.device.gatt.connected=true;return h.device.gatt;};
    h.context.navigator.bluetooth.requestDevice=async()=>{throw Error("Unexpected chooser during idle recovery");};
    h.context.document.visibilityState="hidden";
    h.device.gatt.connected=false;h.device.ongattserverdisconnected();await vm.runInContext("portableRecover()",h.context);
    assert.equal(connects,0);
    h.context.document.visibilityState="visible";
    await vm.runInContext("portableRecover()",h.context);
    assert.equal(connects,1);assert.equal(h.device.gatt.connected,true);assert.equal(vm.runInContext("portable.session",h.context),h.device.id);
    assert.equal(h.commands.length,before);assert.equal(h.jobs.length,0);
    await vm.runInContext("ensurePortable(portable.address)",h.context);assert.equal(connects,1);
});

test("one idle recovery cycle is bounded, while queued work can retry after the delay",async()=>{
    let clock=1000;
    const h=await harness({clock:()=>clock});let attempts=0;
    h.device.gatt.connected=false;h.device.ongattserverdisconnected();
    h.device.gatt.connect=async()=>{attempts++;throw Error("unreachable");};
    for(const [attempt,delay] of [[1,2000],[2,4000],[3,8000],[4,15000]]){
        await vm.runInContext("portableRecover()",h.context);assert.equal(attempts,attempt);
        await vm.runInContext("portableRecover()",h.context);assert.equal(attempts,attempt);
        clock+=delay;
    }
    await vm.runInContext("portableRecover()",h.context);assert.equal(attempts,4);
    vm.runInContext('state.jobs=[{address:portable.address,status:"waiting"}]',h.context);
    await vm.runInContext("portableRecover()",h.context);assert.equal(attempts,5);
});

test("intentional releases never trigger foreground idle recovery",async()=>{
    for(const expression of ['ELinkBLE.stop(true)','ELinkBLE.stop(false,"Tab handoff")']){
        const h=await harness();
        await vm.runInContext(expression,h.context);
        h.device.ongattserverdisconnected();
        await vm.runInContext("portableRecover()",h.context);
        assert.equal(h.device.gatt.connected,false);
    }
});

test("a delayed disconnect event cannot invalidate an already restored GATT session",async()=>{
    const h=await harness();h.device.ongattserverdisconnected();
    assert.equal(vm.runInContext("portable.session",h.context),h.device.id);
    const probe=await h.execute("probe");assert.equal((await probe.promise).result,"pixel_readback_verified");
});

test("the normal worker disconnects after three idle minutes and reconnects for the next task",async()=>{
    let clock=1000;const h=await harness({clock:()=>clock});
    clock+=179999;
    await h.intervals[0]();
    assert.equal(h.device.gatt.connected,true);
    clock++;
    await h.intervals[0]();
    assert.equal(h.device.gatt.connected,false);
    h.device.ongattserverdisconnected();
    await vm.runInContext("portableRecover()",h.context);
    assert.equal(h.device.gatt.connected,false);
    h.device.gatt.connect=async()=>{h.device.gatt.connected=true;return h.device.gatt;};
    vm.runInContext('state.jobs=[{address:portable.address,status:"queued"}]',h.context);
    await vm.runInContext("portableRecover()",h.context);
    assert.equal(h.device.gatt.connected,true);
    assert.equal(h.commands.length,0);
});

test("queued and active tasks protect the connection and task completion resets the idle timer",async()=>{
    let clock=1000,finish,start;
    const started=new Promise(resolve=>start=resolve);
    const blocked=new Promise(resolve=>finish=resolve);
    const h=await harness({clock:()=>clock,beforeRead:()=>{start();return blocked;}});
    h.jobs.push({status:"queued"});
    clock+=180000;
    await h.intervals[0]();
    assert.equal(h.device.gatt.connected,true);
    h.jobs.pop();

    const {job,promise}=await h.execute("probe");
    await started;
    clock+=180000;
    await h.intervals[0]();
    assert.equal(h.device.gatt.connected,true);
    finish();
    await promise;
    job.status="succeeded";
    clock+=179999;
    await h.intervals[0]();
    assert.equal(h.device.gatt.connected,true);
    clock++;
    await h.intervals[0]();
    assert.equal(h.device.gatt.connected,false);
});

test("sync and settings wait for BUSY to finish instead of reporting early completion",async()=>{
    for(const action of ["sync","settings"]){const h=await harness({busyAfterSync:4});if(action==="settings")h.model.time=0;
        const {job,promise}=await h.execute(action,action==="settings"?P.settings():{});await promise;
        assert.equal(h.model.busyReads,0);assert.equal(job.progress,95);assert.equal(job.committed,true);assert.equal(h.values.values().next().value.busy,false);
    }
});

test("an immediate post-sync device error keeps the submitted result uncertain",async()=>{
    const h=await harness({syncError:4}),{job,promise}=await h.execute("sync");await assert.rejects(promise,/设备报错/);assert.equal(job.committed,true);assert.equal(job.status,"awaiting_display");
});

async function albumPayload(count=7,mode="image"){return {mode,auto_rotate:true,interval_minutes:1440,items:await Promise.all(Array.from({length:count},async(_,i)=>{const b=frame.slice();b[0]=i;return {template_id:String(i),frame:P.bytes64(b),sha256:await P.sha256(b),photo_x:i*10};}))};}
function pauseTransport(kind){
    let reached,release,used=false;const entered=new Promise(r=>reached=r),hold=new Promise(r=>release=r);
    return {entered,release,beforeWrite(b,a){if(!used&&((kind==="begin"&&b[0]===0xbd&&b[1]===1)||(kind==="status"&&a.writing&&b[0]===0x93)||(kind==="pixel"&&b[0]===0x96))){used=true;reached();return hold;}},beforeRead(a){if(!used&&kind==="read"&&a.writing){used=true;reached();return hold;}}};
}
test("seven-calendar preparation permits a slow initialization acknowledgement and status response",async()=>{
    for(const kind of ["begin","status","read"]){
        const pause=pauseTransport(kind),h=await harness({album:true,...pause}),run=await h.execute("album",await albumPayload(7,"calendar"));let failure;
        const result=run.promise.catch(e=>{failure=e;});await pause.entered;h.expire(9000);await new Promise(setImmediate);
        assert.equal(failure,undefined,kind+": initialization must not use the 8-second pixel deadline");assert.equal(h.device.gatt.connected,true);
        pause.release();const receipt=await result;assert.equal(receipt.album.count,7);assert.equal(h.model.page,8);assert.equal(h.commitCount(),1);
    }
});
test("a stuck album initialization stops at its longer deadline and cannot be automatically replayed",async()=>{
    const pause=pauseTransport("begin"),h=await harness({album:true,...pause}),run=await h.execute("album",await albumPayload(7,"calendar")),error=run.promise.catch(e=>e);
    await pause.entered;h.expire(30000);const e=await error;
    assert.match(e.message,/BD01.*超时/);assert.equal(e.timeout,true);assert.equal(run.job.committed,true);assert.equal(h.device.gatt.connected,false);
    assert.equal(h.commands.filter(b=>b[0]===0xbd&&b[1]===1).length,1);assert.equal(h.commands.filter(b=>b[0]===0xbd&&b[1]===3).length,0);
    pause.release();await new Promise(setImmediate);assert.equal(h.device.gatt.connected,false);
    assert.equal(h.commands.filter(b=>b[0]===0xbd&&b[1]===1).length,1);
});
test("ordinary pixel writes keep the short deadline after gallery preparation",async()=>{
    const pause=pauseTransport("pixel"),h=await harness({album:true,...pause}),run=await h.execute("album",await albumPayload(7,"calendar")),error=run.promise.catch(e=>e);
    await pause.entered;h.expire(10000);const e=await error;assert.match(e.message,/蓝牙写入.*超时/);assert.equal(h.device.gatt.connected,false);
    assert.equal(h.commitCount(),0);pause.release();await new Promise(setImmediate);
});

test("display commits can wait beyond eight seconds without disconnecting or replaying",async()=>{
    let reached,release;const entered=new Promise(r=>reached=r),hold=new Promise(r=>release=r);
    const h=await harness({album:true,beforeWrite(b){if(b[0]===0xbd&&b[1]===3){reached();return hold;}}}),run=await h.execute("album",await albumPayload(1));let failure;
    const result=run.promise.catch(e=>{failure=e;});await entered;h.expire(9000);await new Promise(setImmediate);
    assert.equal(failure,undefined);assert.equal(h.device.gatt.connected,true);release();await result;
    assert.equal(h.commands.filter(b=>b[0]===0xbd&&b[1]===3).length,1);
});

test("seven-image playlist keeps every Flash check but a fresh probe reads only inventory and current display",async()=>{
    const h=await harness({album:true}),p=await albumPayload(),{promise}=await h.execute("album",p),receipt=await promise;
    assert.equal(receipt.offline,true);assert.equal(receipt.album.count,7);assert.equal(receipt.album.interval_minutes,1440);assert.equal(h.commands.filter(b=>b[0]===0xbd&&b[1]===2).length,224);
    assert.equal(h.commands.filter(b=>b[0]===0x97).length,0);assert.equal(h.commitCount(),1);
    assert.equal(h.commands.filter(b=>b[0]===0xbd&&b[1]===6).length,120);
    assert.ok(h.commands.findIndex(b=>b[0]===0xbd&&b[1]===6&&b[2]===119)<h.commands.findIndex(b=>b[0]===0xbd&&b[1]===1));
    const before=h.commands.length,again=await h.execute("album",p),reused=await again.promise;assert.equal(reused.transmitted_image_bytes,0);assert.equal(h.commands.slice(before).filter(b=>b[0]===0x96||b[0]===0xbd&&b[1]===6).length,0);
    const boundary=h.commands.length,probe=await h.execute("probe"),read=await probe.promise;assert.equal(read.album.count,7);assert.equal(read.album.editable,false);assert.equal(h.store.restored.length,0);assert.equal(h.commands.slice(boundary).filter(b=>b[0]===0xbd&&b[1]===5).length,0);assert.equal(h.commands.slice(boundary).filter(b=>b[0]===0x9a).length,64);
    assert.equal(read.result,"pixel_readback_verified");assert.ok(probe.job.payload.display_png);
});

test("unsupported or mismatched first-use checks stop before any gallery initialization",async()=>{
    for(const options of [{preflightUnsupported:true},{badPreflight:true}]){
        const h=await harness({album:true,...options}),run=await h.execute("album",await albumPayload(7,"calendar"));
        await assert.rejects(run.promise,/1\.5\.13|检查进度/);assert.equal(h.commands.filter(b=>b[0]===0xbd&&[1,2,3].includes(b[1])).length,0);assert.equal(run.job.committed,false);
    }
});
test("calendar album and single photo calendar use the native date commit without an extra refresh",async()=>{
    const h=await harness({album:true}),p=await albumPayload(2,"calendar"),run=await h.execute("album",p);await run.promise;assert.equal(h.model.page,8);
    const sequence=h.album.sequence,calibrate=await h.execute("sync");await calibrate.promise;assert.equal(h.model.page,8);assert.equal(h.album.running,true);assert.equal(h.album.sequence,sequence+1);assert.equal(h.album.frames.length,2);
    const f=P.photoFrame(frame,38),single=await h.execute("photo_calendar",{kind:"image",frame:P.bytes64(f),sha256:await P.sha256(f)});await single.promise;
    assert.equal(h.album.enabled,false);assert.equal(h.model.page,6);assert.equal(h.commands.filter(b=>b[0]===0x97).length,0);assert.equal(h.commands.filter(b=>b[0]===0x9c&&b[1]===3).length,1);
});
test("a stale status reply during capability discovery cannot disable either photo calendar",async()=>{
    const pixels=P.photoFrame(frame,38);
    for(const [language,mode] of [["zh-CN",6],["en",18]]){
        const h=await harness({album:true,calendarEnglish:true,staleCapabilities:1});
        const j=await h.execute("photo_calendar",{calendar_language:language,kind:"image",frame:P.bytes64(pixels),sha256:await P.sha256(pixels)});
        await j.promise;
        assert.equal(h.model.page,mode);
        assert.equal(h.commands.filter(b=>b[0]===0x9d).length,2);
    }
    const missing=await harness({album:true,calendarEnglish:true,staleCapabilities:3});
    const j=await missing.execute("probe");
    await assert.rejects(j.promise,/显示能力返回无效/);
    assert.ok(missing.commands.every(b=>[0x93,0x9d].includes(b[0])));
});
test("failed Flash step or corrupt retrieved data is never reported as a saved editable album",async()=>{
    const bad=await harness({album:true,badAlbumStep:true}),r=await bad.execute("album",await albumPayload(1));await assert.rejects(r.promise,/Flash step failed/);assert.equal(bad.commands.filter(b=>b[0]===0xbd&&b[1]===3).length,0);
    const h=await harness({album:true,corruptAlbumReadback:true}),save=await h.execute("album",await albumPayload(1));await save.promise;const read=await h.execute("album_read",{index:0,sequence:h.album.sequence,crc32:P.crc32(h.album.frames[0])});await assert.rejects(read.promise,/CRC32/);assert.equal(h.store.restored.length,0);
});
test("lost album commit acknowledgement reconnects and verifies using reads without resubmitting",async()=>{
    const h=await harness({album:true,disconnectAlbumCommit:true}),run=await h.execute("album",await albumPayload(1)),receipt=await run.promise;
    assert.equal(receipt.result,"album_flash_verified");assert.equal(receipt.recovered_after_disconnect,true);assert.equal(run.job.committed,true);assert.equal(h.commands.filter(b=>b[0]===0xbd&&b[1]===3).length,1);
    const commit=h.commands.findIndex(b=>b[0]===0xbd&&b[1]===3);assert.ok(h.commands.slice(commit+1).every(b=>b[0]===0x93||b[0]===0x9a||b[0]===0xbd&&b[1]===0));
});

test("saving defaults to rotation off even after recovering a lost commit acknowledgement",async()=>{
    for(const disconnectAlbumCommit of [false,true]){
        const h=await harness({album:true,disconnectAlbumCommit}),p=await albumPayload(2);delete p.auto_rotate;
        const run=await h.execute("album",p),receipt=await run.promise;
        assert.equal(receipt.album.count,2);assert.equal(receipt.album.enabled,false);assert.equal(receipt.album.running,false);assert.equal(h.model.page,7);assert.equal(h.commitCount(),1);
        assert.equal(h.commands.filter(b=>b[0]===0xbd&&b[1]===3).length,1);assert.equal(h.commands.filter(b=>b[0]===0xbd&&b[1]===4).length,1);
    }
});

test("album verification advances from received pixel bytes and never reports a corrupt display as saved",async()=>{
    const h=await harness({album:true,disconnectAlbumCommit:true});h.storage.set("elink-strict-pixels","1");const run=await h.execute("album",await albumPayload(1));await run.promise;
    const read=h.updates.filter(u=>u.phase?.startsWith("正在核对首张画面"));assert.deepEqual(read.map(u=>Number(u.phase.match(/(\d+)\/8000/)[1])),[1024,2048,3072,4000,5024,6048,7072,8000]);assert.equal(read[7].progress,97);
    assert.ok(h.updates.some(u=>u.phase?.includes("确认保存结果（1/3）")));assert.ok(h.updates.every(u=>!u.phase?.includes("提交回执中断")));assert.equal(h.commands.filter(b=>b[0]===0xbd&&b[1]===3).length,1);
    const bad=await harness({album:true,corruptRAM:true});bad.storage.set("elink-strict-pixels","1");const save=await bad.execute("album",await albumPayload(1));await assert.rejects(save.promise,/首张像素读回不一致/);assert.equal(save.job.committed,true);assert.equal(bad.updates.some(u=>u.status==="succeeded"),false);
});

test("stalled recovery service and both characteristics have bounded retries without a second commit",{timeout:3000},async()=>{
    for(const stage of ["service","control","volts"]){
        const h=await harness({album:true,disconnectAlbumCommit:true}),base=h.device.gatt.getPrimaryService,entered=Array.from({length:3},()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};});let attempts=0;
        const stall=()=>{entered[attempts++].resolve();return new Promise(()=>{});};
        h.device.gatt.getPrimaryService=async(...args)=>{if(stage==="service")return stall();const service=await base(...args),get=service.getCharacteristic;service.getCharacteristic=id=>(id===(stage==="control"?P.control:P.volts))?stall():get(id);return service;};
        const run=await h.execute("album",await albumPayload(1)),result=run.promise.catch(e=>e);
        for(let i=0;i<3;i++){await entered[i].promise;await new Promise(setImmediate);h.expire(15000);}
        const error=await result;assert.equal(error.timeout,true);assert.match(error.message,/查找屏幕.*超时/);assert.equal(attempts,3);assert.equal(h.device.gatt.connected,false);assert.equal(run.job.committed,true);assert.equal(h.commands.filter(b=>b[0]===0xbd&&b[1]===3).length,1);
    }
});

test("one stalled service lookup can recover on the next read-only attempt",{timeout:3000},async()=>{
    const h=await harness({album:true,disconnectAlbumCommit:true}),base=h.device.gatt.getPrimaryService;let resolve,attempts=0;const entered=new Promise(r=>resolve=r);
    h.device.gatt.getPrimaryService=(...args)=>{if(++attempts===1){resolve();return new Promise(()=>{});}return base(...args);};
    const run=await h.execute("album",await albumPayload(1));await entered;await new Promise(setImmediate);h.expire(15000);const receipt=await run.promise;
    assert.equal(receipt.result,"album_flash_verified");assert.equal(receipt.recovered_after_disconnect,true);assert.equal(attempts,2);assert.ok(h.updates.some(u=>u.phase?.includes("确认保存结果（2/3）")));assert.equal(h.commands.filter(b=>b[0]===0xbd&&b[1]===3).length,1);
});

test("gallery checkpoints reduce queries while every ordered Flash step is still submitted",async()=>{
    const h=await harness({album:true}),run=await h.execute("album",await albumPayload());await run.promise;
    const from=h.commands.findIndex(b=>b[0]===0xbd&&b[1]===2),to=h.commands.findIndex(b=>b[0]===0xbd&&b[1]===3),saving=h.commands.slice(from,to);
    assert.equal(saving.filter(b=>b[0]===0xbd&&b[1]===2).length,224);
    assert.equal(saving.filter(b=>b[0]===0xbd&&b[1]===0).length,7);
    assert.equal(saving.filter((b,i)=>b[0]===0x93&&saving[i-1]?.[0]===0xbd&&saving[i-1]?.[1]===2).length,56);
});

test("reading one unknown slot transfers only that original and never writes a display or gallery",async()=>{
    const h=await harness({album:true}),save=await h.execute("album",await albumPayload());await save.promise;
    const before=h.commands.length,run=await h.execute("album_read",{index:5,sequence:h.album.sequence,crc32:P.crc32(h.album.frames[5])}),receipt=await run.promise,commands=h.commands.slice(before);
    assert.equal(receipt.result,"album_original_verified");assert.deepEqual(h.store.restored[5],h.album.frames[5]);assert.equal(commands.filter(b=>b[0]===0xbd&&b[1]===5).length,63);
    assert.ok(commands.every(b=>[0x93,0x9d].includes(b[0])||b[0]===0xbd&&(b[1]===0||b[1]===5&&b[2]===5)));
});

test("manual slot display preserves all stored images, stops rotation and reuses a cached original",async()=>{
    for(const mode of ["image","calendar"]){
        const h=await harness({album:true,cachedAlbum:true}),save=await h.execute("album",await albumPayload(7,mode));await save.promise;
        const originals=h.album.frames.map(f=>f.slice()),before=h.commands.length,index=4,run=await h.execute("album_show",{index,sequence:h.album.sequence,crc32:P.crc32(originals[index])}),receipt=await run.promise,commands=h.commands.slice(before);
        assert.equal(receipt.result,"album_slot_display_verified");assert.equal(receipt.album_slot,index);assert.equal(h.album.enabled,false);assert.equal(h.album.running,false);assert.deepEqual(h.album.frames,originals);
        assert.deepEqual(h.pixels,mode==="calendar"?P.photoFrame(originals[index],h.album.positions[index]):originals[index]);assert.equal(commands.filter(b=>b[0]===0xbd&&[1,2,3,5,6].includes(b[1])).length,0);
    }
});

test("a changed slot inventory is refused before reading an original or mutating the device",async()=>{
    const h=await harness({album:true}),save=await h.execute("album",await albumPayload(1));await save.promise;
    const before=h.commands.length,run=await h.execute("album_show",{index:0,sequence:h.album.sequence-1,crc32:P.crc32(h.album.frames[0])});await assert.rejects(run.promise,/图库已变化/);
    assert.ok(h.commands.slice(before).every(b=>[0x93,0x9d].includes(b[0])||b[0]===0xbd&&b[1]===0));assert.equal(run.job.committed,false);
});

test("read original always queries physical Flash even if the browser has a matching cached image",async()=>{
    const h=await harness({album:true,cachedAlbum:true}),save=await h.execute("album",await albumPayload(7));await save.promise;
    const before=h.commands.length,run=await h.execute("album_read",{index:4,sequence:h.album.sequence,crc32:P.crc32(h.album.frames[4])});await run.promise;
    assert.equal(h.commands.slice(before).filter(b=>b[0]===0xbd&&b[1]===5).length,63);assert.deepEqual(h.store.restored[4],h.album.frames[4]);
});
test("rotation-only settings preserve all seven images and send zero image or Flash-block writes",async()=>{
    for(const disconnect of [false,true]){
        const options={album:true},h=await harness(options),save=await h.execute("album",await albumPayload(7)),saved=await save.promise;
        options.disconnectAlbumCommit=disconnect;const originals=h.album.frames.map(f=>f.slice()),before=h.commands.length;
        const run=await h.execute("album_rotation",{sequence:h.album.sequence,expected_album:saved.album,auto_rotate:true,interval_minutes:60}),result=await run.promise,commands=h.commands.slice(before);
        assert.equal(result.result,"album_rotation_verified");assert.equal(result.transmitted_image_bytes,0);assert.equal(result.album.interval_minutes,60);assert.equal(result.album.enabled,true);assert.deepEqual(h.album.frames,originals);
        assert.equal(commands.filter(b=>b[0]===0x95||b[0]===0x96||b[0]===0xbd&&[1,2,5,6].includes(b[1])).length,0);assert.equal(commands.filter(b=>b[0]===0xbd&&b[1]===3).length,1);
        const stop=await h.execute("album_rotation",{sequence:h.album.sequence,expected_album:result.album,auto_rotate:false,interval_minutes:60}),stopped=await stop.promise;assert.equal(stopped.album.enabled,false);assert.deepEqual(h.album.frames,originals);
    }
});
test("stale rotation and stale or under-confirmed whole albums stop before any storage or display commit",async()=>{
    const h=await harness({album:true}),p=await albumPayload(7),save=await h.execute("album",p),saved=await save.promise;
    const before=h.commands.length,rotation=await h.execute("album_rotation",{sequence:h.album.sequence-1,expected_album:saved.album,auto_rotate:true,interval_minutes:60});await assert.rejects(rotation.promise,/图库已变化/);
    const changed=await albumPayload(7);changed.items.reverse();changed.expected_sequence=h.album.sequence;changed.max_image_writes=0;const run=await h.execute("album",changed);await assert.rejects(run.promise,/写图数量已变化/);
    assert.equal(h.commands.slice(before).filter(b=>b[0]===0x95||b[0]===0x96||b[0]===0xbd&&b[1]>0).length,0);
});

test("rotation acknowledgement loss has three bounded read-only reconnect attempts and never resubmits",async()=>{
    const options={album:true},h=await harness(options),save=await h.execute("album",await albumPayload(7)),saved=await save.promise;
    options.disconnectAlbumCommit=true;let attempts=0;h.device.gatt.connect=async()=>{attempts++;throw Error("unreachable");};
    const before=h.commands.length,run=await h.execute("album_rotation",{sequence:h.album.sequence,expected_album:saved.album,auto_rotate:true,interval_minutes:60});await assert.rejects(run.promise,/unreachable/);
    assert.equal(attempts,3);assert.equal(run.job.committed,true);assert.equal(h.commands.slice(before).filter(b=>b[0]===0xbd&&b[1]===3).length,1);
});
test("a commit that never reached the screen stays uncertain without automatic replay",async()=>{
    const h=await harness({album:true,disconnectBeforeAlbumCommit:true}),run=await h.execute("album",await albumPayload(1));await assert.rejects(run.promise,/配置不一致/);assert.equal(run.job.committed,true);assert.equal(h.commitCount(),0);assert.equal(h.commands.filter(b=>b[0]===0xbd&&b[1]===3).length,1);
});
test("gallery verification stops after three reconnect failures or a changed target, without replay",async()=>{
    const h=await harness({album:true,disconnectAlbumCommit:true});let attempts=0;h.device.gatt.connect=async()=>{attempts++;throw Error("unreachable");};const run=await h.execute("album",await albumPayload(1));
    await assert.rejects(run.promise,/unreachable/);assert.equal(attempts,3);assert.equal(h.commands.filter(b=>b[0]===0xbd&&b[1]===3).length,1);
    const changed=await harness({album:true,disconnectAlbumCommit:true});changed.device.gatt.connect=async()=>{changed.device.gatt.connected=true;vm.runInContext('portable.paused=true',changed.context);return changed.device.gatt;};const second=await changed.execute("album",await albumPayload(1));await assert.rejects(second.promise,/目标屏幕已变化/);assert.equal(changed.commands.filter(b=>b[0]===0xbd&&b[1]===3).length,1);
});
test("a changed framebuffer is never associated with old status",async()=>{
    const changed=await harness({changeDuringReadback:true}),probe=await changed.execute("probe"),receipt=await probe.promise;assert.equal(receipt.result,"pixel_readback_verified");assert.equal(receipt.generation_after,10);assert.ok(probe.job.payload.display_png);assert.equal(changed.commands.filter(b=>b[0]===0x9a).length,128);assert.ok(changed.commands.every(b=>[0x93,0x9d,0x9a,0xb4,0xbb].includes(b[0])));
});

test("clock BUSY during a reminder read waits and retries only the read command",async()=>{
    for(const code of [0xb4,0xbb]){
        const h=await harness({rejectBusyCommand:code,rejectBusyCount:1}),run=await h.execute("probe");
        const receipt=await run.promise;assert.equal(receipt.result,"pixel_readback_verified");
        assert.equal(h.commands.filter(b=>b[0]===code).length,9);assert.equal(h.commitCount(),0);
        assert.ok(h.commands.every(b=>[0x93,0x9d,0x9a,0xb4,0xbb].includes(b[0])));
    }
});

test("a stale BUSY rejection does not poison a later read-only probe",async()=>{
    const h=await harness();h.model.error=2;
    const run=await h.execute("probe"),receipt=await run.promise;
    assert.equal(receipt.result,"pixel_readback_verified");assert.equal(h.model.error,0);assert.equal(h.commitCount(),0);
});

test("calendar selection retries a confirmed BUSY rejection without duplicating an accepted view",async()=>{
    const h=await harness({rejectBusyCommand:0x9c,rejectBusyCount:1}),run=await h.execute("calendar");
    const receipt=await run.promise;assert.equal(receipt.display_mode,3);assert.equal(h.commitCount(),1);
    assert.equal(h.commands.filter(b=>b[0]===0x9c).length,2);
});

test("a genuinely invalid reminder response stays an error with command and byte context",async()=>{
    const h=await harness({invalidSlot:true}),run=await h.execute("probe");
    await assert.rejects(run.promise,/提醒存储返回无效.*B400.*24.*45524d31/i);
    assert.equal(h.commands.filter(b=>b[0]===0xb4).length,3);assert.equal(h.commitCount(),0);
});

test("a stale reply for another reminder slot is never accepted",async()=>{
    const h=await harness({staleSlot:true}),run=await h.execute("probe");
    await assert.rejects(run.promise,/提醒槽位回执不一致.*B401/i);assert.equal(h.commitCount(),0);
});

test("BUSY recovery remains bounded and never hides a display timeout",async()=>{
    const failed=await harness();failed.model.error=4;const probe=await failed.execute("probe");
    await assert.rejects(probe.promise,/设备报错：4/);assert.equal(failed.commands.filter(b=>b[0]===0xb4).length,0);
    let time=0;const stuck=await harness({clock:()=>time+=1000});stuck.model.busyReads=1000000;
    const wait=await stuck.execute("probe");await assert.rejects(wait.promise,/屏幕仍忙/);
    assert.equal(stuck.commands.filter(b=>b[0]===0xb4).length,0);assert.ok(stuck.commands.length<250);
    const reject=await harness({rejectBusyCommand:0x9c,rejectBusyCount:3}),view=await reject.execute("calendar");
    await assert.rejects(view.promise,/切页被设备忙状态拒绝/);assert.equal(reject.commands.filter(b=>b[0]===0x9c).length,3);assert.equal(reject.commitCount(),0);
});
test("a continuously changing screen stops after two pixel reads without claiming success",async()=>{
    const h=await harness({keepChanging:true}),probe=await h.execute("probe");await assert.rejects(probe.promise,/页面已变化/);assert.equal(probe.job.payload.display_png,undefined);assert.equal(h.commands.filter(b=>b[0]===0x9a).length,128);assert.ok(h.commands.every(b=>[0x93,0x9d,0x9a,0xb4,0xbb].includes(b[0])));
});
async function updatePackage(){const raw=new Uint8Array(60028);raw.fill(255);P.view(raw).setUint32(4,0x07fc0111,true);raw.set([121,19,165,249,134,236,90,6,11,0],0x300);raw.set([69,76,75,49,1],0xe2d4);raw.set([17,34,51,68],0xe2d4+28);return {format:"elink-update-1",board:"da14585-5pad-bwr-250x122",version:"1.5.11",application:P.bytes64(raw),sha256:await P.sha256(raw),firmware_id:"11223344"};}
test("large pixels use 63 packets only after a harmless capacity check; limited connections keep 471",async()=>{
    for(const [maxWrite,count] of [[136,63],[20,471]]){const h=await harness({album:true,maxWrite}),run=await h.execute("publish",{kind:"image",frame:P.bytes64(frame),sha256:await P.sha256(frame)}),r=await run.promise;assert.equal(h.commands.filter(b=>b[0]===0x96).length,count);assert.equal(r.pixel_packets,count);}
});
test("OTA reads back every padded byte before a single commit and verifies the rebooted version",async()=>{
    const h=await harness({ota:true,legacyOTA:true,disconnectOTACommit:true}),run=await h.execute("ota",{package:await updatePackage()}),r=await run.promise;
    assert.equal(r.result,"ota_boot_verified");assert.equal(r.firmware_id,"11223344");const commands=h.commands;assert.equal(commands.filter(b=>b[0]===0xa4).length,1);assert.equal(commands.filter(b=>b[0]===0xa1).length,h.model.ota.length/128);assert.equal(commands.filter(b=>[0xa2,0xa3].includes(b[0])).length,h.model.ota.length/128);
    assert.ok(commands.findIndex(b=>b.length===136&&b[0]===0x93)<commands.findIndex(b=>b[0]===0xa0));assert.equal(commands.at(-1)[0],0x93);
});
test("OTA reboot retries raw GATT connect and discovery errors without resubmitting firmware",async()=>{
    for(const stage of ["connect","service","characteristic"]){
        const h=await harness({ota:true,legacyOTA:true});let failures=0,connections=0;
        const connect=h.device.gatt.connect,service=h.device.gatt.getPrimaryService;
        function restarting(){if(failures++<2){h.device.gatt.connected=false;h.device.ongattserverdisconnected();throw new DOMException("GATT Server is disconnected. Cannot retrieve services. (Re)connect first with `device.gatt.connect`.","NetworkError");}}
        h.device.gatt.connect=async function(){connections++;if(stage==="connect")restarting();return connect.call(this);};
        h.device.gatt.getPrimaryService=async function(...args){
            if(stage==="service")restarting();const result=await service.apply(this,args),characteristic=result.getCharacteristic;
            if(stage==="characteristic")result.getCharacteristic=async id=>{if(id===P.control)restarting();return characteristic(id);};return result;
        };
        const run=await h.execute("ota",{package:await updatePackage()}),receipt=await run.promise;
        assert.equal(receipt.result,"ota_boot_verified",stage);assert.equal(connections,3,stage);assert.equal(h.commands.filter(b=>b[0]===0xa4).length,1,stage);
        assert.deepEqual(h.commands.filter(b=>[0xa0,0xa4,0xa5].includes(b[0])).map(b=>b[0]),[0xa0,0xa4],stage);
        const after=h.commands.slice(h.commands.findIndex(b=>b[0]===0xa4)+1);assert.deepEqual(after.slice(0,2).map(b=>b[0]),[0x93,0x9d],stage);
    }
});
test("OTA reboot connection failures exhaust the existing deadline and retain an uncertain single submission",async()=>{
    let now=0,connections=0;const h=await harness({ota:true,legacyOTA:true,clock:()=>now}),timer=h.context.setTimeout;
    h.context.setTimeout=(fn,ms)=>{if(ms===2000)now+=ms;return timer(fn,ms);};
    h.device.gatt.connect=async()=>{connections++;throw new DOMException("Device is still rebooting","NetworkError");};
    const run=await h.execute("ota",{package:await updatePackage()});await assert.rejects(run.promise,/OTA 提交后结果待核对.*未确认新版本启动/);
    assert.equal(now,120000);assert.equal(connections,60);assert.equal(run.job.committed,true);assert.equal(h.commands.filter(b=>b[0]===0xa4).length,1);assert.equal(h.commands.filter(b=>b[0]===0xa5).length,0);
    assert.ok(h.updates.some(u=>/等待屏幕重启/.test(u.phase)));assert.equal(h.device.gatt.connected,false);
});
test("OTA retries boot status and capability reads before applying settings once",async()=>{
    for(const command of [0x93,0x9d]){
        let h,lastCommand,failures=0;h=await harness({ota:true,legacyOTA:true,beforeWrite:b=>{lastCommand=b[0];},beforeRead:()=>{if(h.commitCount()&&lastCommand===command&&failures++<2)throw new DOMException("Reboot status not yet readable","NetworkError");}});
        h.model.refresh=15;
        const run=await h.execute("ota",{package:await updatePackage()}),receipt=await run.promise;
        assert.equal(receipt.result,"ota_boot_verified");const after=h.commands.slice(h.commands.findIndex(b=>b[0]===0xa4)+1);
        const reads=after.slice(0,after.findIndex(b=>![0x93,0x9d].includes(b[0])));assert.equal(reads.filter(b=>b[0]===command).length,3);assert.equal(after.filter(b=>b[0]===0x99).length,1);assert.equal(h.commands.filter(b=>b[0]===0xa4).length,1);
    }
});
test("OTA reboot verification stops when the target changes or the connection is paused",async()=>{
    for(const change of ['portable.paused=true','portable.address="another-screen"','portable.device={gatt:{connected:false}}']){
        const h=await harness({ota:true,legacyOTA:true}),timer=h.context.setTimeout;let connections=0;
        h.context.setTimeout=(fn,ms)=>{if(ms===2000)vm.runInContext(change,h.context);return timer(fn,ms);};
        h.device.gatt.connect=async()=>{connections++;h.device.gatt.connected=true;return h.device.gatt;};
        const run=await h.execute("ota",{package:await updatePackage()});await assert.rejects(run.promise,/目标屏幕已变化/);
        assert.equal(connections,0);assert.equal(h.commands.filter(b=>b[0]===0xa4).length,1);assert.equal(h.commands.at(-1)[0],0xa4);
    }
});
test("OTA does not replay settings or sync after the boot version has already been verified",async()=>{
    let synced=false;const h=await harness({ota:true,legacyOTA:true,beforeWrite:b=>{if(b[0]===0x91||b[0]===0x9e)synced=true;},beforeRead:()=>{if(synced)throw new DOMException("Disconnected after sync was accepted","NetworkError");}});
    h.model.refresh=15;
    const run=await h.execute("ota",{package:await updatePackage()});await assert.rejects(run.promise,/OTA 提交后结果待核对.*Disconnected after sync/);
    const after=h.commands.slice(h.commands.findIndex(b=>b[0]===0xa4)+1);assert.equal(after.filter(b=>b[0]===0x99).length,1);assert.equal(after.filter(b=>[0x91,0x9e].includes(b[0])).length,1);assert.equal(h.commands.filter(b=>b[0]===0xa4).length,1);
});
test("bad OTA package/capacity stops before erase, corrupt readback never submits, wrong boot remains unknown",async()=>{
    const bad=await updatePackage();bad.sha256="0".repeat(64);const h=await harness({ota:true,legacyOTA:true}),run=await h.execute("ota",{package:bad});await assert.rejects(run.promise,/SHA256/);assert.equal(h.commands.filter(b=>b[0]===0xa0).length,0);
    const tooLarge=await updatePackage(),raw=new Uint8Array(65535);raw.set(P.decode64(tooLarge.application));tooLarge.application=P.bytes64(raw);tooLarge.sha256=await P.sha256(raw);const big=await h.execute("ota",{package:tooLarge});await assert.rejects(big.promise,/应用镜像/);assert.equal(h.commands.filter(b=>b[0]===0xa0).length,0);
    const short=await harness({ota:true,legacyOTA:true,maxWrite:20}),s=await short.execute("ota",{package:await updatePackage()});await assert.rejects(s.promise,/尚未擦写/);assert.equal(short.commands.filter(b=>b[0]===0xa0).length,0);
    const corrupt=await harness({ota:true,legacyOTA:true,corruptOTA:true}),c=await corrupt.execute("ota",{package:await updatePackage()});await assert.rejects(c.promise,/未提交启动标记/);assert.equal(corrupt.commands.filter(b=>b[0]===0xa4).length,0);assert.equal(corrupt.commands.filter(b=>b[0]===0xa5).length,1);
    const boot=await harness({ota:true,legacyOTA:true,wrongBoot:true}),b=await boot.execute("ota",{package:await updatePackage()});await assert.rejects(b.promise,/重启后版本/);assert.equal(b.job.committed,true);assert.equal(boot.commands.filter(b=>b[0]===0xa4).length,1);
});


test("LED policy is gated before Flash erase and its complete metadata is read back",async()=>{
    const p={operation:"install",token:777,due:1900000000,title:"喝水",options:{large_red:true,led_blink:true},frame:P.bytes64(frame),sha256:await P.sha256(frame)};
    const old=await harness(),r=await old.execute("reminder",p);await assert.rejects(r.promise,/1.5.27/);assert.equal(old.commands.filter(c=>c[0]===0xb0).length,0);
    const h=await harness({reminderLed:true}),next=await h.execute("reminder",p);await next.promise;
    assert.equal(h.slots[0].metadata[156],165);assert.equal(h.commands.filter(c=>c[0]===0xba).length,3);
});

test("offline large calendars submit their selected native view and confirm the matching mode",async()=>{
    for(const [action,view,mode] of [["large_b",4,9],["large_d",5,10],["large_f",6,11],["large_en",7,12],["large_b_red",8,13],["large_d_red",9,14],["large_f_red",10,15],["large_en_red",11,16]]){
        const h=await harness({largeDate:true,largeDateEnglish:action.startsWith("large_en"),largeDateRed:action.endsWith("_red")}),job=await h.execute(action);
        assert.equal((await job.promise).display_mode,mode);
        assert.deepEqual(h.commands.filter(b=>b[0]===0x9c).map(b=>b[1]),[view]);
    }
    const blackOnly=await harness({largeDate:true,largeDateEnglish:true}),red=await blackOnly.execute("large_en_red");
    await assert.rejects(red.promise,/1.5.31/);
    assert.ok(blackOnly.commands.every(b=>[0x93,0x9d,0xb4,0xbb,0xbd].includes(b[0])&&(b[0]!==0xbd||b[1]===0)));
    const previous=await harness({largeDate:true}),english=await previous.execute("large_en");
    await assert.rejects(english.promise,/1.5.29/);
    assert.ok(previous.commands.every(b=>[0x93,0x9d,0xb4,0xbb,0xbd].includes(b[0])&&(b[0]!==0xbd||b[1]===0)));
    const old=await harness(),job=await old.execute("large_d");
    await assert.rejects(job.promise,/1.5.28/);
    assert.ok(old.commands.every(b=>[0x93,0x9d,0xb4,0xbb,0xbd].includes(b[0])&&(b[0]!==0xbd||b[1]===0)));
});

test("bilingual large dates select the requested style and reject unsupported screens before writes",async()=>{
    for(const [i,style] of ["b","d","f"].entries())for(const red of [false,true]){
        const h=await harness({largeDate:true,largeDateRed:true,compactEnglish:true});
        const action="large_"+style+"_en"+(red?"_red":""),j=await h.execute(action);
        assert.equal((await j.promise).display_mode,20+i+(red?3:0));
        assert.deepEqual(h.commands.filter(b=>b[0]===0x9c).map(b=>b[1]),[15+i+(red?3:0)]);
    }
    const old=await harness({largeDate:true,largeDateRed:true,calendarEnglish:true});
    const j=await old.execute("large_d_en");
    await assert.rejects(j.promise,/新版英文大字日历/);
    assert.ok(old.commands.every(b=>[0x93,0x9d,0xb4,0xbb,0xbd].includes(b[0])&&(b[0]!==0xbd||b[1]===0)));
});

test("all English calendar layouts and an offline calendar album sync the chosen local date and offset",async()=>{
    const zone="Asia/Kathmandu",p={clock_timezone:zone,calendar_language:"en"};
    for(const action of ["calendar","large_en","large_b_en","large_d_en","large_f_en","large_f_en_red","photo_calendar","album"]){
        const h=await harness({calendarEnglish:true,largeDate:true,largeDateEnglish:true,largeDateRed:true,compactEnglish:true,album:true});
        let payload=p;
        if(action==="photo_calendar"){
            const cropped=P.photoFrame(frame,38);
            payload={...p,kind:"image",frame:P.bytes64(cropped),sha256:await P.sha256(cropped)};
        }
        if(action==="album")payload={...await albumPayload(1,"calendar"),...p};
        const before=new Date(),job=await h.execute(action,payload);await job.promise;
        const sync=h.commands.find(b=>b[0]===0x9e||b[0]===0x91);
        const parts=[...sync.slice(1,7)];
        assert.ok([before,new Date()].some(now=>JSON.stringify(parts)===JSON.stringify([...P.sync(zone,now).slice(1,7)])),action);
        assert.ok(h.commands.some(b=>b[0]===0xb3&&P.view(b).getInt32(1,true)===20700),action);
    }
});
test("calendar jobs carry the selected language through commit and firmware readback",async()=>{
    const h=await harness({calendarEnglish:true,album:true});
    const monthly=await h.execute("calendar",{calendar_language:"en",clock_timezone:"Europe/Amsterdam"});
    assert.equal((await monthly.promise).display_mode,17);
    assert.equal(h.model.zone,1);
    const f=P.photoFrame(frame,38);
    const photo=await h.execute("photo_calendar",{calendar_language:"en",kind:"image",frame:P.bytes64(f),sha256:await P.sha256(f)});
    await photo.promise;
    assert.equal(h.model.page,18);
    const a=await albumPayload(1,"calendar");
    const install=await h.execute("album",{...a,calendar_language:"en"});
    await install.promise;assert.equal(h.model.page,19);
    const sync=await h.execute("sync");await sync.promise;assert.equal(h.model.page,19);
    const old=await harness(),rejected=await old.execute("calendar",{calendar_language:"en"});
    await assert.rejects(rejected.promise,/1\.5\.36/);
    assert.ok(old.commands.every(b=>![0x9c,0xbd,0x95].includes(b[0])));
    const cn=await h.execute("calendar",{calendar_language:"zh-CN"});
    assert.equal((await cn.promise).display_mode,3);
});

test("English and overseas clocks verify the selected face and keep European DST independent",async()=>{
    for(const [zone,language,expected,eu] of [
        ["Europe/Amsterdam","zh-CN","en",1],["Europe/Berlin","en","en",1],
        ["America/New_York","zh-CN","en",0],["UTC","en","en",0],
        ["local","en","en",0],["Asia/Shanghai","en","en",0],
        ["Asia/Shanghai","zh-CN","zh-CN",0],["local","zh-CN","zh-CN",0]
    ]){
        const h=await harness({englishClock:true});
        const receipt=await (await h.execute("resume",{clock_timezone:zone,clock_language:language})).promise;
        assert.equal(receipt.display_mode,0);
        const packet=h.commands.find(b=>b[0]===0x9f);
        assert.equal(h.model.zone??0,eu);
        assert.equal(!!h.model.clockEnglish,expected==="en");
        assert.equal(!!packet,!!eu||expected==="en");
    }
    const h=await harness();
    for(const action of ["resume","settings"]){
        const job=await h.execute(action,{clock_timezone:"Europe/Berlin",clock_language:"en"});
        await assert.rejects(job.promise,/1\.5\.38/);
        assert.ok(h.commands.every(b=>[0x93,0x9d].includes(b[0])));
    }
});

test("Connect reads device capabilities without queuing a full pixel or reminder-slot probe",async()=>{
    const h=await harness({album:true,calendarEnglish:true});
    h.context.targetAddress=h.actualAddress;
    h.device.gatt.disconnect();
    await vm.runInContext("connectScreen(targetAddress)",h.context);
    assert.equal(h.device.gatt.connected,true);
    assert.equal(h.values.get(h.actualAddress).calendar_en,true);
    assert.equal(h.jobs.length,0);
    assert.deepEqual(h.commands.map(b=>b[0]),[0x93,0x9d,0xbd]);
});

test("OM start refusal sends zero image bytes and records the fresh FF02 sample",async()=>{
    const pkg=JSON.parse(fs.readFileSync(path.join(root,"firmware/ELink-1.5.50.ota.json")));
    for(const [code,mv,expected] of [[6,2899,/2899 mV，低于/],[6,2900,/随后读到 2900 mV。/],[6,0,/未取得有效电压/],[2,3100,/错误码 2/]]){
        let h;h=await harness({om:true,ota:true,legacyOTA:true,omBeginError:code,voltage:()=>h?.commands.some(c=>c[0]===0xcd)?mv:3100});
        const run=await h.execute("ota",{package:pkg});
        await assert.rejects(run.promise,e=>{
            assert.match(e.message,expected);assert.equal(e.otaBeginReceipt.device_error,code);
            assert.equal(e.otaBeginReceipt.bytes_sent,0);assert.equal(e.otaBeginReceipt.battery_mv_after_rejection,mv||null);
            return true;
        });
        assert.equal(run.job.committed,false);
        assert.deepEqual(h.commands.filter(c=>c[0]===0xcd).map(c=>c[1]),code===6?[0,3]:[0]);
    }
});

test("OM reports the receiver's staging diagnosis even when subsequent voltage is healthy",async()=>{
    const pkg=JSON.parse(fs.readFileSync(path.join(root,"firmware/ELink-1.5.50.ota.json")));
    const h=await harness({om:true,ota:true,legacyOTA:true,omBeginError:6,omBeginDetail:9,voltage:()=>3100});
    const run=await h.execute("ota",{package:pkg});
    await assert.rejects(run.promise,e=>{
        assert.match(e.message,/标记后回读不一致/);
        assert.equal(e.otaBeginReceipt.device_detail,9);
        assert.equal(e.otaBeginReceipt.bytes_sent,0);
        return true;
    });
    assert.deepEqual(h.commands.filter(c=>c[0]===0xcd).map(c=>c[1]),[0,3]);
});

test("OM stops a rejected upload and never aborts or retries an uncertain boot commit",async()=>{
    const pkg=JSON.parse(fs.readFileSync(path.join(root,"firmware/ELink-1.5.50.ota.json")));
    for(const sub of [1,2]){
        const h=await harness({om:true,ota:true,legacyOTA:true,omRejectPhase:sub});
        const run=await h.execute("ota",{package:pkg});
        await assert.rejects(run.promise,sub===1?/未提交启动标记/:/提交后结果待核对/);
        assert.equal(run.job.committed,sub===2);
        const cmds=h.commands.filter(c=>c[0]===0xcd).map(c=>c[1]);
        assert.equal(cmds.filter(c=>c===2).length,sub===2?1:0);
        assert.equal(cmds.at(-1),sub===1?3:2);
    }
});

test("shared 1.5.48 bundle uploads only the connected OM6626 application and verifies the reboot",async()=>{
    const pkg=JSON.parse(fs.readFileSync(path.join(root,"firmware/elink213-1.5.48-dual.elink-update.json")));
    const h=await harness({om:true,ota:true,legacyOTA:true,maxWrite:136});
    const run=await h.execute("ota",{package:pkg}),receipt=await run.promise;
    assert.equal(receipt.result,"ota_boot_verified");
    assert.deepEqual(Buffer.from(h.model.omBytes),Buffer.from(pkg.images.find(i=>i.board.startsWith("om6626")).application,"base64"));
    assert(!h.commands.some(b=>[0xa0,0xa2,0xa3,0xa4].includes(b[0])));
    assert.equal(h.commands.filter(b=>b[0]===0xcd&&b[1]===2).length,1);
    const old=await harness({om:true,ota:true,legacyOTA:true});
    await assert.rejects((await old.execute("ota",{package:pkg.images[0]})).promise,/硬件不匹配/);
    assert(!old.commands.some(b=>[0xcd,0xa0,0xa4].includes(b[0])));
});

test("shared 1.5.48 bundle sends the original DA14585 image through its existing OTA protocol",async()=>{
    const pkg=JSON.parse(fs.readFileSync(path.join(root,"firmware/elink213-1.5.48-dual.elink-update.json")));
    const original=JSON.parse(fs.readFileSync(path.join(root,"firmware/elink-bwr-1.5.48.elink-update.json")));
    const h=await harness({ota:true,legacyOTA:true,disconnectOTACommit:true});
    const run=await h.execute("ota",{package:pkg}),receipt=await run.promise;
    assert.equal(receipt.result,"ota_boot_verified");
    assert.equal(receipt.firmware_id,original.firmware_id);
    const bytes=Buffer.from(original.application,"base64");
    assert.deepEqual(Buffer.from(h.model.ota.slice(64,64+bytes.length)),bytes);
    assert.equal(h.commands.filter(b=>b[0]===0xa4).length,1);
    assert(!h.commands.some(b=>b[0]===0xcd));
    const other=await harness({ota:true,legacyOTA:true});
    await assert.rejects((await other.execute("ota",{package:pkg.images.find(i=>i.board.startsWith("om6626"))})).promise,/硬件不匹配/);
    assert(!other.commands.some(b=>[0xcd,0xa0,0xa4].includes(b[0])));
});

test("clock settings follow each panel's advertised minute refresh capability",async()=>{
    for(const [om,capabilityFlags,requested,expected] of [
        [true,0xf7,2,2],[true,0xf7,0,0],[true,0xf5,2,0],[false,0xff,2,2],[false,0xff,0,2]
    ]){
        const h=await harness({om,capabilityFlags});
        const job=await h.execute("settings",{mode:requested,full_every:6,refresh_minutes:1});
        await job.promise;
        assert.equal(h.model.mode,expected);
        assert.equal(h.model.every,6);
        assert.equal(h.model.refresh,1);
    }
});

test("paired release upgrades both 1.5.48 branches and refuses GR5513, unknown targets and cross-flashes before erase",async()=>{
    const pkg=JSON.parse(fs.readFileSync(path.join(root,"firmware/ELink-1.5.55.ota.json")));
    const versions=JSON.parse(fs.readFileSync(path.join(root,"firmware-versions.json")));
    const originalId=Uint8Array.from(Buffer.from("c6d8ed1d","hex"));
    for(const [code,part,ok] of [[0,0,true],[1,1,true],[3,0,true],[1,0,false],[0,1,false],[2,1,false],[2,0,false],[4,0,false],[5,2,true],[5,1,false],[1,2,false],[5,0,false],[3,2,false],[2,2,false]]){
        const h=await harness({ota:true,legacyOTA:true,om:code===1 || code===5,hardwareCode:code,maxWrite:136});
        h.model.firmware=originalId;
        h.context.firmwareVersions=versions;
        const image=pkg.images[part], expectedId=Buffer.from(image.firmware_id,"hex");
        // The older classic application returns code zero. Its replacement reports code 3 after reboot.
        if(code===0) {
            const connect=h.device.gatt.connect.bind(h.device.gatt);
            h.device.gatt.connect=async()=>{if(h.model.firmware.toString()!==originalId.toString()){
                h.model.bootHardwareCode=3;
            }return connect();};
        }
        const run=await h.execute("ota",{package:image});
        if(ok){
            const receipt=await run.promise;
            assert.equal(receipt.result,"ota_boot_verified");
            assert.deepEqual(Buffer.from(h.model.firmware),expectedId);
            const count=h.commands.filter(c=>[0xa0,0xcd].includes(c[0])).length;
            await assert.rejects((await h.execute("ota",{package:image})).promise,/设备已是此固件版本/);
            assert.equal(h.commands.filter(c=>[0xa0,0xcd].includes(c[0])).length,count);
        }else{
            await assert.rejects(run.promise);
            assert(!h.commands.some(c=>[0xa0,0xa4,0xcd].includes(c[0])));
        }
    }
});

for(const legacyOTA of [false,true]){
    test((legacyOTA?"1.5.63":"current")+" console counts trusted interactions, ignores polling and protects an in-flight upgrade",async()=>{
        let clock=1000;
        const listeners={};
        const h=await harness({legacyOTA,clock:()=>clock,documentEvents:listeners});
        const connected=()=>h.device.gatt.connected;
        for(const type of ["pointerdown","keydown","wheel","input","touchstart"]){
            clock+=179999;
            await h.intervals[0]();
            assert.equal(connected(),true);
            listeners[type]({type,isTrusted:true});
        }
        clock+=179999;
        listeners.input({type:"input",isTrusted:false});
        await h.intervals[0]();
        assert.equal(connected(),true);
        clock++;
        h.jobs.push({action:"ota",status:"running",address:h.actualAddress});
        await h.intervals[0]();
        assert.equal(connected(),true);
        h.jobs.pop();
        await h.intervals[0]();
        assert.equal(connected(),false);
        await vm.runInContext("portableRecover()",h.context);
        assert.equal(connected(),false);
    });
}
