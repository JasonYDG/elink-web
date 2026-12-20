"use strict";
// These fixtures exercise the 1.5.63 upgrade console and its original package.
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const P=require("../v1/protocol.js");global.ELinkProtocol=P;const OTA=require("../v1/ota.js");
const root=path.join(__dirname,".."),html=fs.readFileSync(path.join(root,"legacy-1.5.63.html"),"utf8"),source=fs.readFileSync(path.join(root,"v1/app.js"),"utf8");
const packagePath=html.match(/<button id="ota-online"[^>]* data-package="([^"]+)"/)[1],raw=fs.readFileSync(path.join(root,packagePath)),packageData=JSON.parse(raw);
function harness(fetcher=async()=>new Response(raw),online=true){
    const elements=Object.fromEntries(["ota-file","ota-online","ota-install","ota-package"].map(id=>[id,{id,disabled:false,textContent:""}]));
    elements["ota-file"].files=[];elements["ota-online"].dataset=online?{package:packagePath}:{};elements["ota-online"].disabled=!online;
    const calls=[],requests=[],messages=[],queued=[],confirmations=[],c={ELinkProtocol:P,$:id=>elements[id],URL,location:{href:"https://example.test/elink-web/"},currentAddress:"AA:BB:CC:DD:EE:01",singleDevice:()=>({address:c.currentAddress,name:"Test screen"}),confirmAction:async(text,phrase)=>{confirmations.push({text,phrase});return false;},queue:async(action,payload)=>queued.push({action,payload}),fetch:async(...args)=>{requests.push(args);return fetcher(...args);},api:async(url,body)=>{calls.push(url);assert.equal(url,"/api/ota/validate");const {raw,...meta}=await OTA.validate(body.package);return meta;},message:(...args)=>messages.push(args),editLabel(){},operationLocks(){}};
    require("./locale-context.cjs")(c);c.displayDevice=()=>{elements["ota-install"].disabled=!vm.runInContext("otaPackage",c);};
    c.portable={address:c.currentAddress,device:{gatt:{connected:true}},session:"test-device"};
    vm.runInContext('let otaPackage=null;\n'+source.slice(source.indexOf("function otaLinkReady("),source.indexOf("function displayDevice("))+source.split(/\r?\n/).find(line=>line.startsWith("async function perform("))+"\n"+source.slice(source.indexOf("async function loadOTAPackage("),source.indexOf('let cropImage=')),c);
    return {c,elements,calls,requests,messages,queued,confirmations,selected:()=>vm.runInContext("otaPackage",c)};
}

test("loading an OTA package cannot start an update on a disconnected or stale screen",async()=>{
    const h=harness(),link=h.c.portable;
    await h.elements["ota-online"].onclick();
    link.device.gatt.connected=false;
    await h.elements["ota-install"].onclick();
    assert.equal(h.confirmations.length,0);assert.match(h.messages.at(-1)[0],/升级前请连接/);
    link.device.gatt.connected=true;
    h.c.singleDevice=()=>({address:h.c.currentAddress,state:{capabilities_stale:true}});
    await h.elements["ota-install"].onclick();
    assert.equal(h.confirmations.length,0);
    h.c.singleDevice=()=>({address:h.c.currentAddress,state:{protocol:1}});
    h.c.confirmAction=async()=>{link.device.gatt.connected=false;return true;};
    await h.elements["ota-install"].onclick();
    assert.equal(h.queued.length,0);assert.match(h.messages.at(-1)[0],/升级前请连接/);
});

test("same-chip screens reject swapped identity tags and older paired packages remain selectable",async()=>{
    const legacy=JSON.parse(fs.readFileSync(path.join(root,"firmware/ELink-1.5.51.ota.json")));
    assert.equal((await OTA.validate(legacy)).targets,2);
    await assert.rejects(OTA.validate(legacy,OTA.quad));
    const v=packageData.images.find(i=>i.board===OTA.om), b=packageData.images.find(i=>i.board===OTA.quad);
    for(const [image,wrong] of [[b,OTA.om],[v,OTA.quad]]){
        await assert.rejects(OTA.validate({...image,board:wrong},wrong));
    }
    await assert.rejects(OTA.validate({...packageData,images:[v,b,b]}));
});

