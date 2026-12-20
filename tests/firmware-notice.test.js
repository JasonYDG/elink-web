"use strict";
// These fixtures exercise the 1.5.63 upgrade console and its original package.
const localeContext = require("./locale-context.cjs");
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const root=path.join(__dirname,".."),source=fs.readFileSync(path.join(root,"v1/app.js"),"utf8"),html=fs.readFileSync(path.join(root,"legacy-1.5.63.html"),"utf8"),config=JSON.parse(fs.readFileSync(path.join(root,"v1/config.json"),"utf8"));
const line=name=>source.split(/\r?\n/).find(s=>s.startsWith("function "+name+"("));
function node(tag="div") {return {tag,children:[],dataset:{},hidden:false,value:"",textContent:"",classList:{toggle(){}},setAttribute(){},getAttribute(){},append(...items){this.children.push(...items);},querySelectorAll(selector){return selector==="[data-address]"?this.children.filter(c=>c.dataset.address):[];},scrollIntoView(){this.scrolled=true;}};}

test("the current firmware is available in the manual OTA panel",()=>{
    const button=html.match(/<button id="ota-online"[^>]*>/)[0];
    assert.match(button,/data-package="firmware\/ELink-1\.5\.63\.ota\.json" data-version="1\.5\.63"/);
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
        ELinkProtocol:require("../v1/protocol.js"),$:id=>elements[id],document:{createElement:node},state:{devices:screens,jobs:[]},targets:new Set(),batching:false,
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
    const protocol=require("../v1/protocol.js"),theme=node(),color=node(),image=node(),field=node();
    const elements={"calendar-theme":theme,"date-color":color,"week-layout-field":node(),"week-layout":{value:"auto"},"date-color-field":field,"large-date-preview":image};
    const thumb=node(), state={}, draws=new Map();
    const c={ELinkProtocol:protocol,$:id=>elements[id],firmwareVersions:config.firmware_versions,visiblePagePreviews:new Set(),
        calendarDisplayZone:()=>"Europe/Berlin",ELinkPanelPreview:{
            show(image,mode,zone,english,mv,instant){assert.equal(zone,"Europe/Berlin");assert.ok(Number.isFinite(+instant));draws.set(image,mode);},
            cancel(image){draws.delete(image);}},
        selected:()=>({state}),document:{querySelector:selector=>selector.includes("~ img")?thumb:{value:"calendar"}}};
    localeContext(c);
    vm.runInContext(line("pageAction")+"\n"+source.slice(source.indexOf("function usesClassicCalendar("),source.indexOf("function pageControls()")),c);
    theme.value="calendar";c.largeDatePreview();assert.equal(draws.size,0);
    c.visiblePagePreviews.add(thumb);c.visiblePagePreviews.add(image);
    for(const [key,layout] of Object.entries(protocol.largeDates)){
        assert.ok(html.includes('value="'+layout.theme+'"'));
        theme.value=layout.theme;color.value=layout.red?"red":"black";c.largeDatePreview();
        assert.equal(c.pageAction(),key);assert.equal(field.hidden,false);assert.equal(image.hidden,false);
        assert.equal(protocol.largeDateMode(layout.mode),layout);
        assert.equal(draws.get(image),layout.mode);
    }
    theme.value="calendar";c.largeDatePreview();assert.equal(draws.get(thumb),3);assert.equal(draws.get(image),3);
    vm.runInContext('ELinkI18n.select("en")',c);
    c.largeDatePreview();assert.equal(draws.get(thumb),17);assert.equal(draws.get(image),17);
    theme.value="photo_calendar";c.largeDatePreview();assert.equal(image.hidden,true);
    assert.equal(draws.get(image),undefined);
});
