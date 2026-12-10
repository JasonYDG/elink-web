"use strict";
const localeContext = require("./locale-context.cjs");
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const root=path.join(__dirname,".."),source=fs.readFileSync(path.join(root,"app.js"),"utf8"),html=fs.readFileSync(path.join(root,"index.html"),"utf8"),config=JSON.parse(fs.readFileSync(path.join(root,"config.json"),"utf8"));
const line=name=>source.split(/\r?\n/).find(s=>s.startsWith("function "+name+"("));
function node(tag="div") {return {tag,children:[],dataset:{},hidden:false,value:"",textContent:"",classList:{toggle(){}},setAttribute(){},getAttribute(){},append(...items){this.children.push(...items);},querySelectorAll(selector){return selector==="[data-address]"?this.children.filter(c=>c.dataset.address):[];},scrollIntoView(){this.scrolled=true;}};}

test("the current firmware is available in the manual OTA panel",()=>{
    const button=html.match(/<button id="ota-online"[^>]*>/)[0];
    assert.match(button,/data-package="firmware\/elink213-1\.5\.48-dual\.elink-update\.json" data-version="1\.5\.48"/);
    assert.doesNotMatch(button,/\bhidden\b|\bdisabled\b/);
    const panel=html.match(/<article id="ota-panel"[\s\S]*?<\/article>/)[0];
    assert.match(panel,/<ol[\s\S]*加载在线固件[\s\S]*开始蓝牙 OTA[\s\S]*大写 UPDATE[\s\S]*<\/ol>/);
});

test("only known older firmware offers an upgrade and the button selects that screen",()=>{
    const elements=Object.fromEntries(["fleet","fleet-count","device","ota-online","ota-panel"].map(id=>[id,node()]));
    const online=elements["ota-online"].dataset;
    online.package="firmware/elink-bwr-1.5.48.elink-update.json";
    online.version="1.5.48";
    const panel=elements["ota-panel"];
    panel.focus=()=>{panel.focused=true;};
    const screens=[
        {address:"old",state:{protocol:1,firmware_id:"older"}},
        {address:"current",state:{protocol:1,firmware_id:"c6d8ed1d"}},
        {address:"new",state:{protocol:1,firmware_id:"newer"}},
        {address:"unknown",state:{protocol:1}},
        {address:"unsupported",state:{firmware_id:"older"}},
    ];
    const selections=[];
    const c={
        $:id=>elements[id],document:{createElement:node},state:{devices:screens,jobs:[]},targets:new Set(),batching:false,
        firmwareVersions:{...config.firmware_versions,older:"1.5.9",newer:"1.5.100"},
        pageAction:()=>"default",modeLabel:()=>"",pageIssue:()=>"",pending:()=>false,pageControls(){},
        selectDevice:address=>selections.push(address),
    };
    localeContext(c);
    vm.runInContext(source.slice(source.indexOf("function fleet()"),source.indexOf("function liveJobs()")),c);
    c.fleet();
    const notices=elements.fleet.children.map(card=>card.view.firmwareNotice);
    assert.deepEqual(notices.map(notice=>notice.hidden),[false,true,true,true,true]);
    assert.match(notices[0].textContent,/可升级至固件 1\.5\.48/);
    vm.runInContext('ELinkI18n.select("en")',c);
    c.fleet();
    assert.equal(notices[0].textContent,"Firmware 1.5.48 available");
    notices[0].onclick();
    assert.deepEqual(selections,["old"]);
    assert.equal(panel.focused,true);
    assert.equal(panel.scrolled,true);

    delete online.package;
    c.fleet();
    assert.equal(notices[0].hidden,true);
    online.package="firmware/elink-bwr-1.5.48.elink-update.json";
    screens[0].state.firmware_id="c6d8ed1d";
    c.fleet();
    assert.equal(notices[0].hidden,true);
});

test("settings select dark by default while preserving saved or read explicit choices",()=>{
    const elements=Object.fromEntries(["refresh-mode","full-every","refresh-minutes","clock-timezone","advertise-minutes","connection-mode","window-seconds"].map(id=>[id,node()]));elements["refresh-minutes"].options=[{value:"5"}];
    let device;const c={$:id=>elements[id],selected:()=>device,updateClockPreview(){},minuteWarning(){},connectionMode(){},showSaved(){},Math};localeContext(c);vm.runInContext(line("loadSettings"),c);
    for(const [settings,state,expected] of [[{},{},2],[{mode:0},{},2],[{mode:1},{mode:2},1],[{mode:2},{mode:1},2],[{},{mode:1},1],[{},{mode:2},2]]){
        device={settings,state};c.loadSettings();assert.equal(elements["refresh-mode"].value,expected);
    }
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
        const suffix="-1.5.46.png";
        assert.equal(image.src,layout.preview.replace("-1.5.31","").replace(".png",suffix));assert.ok(fs.existsSync(path.join(root,image.src)));
    }
    for(const key of ["calendar","photo_calendar"]){
        theme.value=key;c.largeDatePreview();assert.equal(image.hidden,false);assert.ok(fs.existsSync(path.join(root,image.src)));assert.equal(field.hidden,true);assert.equal(c.pageAction(),key);
        if(key==="calendar")assert.equal(image.src,"page-calendar-1.5.48.png");
    }
    vm.runInContext('ELinkI18n.select("en")',c);
    theme.value="calendar";state.calendar_en=true;state.compact_english_calendar=true;
    for(const [id,preview] of [[undefined,"page-calendar-en-1.5.48.png"],["c6d8ed1d","page-calendar-en-1.5.48.png"],["4e0b27e3","page-calendar-en-1.5.46.png"],["1c2d59fe","page-calendar-en-1.5.46.png"],["8e31d783","page-calendar-en-1.5.45.png"],["9eec94a2","page-calendar-en-1.5.40.png"],["1478bc3e","page-calendar-en-1.5.39.png"],["a8832072","page-calendar-en-basic.png?v=1.5.38"],["cd7f3e0e","page-calendar-en-1.5.37.png"]]){
        state.firmware_id=id;c.largeDatePreview();
        assert.equal(image.src,preview);assert.equal(thumb.src,preview);
        assert.ok(fs.existsSync(path.join(root,preview.split("?")[0])));
    }
});