test("a yellow image pixel is preserved only on the four-colour path",()=>{
    const rgba=new Uint8ClampedArray(250*122*4).fill(255);
    rgba.set([255,215,0,255, 190,0,0,255, 0,0,0,255],0);
    const quad=P.quantize(rgba,true),classic=P.quantize(rgba);
    assert.deepEqual(Array.from(P.pixels(quad.frame,true).slice(0,16)),
        [255,215,0,255, 190,0,0,255, 0,0,0,255, 255,255,255,255]);
    assert.deepEqual(Array.from(P.pixels(classic.frame).slice(0,4)),[255,255,255,255]);
    assert.notDeepEqual(quad.frame,classic.frame);
});

test("an earlier local package still produces a valid OTA image",async()=>{
    const previous=fs.readFileSync(path.join(root,"firmware/elink-bwr-1.5.40.elink-update.json"));
    const meta=await OTA.validate(JSON.parse(previous)),image=OTA.image(meta);
    assert.equal(meta.version,"1.5.40");assert.equal(meta.firmware_id,"9eec94a2");assert.equal(meta.bytes,64224);
    assert.equal(meta.sha256,"611aeb05ee066569ada5e9d0e2cd84dd76f674d92854b6b17562d0c8593cc037");
    assert.equal(await P.sha256(previous),"39898b3beefa4406965ea46f07f94f7cf9ea0184b99cd9ce98368b88e4c4cf8d");
    assert.equal(P.view(image).getUint32(4,true),meta.bytes);assert.equal(P.view(image).getUint32(8,true),P.crc32(meta.raw));
    assert.deepEqual(image.subarray(64,64+meta.bytes),meta.raw);assert.ok(image.subarray(64+meta.bytes).every(b=>b===255));
});

test("a missing online path cannot fetch and a withdrawn package cannot proceed locally",async()=>{
    const offline=harness(undefined,false);
    await offline.elements["ota-online"].onclick();assert.equal(offline.requests.length,0);
    const classic=packageData.images.find(image=>image.board===OTA.da);
    const withdrawnId="bc461390",application=Buffer.from(classic.application,"base64");
    Buffer.from(withdrawnId,"hex").copy(application,0xe2d4+28);
    const withdrawn={...classic,application:application.toString("base64"),sha256:await P.sha256(application)};
    for(const firmware_id of [withdrawnId,classic.firmware_id]){
        offline.elements["ota-file"].files=[new Blob([JSON.stringify({...withdrawn,firmware_id})])];
        await offline.elements["ota-file"].onchange();
        assert.equal(offline.selected(),null);
        assert.equal(offline.elements["ota-install"].disabled,true);
        assert.match(offline.elements["ota-package"].textContent,/1\.5\.41 已撤回/);
    }
    offline.elements["ota-file"].files=[new Blob([raw])];await offline.elements["ota-file"].onchange();
    assert.ok(offline.selected().images.map(image=>image.firmware_id).join(",")==="aab44a11,f350d3a9,6921e4e2");
    assert.equal(offline.elements["ota-online"].disabled,true);assert.equal(offline.queued.length,0);
});

test("OTA confirmation shows uppercase UPDATE and rejects lowercase or mixed case",async()=>{
    const button={},dialog={querySelector:()=>button,showModal(){}},input={};
    const elements={"confirm-dialog":dialog,"confirm-phrase":input,"confirm-title":{},"confirm-text":{},"confirm-phrase-label":{},"confirm-phrase-instruction":{}};
    const c={$:id=>elements[id]};
    require("./locale-context.cjs")(c);
    vm.runInContext(source.slice(source.indexOf("function confirmAction("),source.indexOf("function message(")),c);
    for(const value of ["update","Update","UPDATE"]){
        const confirmed=c.confirmAction("Firmware 1.5.40","UPDATE");
        assert.match(elements["confirm-phrase-instruction"].textContent,/大写 UPDATE/);
        assert.equal(button.disabled,true);
        input.value=value;input.oninput();
        assert.equal(button.disabled,value!=="UPDATE");
        dialog.returnValue="confirm";dialog.onclose();
        assert.equal(await confirmed,value==="UPDATE");
    }
});

