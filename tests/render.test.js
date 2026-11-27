"use strict";
const localeContext = require("./locale-context.cjs");
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),crypto=require("node:crypto");
const P=require("../protocol.js"),root=path.join(__dirname,".."),source=fs.readFileSync(path.join(root,"render.js"),"utf8"),fixtures=require("./text-font-fixtures.json");

function harness(changeResponse){
    const requests=[],colors={black:[0,0,0,255],white:[255,255,255,255],"#be0000":[190,0,0,255]};
    function canvas(){
        const c={width:250,height:122};let pixels;
        const ctx={fillStyle:"black",fillRect(x,y,w,h){pixels??=new Uint8ClampedArray(c.width*c.height*4);const color=colors[this.fillStyle];assert.ok(color);for(let yy=Math.max(0,y);yy<Math.min(c.height,y+h);yy++)for(let xx=Math.max(0,x);xx<Math.min(c.width,x+w);xx++)pixels.set(color,(yy*c.width+xx)*4);},getImageData(){return {data:pixels};},putImageData(im){pixels=im.data.slice();},drawImage(im){pixels=im.data.slice();},fillText(){throw Error("Browser text must not be used");},measureText(){throw Error("Browser text must not be measured");}};
        c.getContext=()=>ctx;c.toDataURL=()=>"data:image/png;base64,"+Buffer.from(pixels).toString("base64");return c;
    }
    const context=localeContext({ELinkProtocol:P,Blob,Response,DecompressionStream,Uint8Array,Uint8ClampedArray,DataView,ImageData:class{constructor(data){this.data=data;}},Image:class{set src(value){this.data=Uint8ClampedArray.from(Buffer.from(value.split(",")[1],"base64"));this.naturalWidth=this.width=250;this.naturalHeight=this.height=122;queueMicrotask(()=>this.onload());}},document:{createElement:canvas},fetch:async url=>{requests.push(url);const file=path.join(root,url.split("?")[0]),data=fs.readFileSync(file),response={ok:true,json:async()=>JSON.parse(data),arrayBuffer:async()=>Uint8Array.from(data).buffer};return changeResponse?.(url,response,requests)||response;}});
    return {renderer:vm.runInContext(source+"\nELinkRenderer;",context),requests};
}

test("frozen pixel glyphs match the host, including baseline, punctuation and rare CJK",async()=>{
    const {renderer}=harness();
    for(const item of fixtures.glyphs){const f=await renderer.font(item.size),g=f.glyphs.get(item.char.codePointAt(0));assert.ok(g,item.char);assert.equal(g.width,item.width);assert.equal(Buffer.from(f.bytes.subarray(g.offset,g.offset+g.stride*item.size)).toString("hex"),item.hex,item.size+" "+item.char);}
});

test("all dynamic templates render the exact host frame without a browser font API",async()=>{
    const {renderer}=harness();for(const item of fixtures.frames){const actual=await renderer.render(item.spec,item.percent),a=P.decode64(actual.frame),b=Uint8Array.from(Buffer.from(item.frame,"hex")),ap=P.pixels(a),bp=P.pixels(b),diff=[];for(let i=0;i<ap.length;i+=4)if(ap[i]!==bp[i]||ap[i+1]!==bp[i+1])diff.push([i/4%250,Math.floor(i/1000)]);assert.equal(Buffer.compare(a,b),0,item.spec.kind+" "+item.spec.title+"; differing pixels: "+JSON.stringify(diff.slice(0,16))+"; total: "+diff.length);assert.equal(actual.sha256,await P.sha256(a));}
});

test("legacy and large reminder metadata agree with the host, including truncation and CRC",async()=>{
    const {renderer}=harness();for(const item of fixtures.metadata)assert.equal(Buffer.from(await renderer.metadata(item.title,item.options,item.large)).toString("hex"),item.hex,item.title+" "+item.large);
});

test("photo-calendar glyphs match the device host for term days, leap dates and year changes",async()=>{
    const {renderer}=harness();for(const item of fixtures.date_columns){const [y,m,d]=item.date.split("-").map(Number),actual=await renderer.dateColumn("local",new Date(y,m-1,d,12));assert.equal(Buffer.compare(actual,Buffer.from(item.frame,"hex")),0,item.date);}
});

test("battery refresh changes only its reserved rectangle and uses the fixed 12px glyphs",async()=>{
    const {renderer}=harness(),item=fixtures.frames[0],before=await renderer.render(item.spec),after=await renderer.noticeBattery(before.png,51),direct=await renderer.render(item.spec,51);
    assert.equal(after.frame,direct.frame);const a=P.pixels(P.decode64(before.frame)),b=P.pixels(P.decode64(after.frame));for(let y=0;y<122;y++)for(let x=0;x<250;x++)if(x<176||y<8||y>=23){const offset=(y*250+x)*4;assert.deepEqual(a.subarray(offset,offset+4),b.subarray(offset,offset+4));}
    for(const percent of [null,100]){const pixels=P.pixels(P.decode64((await renderer.render(item.spec,percent)).frame)),ys=[];
        for(let y=8;y<23;y++)for(let x=218;x<250;x++)if(pixels[(y*250+x)*4]===0)ys.push(y);
        assert.deepEqual([Math.min(...ys),Math.max(...ys)],[11,20],"Ten native digit rows align with the bottom of the battery");}
});

