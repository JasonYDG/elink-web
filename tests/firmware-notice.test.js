"use strict";
const localeContext = require("./locale-context.cjs");
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const root=path.join(__dirname,".."),source=fs.readFileSync(path.join(root,"app.js"),"utf8"),html=fs.readFileSync(path.join(root,"index.html"),"utf8"),config=JSON.parse(fs.readFileSync(path.join(root,"config.json"),"utf8"));
const line=name=>source.split(/\r?\n/).find(s=>s.startsWith("function "+name+"("));
const upgradeSource=source.slice(source.indexOf("function firmwareUpgrade("),source.indexOf("function fleet("));
function node(tag="div") {return {tag,children:[],dataset:{},hidden:false,value:"",textContent:"",classList:{toggle(){}},setAttribute(){},getAttribute(){},append(...items){this.children.push(...items);},querySelectorAll(selector){return selector==="[data-address]"?this.children.filter(c=>c.dataset.address):[];},scrollIntoView(){this.scrolled=true;}};}

test("upgrade notice compares the read firmware to the actual online OTA target",()=>{
    const ota=html.match(/id="ota-online"[^>]*data-package="([^"]+)"[^>]*data-version="([^"]+)"/);assert.ok(ota);
    const pack=JSON.parse(fs.readFileSync(path.join(root,ota[1]),"utf8"));assert.equal(ota[2],pack.version);assert.equal(config.firmware_versions[pack.firmware_id],pack.version);
    const c={$:()=>({dataset:{version:ota[2]}}),firmwareVersions:{...config.firmware_versions,future:"1.5.42"}};localeContext(c);vm.runInContext(upgradeSource,c);
    for(const id of Object.keys(config.firmware_versions).filter(id=>id!==pack.firmware_id)){
        assert.match(c.firmwareUpgrade({protocol:1,firmware_id:id}),/旧固件.*1\.5\.41.*大写 UPDATE/);
    }
    assert.match(c.firmwareUpgrade({protocol:1,firmware_id:"9c096ccc",capabilities_stale:true}),/旧固件.*大写 UPDATE/);
    assert.match(c.firmwareUpgrade({protocol:0}),/原厂固件.*先有线安装.*UPDATE/);
    for(const s of [{protocol:1,firmware_id:pack.firmware_id},{protocol:1,firmware_id:"future"},{protocol:1,firmware_id:"unknown"},{}])assert.equal(c.firmwareUpgrade(s),"");
});

test("settings select dark by default while preserving saved or read explicit choices",()=>{
    const elements=Object.fromEntries(["refresh-mode","full-every","refresh-minutes","clock-timezone","advertise-minutes","connection-mode","window-seconds"].map(id=>[id,node()]));elements["refresh-minutes"].options=[{value:"5"}];
    let device;const c={$:id=>elements[id],selected:()=>device,updateClockPreview(){},minuteWarning(){},connectionMode(){},showSaved(){},Math};localeContext(c);vm.runInContext(line("loadSettings"),c);
    for(const [settings,state,expected] of [[{},{},2],[{mode:0},{},2],[{mode:1},{mode:2},1],[{mode:2},{mode:1},2],[{},{mode:1},1],[{},{mode:2},2]]){
        device={settings,state};c.loadSettings();assert.equal(elements["refresh-mode"].value,expected);
    }
});

test("card upgrade link selects its device without queuing OTA and respects ongoing work",()=>{
    const elements={fleet:node(),device:node(),"fleet-count":node(),"ota-panel":node(),"ota-online":{dataset:{version:"1.5.31"}}},chosen=[];let busy=false;
    const c={$:id=>elements[id],firmwareVersions:config.firmware_versions,targets:new Set(),batching:false,state:{devices:[{address:"old",name:"Old",state:{protocol:1,firmware_id:"9c096ccc"},updated:1},{address:"current",name:"Current",state:{protocol:1,firmware_id:"f9a128cd"},updated:1}],jobs:[]},document:{createElement:node},pageAction:()=>"default",pending:()=>false,modeLabel:()=>"默认界面",pageIssue:()=>"",pageControls(){},selectDevice:a=>chosen.push(a),operationBusy:()=>busy};
    localeContext(c);vm.runInContext(upgradeSource+source.slice(source.indexOf("function fleet(){"),source.indexOf("function liveJobs(){")),c);c.fleet();
    const [old,current]=elements.fleet.children;assert.equal(old.view.upgrade.hidden,false);assert.match(old.view.upgrade.textContent,/旧固件.*1\.5\.31/);assert.equal(current.view.upgrade.hidden,true);
    let prevented=false;old.view.upgrade.onclick({preventDefault(){prevented=true;}});assert.equal(prevented,true);assert.deepEqual(chosen,["old"]);assert.equal(elements["ota-panel"].scrolled,true);
    busy=true;old.view.upgrade.onclick({preventDefault(){}});assert.deepEqual(chosen,["old"]);assert.equal(c.state.jobs.length,0);
});

test("calendar selector previews all four firmware layouts through the normal page control",()=>{
    const protocol=require("../protocol.js"),theme=node(),color=node(),image=node(),field=node();
    const elements={"calendar-theme":theme,"date-color":color,"date-color-field":field,"large-date-preview":image};
    const thumb=node(), state={};
    const c={ELinkProtocol:protocol,$:id=>elements[id],firmwareVersions:config.firmware_versions,
        selected:()=>({state}),document:{querySelector:selector=>selector.includes("~ img")?thumb:{value:"calendar"}}};
    localeContext(c);
    vm.runInContext(line("pageAction")+"\n"+source.slice(source.indexOf("function usesClassicCalendar("),source.indexOf("function pageControls()")),c);
    for(const [key,layout] of Object.entries(protocol.largeDates)){
        assert.ok(html.includes('value="'+layout.theme+'"'));
        theme.value=layout.theme;color.value=layout.red?"red":"black";c.largeDatePreview();
        assert.equal(c.pageAction(),key);assert.equal(field.hidden,false);assert.equal(image.hidden,false);
        assert.equal(protocol.largeDateMode(layout.mode),layout);
        assert.equal(image.src,layout.preview.replace("-1.5.31","").replace(".png","-1.5.40.png"));assert.ok(fs.existsSync(path.join(root,image.src)));
    }
    for(const key of ["calendar","photo_calendar"]){
        theme.value=key;c.largeDatePreview();assert.equal(image.hidden,false);assert.ok(fs.existsSync(path.join(root,image.src)));assert.equal(field.hidden,true);assert.equal(c.pageAction(),key);
    }
    vm.runInContext('ELinkI18n.select("en")',c);
    theme.value="calendar";state.calendar_en=true;state.compact_english_calendar=true;
    for(const [id,preview] of [[undefined,"page-calendar-en-1.5.40.png"],["9eec94a2","page-calendar-en-1.5.40.png"],["1478bc3e","page-calendar-en-1.5.39.png"],["a8832072","page-calendar-en-basic.png?v=1.5.38"],["cd7f3e0e","page-calendar-en-1.5.37.png"]]){
        state.firmware_id=id;c.largeDatePreview();
        assert.equal(image.src,preview);assert.equal(thumb.src,preview);
        assert.ok(fs.existsSync(path.join(root,preview.split("?")[0])));
    }
});