test("online and local selection share validation, use the Pages subpath and never queue a device write",async()=>{
    assert.doesNotMatch(html,/id="ota-download"/);assert.doesNotMatch(html,/<a[^>]+href="firmware\//);
    const h=harness();await h.elements["ota-online"].onclick();
    assert.equal(h.requests[0][0],"https://example.test/elink-web/firmware/ELink-1.5.63.ota.json");
    assert.equal(h.requests[0][1].cache,"no-store");assert.ok(h.selected().images.map(image=>image.firmware_id).join(",")==="aab44a11,f350d3a9,6921e4e2");
    assert.equal(await P.sha256(raw),"aa2a88f3d2a23bb201b0802741457f41baa5d05ddd5118532058554800c1675b");
    assert.match(h.elements["ota-package"].textContent,/版本 1.5.63.*3 种屏幕/);assert.equal(h.elements["ota-install"].disabled,false);
    h.elements["ota-file"].files=[new Blob([raw])];await h.elements["ota-file"].onchange();
    assert.deepEqual(h.calls,["/api/ota/validate","/api/ota/validate"]);assert.equal(h.requests.length,1);
});

test("loading disables selection/install and any download or validation failure clears a previous package",async()=>{
    let release;const waiting=new Promise(resolve=>release=resolve),h=harness(()=>waiting);
    const load=h.elements["ota-online"].onclick();for(const id of ["ota-file","ota-online","ota-install"])assert.equal(h.elements[id].disabled,true);
    assert.equal(h.selected(),null);release(new Response(raw));await load;assert.ok(h.selected());
    const corrupt={...packageData,images:packageData.images.map(i=>({...i,sha256:"0".repeat(64)}))};
    for(const file of [new Blob(['{']),new Blob([JSON.stringify(corrupt)]),new Blob([new Uint8Array(512*1024+1)])]){
        h.elements["ota-file"].files=[file];await h.elements["ota-file"].onchange();assert.equal(h.selected(),null);assert.equal(h.elements["ota-install"].disabled,true);assert.match(h.elements["ota-package"].textContent,/未就绪/);
    }
    h.elements["ota-file"].files=[];await h.elements["ota-file"].onchange();assert.match(h.elements["ota-package"].textContent,/尚未选择/);
    for(const fetcher of [async()=>new Response("missing",{status:404}),async()=>{throw Error("network offline");}]){
        const fail=harness(fetcher);fail.elements["ota-file"].files=[new Blob([raw])];await fail.elements["ota-file"].onchange();assert.ok(fail.selected());
        await fail.elements["ota-online"].onclick();assert.equal(fail.selected(),null);assert.equal(fail.elements["ota-install"].disabled,true);
        assert.equal(fail.elements["ota-file"].disabled,false);assert.equal(fail.elements["ota-online"].disabled,false);assert.equal(fail.messages.at(-1)[1],true);
    }
});

test("OTA requires target/version confirmation and rejects a changed target or package",async()=>{
    const h=harness();await h.elements["ota-online"].onclick();await h.elements["ota-install"].onclick();
    assert.equal(h.confirmations[0].phrase,"UPDATE");assert.match(h.confirmations[0].text,/AA:BB:CC:DD:EE:01.*1\.5\.63/);assert.equal(h.queued.length,0);
    h.c.confirmAction=async()=>{h.c.currentAddress="AA:BB:CC:DD:EE:02";return true;};await h.elements["ota-install"].onclick();assert.equal(h.queued.length,0);assert.match(h.messages.at(-1)[0],/已变化/);
    h.c.currentAddress=h.c.portable.address;
    h.c.confirmAction=async()=>{vm.runInContext("otaPackage=null",h.c);return true;};await h.elements["ota-install"].onclick();assert.equal(h.queued.length,0);
    await h.elements["ota-online"].onclick();h.c.confirmAction=async()=>true;await h.elements["ota-install"].onclick();
    assert.equal(h.queued.length,1);assert.equal(h.queued[0].action,"ota");assert.deepEqual(Array.from(h.queued[0].payload.package.images,i=>i.firmware_id),["aab44a11","f350d3a9","6921e4e2"]);
});