test("fonts are cached across concurrent requests and failed loads can be retried",async()=>{
    const {renderer,requests}=harness();const [a,b]=await Promise.all([renderer.font(16),renderer.font(16)]);assert.equal(a,b);assert.equal(requests.filter(u=>u.includes("text-16.bin")).length,1);
    let failed=false;const retry=harness((url)=>{if(url.includes("text-12.bin")&&!failed){failed=true;return {ok:false};}});await assert.rejects(retry.renderer.font(12),/加载失败/);await retry.renderer.font(12);assert.equal(retry.requests.filter(u=>u.includes("text-12.bin")).length,2);
});

test("missing glyphs, unsupported sizes and corrupt files fail explicitly without font fallback",async()=>{
    const {renderer}=harness();await assert.rejects(renderer.metadata("\u{10ffff}",{}),/缺字/);await assert.rejects(renderer.font(13),/不支持字号/);
    const corrupt=harness(url=>url.includes("text-16.bin")?{ok:true,arrayBuffer:async()=>new ArrayBuffer(12)}:null);await assert.rejects(corrupt.renderer.font(16),/校验失败/);
    const malformed=harness((url,response)=>{if(url.includes("text-fonts.json"))return {...response,json:async()=>{const m=await response.json();m.sizes[16].bytes=12;m.sizes[16].sha256=crypto.createHash("sha256").update(Buffer.alloc(12)).digest("hex");return m;}};if(url.includes("text-16.bin"))return {ok:true,arrayBuffer:async()=>new ArrayBuffer(12)};});await assert.rejects(malformed.renderer.font(16),/格式无效/);
});

test("simplified English date panels match native pixels on leap day and across zodiac changes",async()=>{
    const {renderer}=harness();
    const samples={
        "2024-02-29":"740a2b6b4ee245a4b205dd7b9c36a1b817c44eb4d20067f003cbc737c6a51372",
        "2026-02-16":"3182f807a2edebdc8abb08339353a7a88ea6d71f7638fe7adce79a7c554fb1a1",
        "2026-02-17":"717839bd0604ceb3fba542e65eadf385c9d71ca8bb5ce5e0df3c57cc4df8480a",
        "2029-02-13":"f520b7c41bb6c9382852619f51467210b346cc071e93faa69c8ec3b05feba227"
    };
    for(const [day,expected] of Object.entries(samples)){
        const frame=await renderer.dateColumn("local",new Date(day+"T12:00:00"),"en");
        assert.equal(crypto.createHash("sha256").update(frame.subarray(0,1216)).update(frame.subarray(4000,5216)).digest("hex"),expected,day);
    }
});

test("original image frames do not load or depend on text fonts",async()=>{
    const {renderer,requests}=harness(),frame=Uint8Array.from(Buffer.from(fixtures.frames[0].frame,"hex")),actual=await renderer.render({kind:"image",native_frame:P.bytes64(frame)});assert.equal(actual.frame,P.bytes64(frame));assert.equal(requests.length,0);
});


test("large red reminders use fixed32px bitmap rows without shrink or cropping",async()=>{
    const {renderer}=harness();const spec={kind:"notice",large_red:true,title:"测试",body:"按时喝水休息记得按时吃药"};
    const r=await renderer.render(spec,100),pixels=P.pixels(P.decode64(r.frame));let count=0;
    for(let y=0;y<122;y++)for(let x=0;x<250;x++)if(pixels[(y*250+x)*4]===190){count++;assert.ok(y>=40&&y<110&&x>=8&&x<242);}
    assert.equal(count,760);const expected=await renderer.font(32);assert.ok(expected.glyphs.size>1000);
    await assert.rejects(renderer.render({...spec,body:spec.body+"哦"}),/12字/);
    await assert.rejects(renderer.render({...spec,body:"一二三四五六七\n八"}),/每行/);
    const meta=await renderer.metadata("喝水",{led_blink:true,large_red:true});assert.equal(meta[2],1);assert.equal(meta[156],165);assert.equal(P.view(meta).getUint32(152,true),P.crc32(meta.subarray(0,152)));
});

test("English photo sidebar matches native firmware pixels on leap, solar-term and year boundaries",async()=>{
    const {renderer}=harness();
    const firmwareHashes={
        "2025-07-29": "35bb4bc6d2dc283d7c3ba3f720668bd0db0bed01f5e4cc93cdd2e2944b8873b9",
        "2026-11-22": "10f69398f43eb463bbc388186e348aaf9bf09913fd325f9c8c8c81809535254b",
        "2026-11-27": "8e2e144fa4efa3e5cf009c861fa30733451925b93a8712abd793a972ba732e12",
        "2026-12-31": "54305e486fc356615020c002c202f422894ad326ef104500c19c772880eb979a",
        "2027-01-01": "026090dfb4985d6ea317a57119a751fde6d5ca16b59e5a6eb38b19143d28e564"
};
    for(const [day,expected] of Object.entries(firmwareHashes)){
        const [year,month,date]=day.split("-").map(Number);
        const frame=await renderer.dateColumn("local",new Date(year,month-1,date,12),"en",true);
        const hash=crypto.createHash("sha256").update(frame.subarray(0,1216)).update(frame.subarray(4000,5216)).digest("hex");
        assert.equal(hash,expected,day);
    }
});

test("both new photo sidebars match the installed 1.5.40 firmware at native resolution",async()=>{
    const {renderer}=harness(),samples=require("./native-calendar-sidebars.json");
    for(const [sample,expected] of Object.entries(samples)){
        const [language,date]=sample.split(" ");
        const frame=await renderer.dateColumn("local",new Date(date+"T12:00:00"),language,false,true);
        assert.equal(crypto.createHash("sha256").update(frame.subarray(0,1216)).update(frame.subarray(4000,5216)).digest("hex"),expected,sample);
    }
});
