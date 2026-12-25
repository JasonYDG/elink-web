"use strict";
const $=id=>document.getElementById(id);
const base=new URL(".",location.href).pathname;
const resource=path=>ELinkLocal.resource(path);
let firmwareVersions={};
let token="", state={devices:[],templates:[],jobs:[],plans:[],reminders:[]}, upload="", previewSequence=0, otaPackage=null, editingTemplate="", previewTimer=null,editingReminder="",reminderPreviewSequence=0;
const targets=new Set();let batching=false,noticeJobIds=[],settingsJob="",batchResults=[];
const visiblePagePreviews=new Set();
const renderStaticLanguage=ELinkI18n.bindPage();
let labels,actions;
function translateActionLabels(){
    labels={queued:ui("排队中"),waiting:ui("等待设备连接"),running:ui("执行中"),awaiting_display:ui("等待刷新完成"),succeeded:ui("已完成"),failed:ui("失败"),delivery_unknown:ui("结果待核对"),cancelled:ui("已取消")};
    actions={...Object.fromEntries(Object.entries(ELinkProtocol.largeDates).map(([key,v])=>[key,ui("大字日历 {0}", ELinkI18n.diagnostic(v.title))])),album:ui("保存离线图库"),album_rotation:ui("设置自动换图"),album_stop:ui("停止离线轮播"),album_show:ui("手动切换卡槽"),album_read:ui("读取卡槽原图"),probe:ui("读取状态"),sync:ui("同步时间"),api:ui("API 推送"),default:ui("默认界面"),resume:ui("新版时钟"),daily:ui("每日英语"),week_zh:ui("周历"),week_en:ui("周历"),calendar:ui("设备月历"),settings:ui("保存设置"),publish:ui("发送图片"),photo_calendar:ui("图片日历"),reminder:ui("离线任务提醒"),overview:ui("今日任务汇总"),ota:ui("蓝牙 OTA")};
}

function calendarZone(){
    const choice=$("calendar-zone").value;
    return ELinkProtocol.validZone(choice==="custom"?$("calendar-zone-custom").value.trim():choice);
}
function calendarDisplayZone(){return ELinkI18n.language==="en"?calendarZone():$("clock-timezone").value||"local";}
function calendarZonePayload(){return {clock_timezone:calendarDisplayZone()};}
function initCalendarZones(){
    const menu=$("calendar-zone"),custom=$("calendar-zone-custom");
    const clock=$("clock-timezone");
    let zones=[];
    try{zones=Intl.supportedValuesOf("timeZone");}catch{}
    const clockZones=new Set([...clock.options].map(o=>o.value));
    const listed=new Set([...menu.options].map(option=>option.value));
    for(const zone of new Set(["UTC","Europe/Berlin","Asia/Shanghai","America/New_York",...zones])){
        if(!clockZones.has(zone))clock.add(new Option(zone.replaceAll("_"," "),zone));
        if(!listed.has(zone))menu.add(new Option(zone.replaceAll("_"," "),zone),menu.lastElementChild);
    }
    let saved="local";
    try{saved=ELinkProtocol.validZone(localStorage.getItem("elink-calendar-zone")||saved);}catch{}
    if(![...menu.options].some(o=>o.value===saved)){menu.value="custom";custom.value=saved;}
    else menu.value=saved;
    function update(){
        $("calendar-zone-custom-field").hidden=menu.value!=="custom";
        let zone;try{zone=calendarZone();custom.setCustomValidity("");}catch(e){custom.setCustomValidity(ELinkI18n.diagnostic(e.message));}
        const hint=$("calendar-zone-hint");
        hint.hidden=!zone||ELinkProtocol.europeanClock(zone)||zone==="UTC";

        if(zone)try{localStorage.setItem("elink-calendar-zone",zone);}catch{}
        return zone;
    }
    menu.onchange=custom.oninput=()=>{update();largeDatePreview();showSaved();};
    update();
}
function updateClockPreview(){
    const zone=$("clock-timezone").value||"local",english=ELinkProtocol.englishClock(zone,ELinkI18n.language);
    $("clock-page-summary").textContent=ui(english?"AM / PM · 星期 · 西方节日":"AM / PM · 农历 · 节气");
    const image=$("clock-page-preview");
    if(visiblePagePreviews.has(image))ELinkPanelPreview.show(image,0,zone,english,selected()?.state?.battery_mv,undefined,usesYellowPaper(selected()?.state));
    const hint=$("clock-zone-hint");
    hint.hidden=!english;
    hint.textContent=ui("英文时钟在节日当天显示 TODAY，平日显示下一个节日的日期和名称。");
    if(english&&zone!=="UTC"&&!ELinkProtocol.europeanClock(zone))hint.textContent+=" "+ui("该时区的时间按校时当天换算。在当地夏令时切换后，请重新校时。");
}
function setCalendarLanguage(theme){
    updateClockPreview();
    $("calendar-zone-field").hidden=ELinkI18n.language!=="en";
    $("calendar-zone-hint").textContent=ui("该时区的时间按校时当天换算。在当地夏令时切换后，请重新校时。");
    const english=ELinkI18n.language==="en",menu=$("calendar-theme");
    for(const opt of menu.options||[]){
        const localized=opt.value.startsWith("large_");
        opt.hidden=opt.disabled=localized && (english!==opt.value.endsWith("_en"));
    }
    if(theme?.startsWith("large_")){
        if(english&&!theme.endsWith("_en"))theme+="_en";
        if(!english&&theme.endsWith("_en"))theme=theme==="large_en"?"large_d":theme.slice(0,-3);
        if(theme==="large_b")theme="large_d";
    }
    if(theme==="week_en"||theme==="week_zh")theme="weekly";
    menu.value=theme||(english?"large_en":"calendar");
}

renderStaticLanguage();
initCalendarZones();
translateActionLabels();
setCalendarLanguage();

const unfinished=["queued","waiting","running","awaiting_display"];
let deviceRequests=0,operationAwaiting=false,operationEpoch=0,refreshSequence=0;
function operationBusy(ignoreAddress){return deviceRequests>0||operationAwaiting||!!state.operation?.busy||state.jobs.some(j=>unfinished.includes(j.status)&&!(ignoreAddress&&j.address===ignoreAddress&&["queued","waiting"].includes(j.status)));}
// Top actions, release notice and searchable help.
function screenReady(d){
    return !!d && otaLinkReady(d) && d.state?.protocol===1;
}
function builtInVersion(s){
    const info=$("ota-online").dataset;
    return s?.hardware_code===3?info.daVersion:[1,5].includes(s?.hardware_code)?info.version:"";
}
function needsStable(d){
    const s=d?.state,v=firmwareVersions[s?.firmware_id];
    return !!(v&&Object.values(upgradeTargets).some(o=>o.hardware===s.hardware_code&&o.source.includes(s.firmware_id))&&ELinkProtocol.otaBoard(s,firmwareVersions)&&v.localeCompare(builtInVersion(s),"en",{numeric:true})<0);
}
function renameGuidance(d,available,locked){
    const panel=$("rename-panel"),note=$("release-note");
    note.hidden=!(d?needsStable(d):state.devices.some(needsStable));
    $("name-prompt").hidden=available;
    $("rename").disabled=$("rename-close").disabled=editingName;
    $("rename-target").textContent=d?screenName(d.address):"";
    for(const button of $("fleet").querySelectorAll(".card-rename")){
        const address=button.closest("[data-address]").dataset.address;
        button.setAttribute("aria-expanded",String(!panel.hidden&&d?.address===address));
    }
    if(panel.hidden||available)return;
    let msg,action="list",label="查看设备列表";
    if(!state.devices.length){msg="先搜索并连接一台屏幕，再修改名称。";action="scan";label="搜索并连接屏幕";}
    else if(!d){msg="请只勾选要改名的那一台屏幕。";}
    else if(!screenReady(d)){msg="请先连接所选屏幕并读取状态。";action="connect";label="连接这台屏幕";}
    else if(needsStable(d)&&!d.state.ble_name){msg="未读取到蓝牙名称，请重新读取状态。";action="probe";label="读取所选屏幕状态";}
    else{msg="暂时无法确认此设备是否支持改名，请读取状态。";action="probe";label="读取所选屏幕状态";}
    $("name-reason").textContent=ui(msg);
    $("name-next").textContent=ui(label);
    $("name-next").disabled=!!locked;
    $("name-next").onclick=()=>action==="connect"?perform($("name-next"),async()=>{
        const address=d.address;
        await connectScreen(address);
        if(targets.size===1&&targets.has(address)&&otaLinkReady(selected()))showRename(true);
    }):guideAction(action);
}
function showRename(on){
    $("rename-panel").hidden=!on;
    $("rename").setAttribute("aria-expanded",String(on));
    connectionLocks();
    if(on)$("rename-panel").scrollIntoView({block:"center"});
    if(on&& !$("name-editor").hidden){$("name-tail").focus({preventScroll:true});$("name-tail").select();}
}
function filterGuide(){
    const q=$("guide-find").value.trim().toLowerCase();
    let count=0;
    for(const topic of document.querySelectorAll(".guide-topic")){
        topic.hidden=!!q&&!topic.textContent.toLowerCase().includes(q);
        if(!topic.hidden)count++;
        if(q)topic.open=!topic.hidden;
        else if(topic.dataset.found)topic.open=false;
        topic.dataset.found=q;
    }
    $("guide-empty").hidden=count>0;
    $("connection-help").hidden=!!q&&!$("connection-help").textContent.toLowerCase().includes(q);
    if(!$("connection-help").hidden)$("guide-empty").hidden=true;
}
function guideAction(action){
    const topic=$("guide-"+action);
    if(topic){
        $("guide-find").value="";filterGuide();openTab("help");
        topic.open=true; topic.scrollIntoView({block:"start"});topic.querySelector("summary").focus({preventScroll:true});return;
    }
    if(["content","backup","reminders","history"].includes(action)){openTab(action);return;}
    openTab("screens");
    if(action==="rename"){showRename(true);return;}
    if(action==="ota"){$("go-ota").click();return;}
    if(action==="scan"){$("scan").scrollIntoView({block:"center"});$("scan").click();return;}
    if(action==="probe"){$("probe-selected").click();return;}
    if(action==="list"){$("fleet").scrollIntoView({block:"center"});return;}
    $("display-controls").scrollIntoView({block:"start"});
}
$("rename").onclick=()=>showRename($("rename-panel").hidden);
$("rename-close").onclick=()=>showRename(false);
$("rename-panel").addEventListener("keydown",e=>{if(e.key==="Escape"&&!editingName)showRename(false);});
$("guide-find").oninput=filterGuide;
for(const b of document.querySelectorAll("[data-guide]"))b.onclick=()=>guideAction(b.dataset.guide);

// Web NFC is opt-in. Never read record contents or serial numbers into the UI or storage.
let endNfcCheck=null;
function cancelNfcCheck(){if(endNfcCheck)endNfcCheck();}
$("nfc-check").onclick=async()=>{
    const button=$("nfc-check"),status=$("nfc-result"),stop=$("nfc-stop");
    if(endNfcCheck)return;
    if(!window.isSecureContext||!("NDEFReader" in window)){
        status.textContent=ui("此浏览器无法检测。请用支持 NFC 的安卓手机，在 Chrome 中打开安全网页。");return;
    }
    const controller=new AbortController();
    let timer;
    const finish=msg=>{
        if(!endNfcCheck||controller.signal.aborted)return;
        clearTimeout(timer);endNfcCheck=null;
        controller.abort();button.disabled=false;stop.hidden=true;
        status.textContent=msg?ui(msg):"";
    };
    endNfcCheck=()=>finish("");
    button.disabled=true;stop.hidden=false;
    status.textContent=ui("请允许读取 NFC，然后把手机背面贴近屏幕背面。");
    try{
        const reader=new NDEFReader();
        reader.onreading=()=>finish("已读到 NDEF 标签。这只能确认手机能读标签，无法判断它能否唤醒蓝牙。");
        reader.onreadingerror=()=>finish("未读出标准记录。请移开其他卡片后重试，或用手机的标签信息工具核对芯片。");
        await reader.scan({signal:controller.signal});
        if(!controller.signal.aborted)timer=setTimeout(()=>finish("未检测到标准记录。空标签、非标准格式或天线位置都可能影响结果。"),15000);
    }catch(e){
        if(!controller.signal.aborted)finish("未能启动检测。请检查手机的 NFC 开关和网页读取权限。");
    }
};
$("nfc-stop").onclick=cancelNfcCheck;
$("guide-nfc").ontoggle=()=>{if(!$("guide-nfc").open)cancelNfcCheck();};
document.addEventListener("visibilitychange",()=>{if(document.hidden)cancelNfcCheck();});
window.addEventListener("pagehide",cancelNfcCheck);


let editingName=false;
function showNameEditor(locked){
    const panel=$("name-editor"), input=$("name-tail");
    const d=targets.size===1?selected():null;
    const supported=d&&otaLinkReady(d)&&[1,3,5].includes(d.state?.hardware_code)&&d.state.firmware_id!=="ad009a3f"&&["1.5.62","1.5.63","1.5.64","1.5.65","1.5.66","1.5.67","2.0.0","2.0.1","2.0.2","3.0.2","3.0.3","3.0.4","3.0.5","3.0.6","3.0.7","3.0.8"].includes(firmwareVersions[d.state.firmware_id]);
    const prefix=supported&&d.state.hardware_code===5?"ELINK-BWRY-":"ELINK-BWR-";
    const full=d?.state?.ble_name||"";
    panel.hidden=!supported||!full.startsWith(prefix);
    renameGuidance(d,!panel.hidden,locked);
    if(panel.hidden){panel.dataset.current="";return;}
    const current=d.address+"/"+full;
    if(panel.dataset.current!==current){
        panel.dataset.current=current;
        $("name-prefix").textContent=prefix;
        input.value=full.slice(prefix.length);
        $("name-feedback").textContent="";
    }
    $("name-length").textContent=input.value.length+"/10";
    input.disabled=editingName||locked;
    $("name-save").disabled=input.disabled||!input.validity.valid||prefix+input.value===full;
    $("name-reset").disabled=input.disabled;
}
$("name-tail").oninput=()=>{ $("name-feedback").textContent="";connectionLocks(); };
$("name-tail").addEventListener("paste",event=>{
    const value=event.clipboardData?.getData("text");
    if(value==null)return;
    const input=event.target, next=input.value.slice(0,input.selectionStart)+value+input.value.slice(input.selectionEnd);
    if(!/^[A-Za-z0-9]{1,10}$/.test(next)){
        event.preventDefault();
        $("name-feedback").textContent=ui("请输入 1～10 位英文字母或数字");
    }
});
async function applyName(reset){
    if(editingName)return;
    const d=singleDevice(),value=reset?null:$("name-tail").value;
    editingName=true;connectionLocks();
    try{
        const name=await ELinkBLE.setSuffix(d.address,value);
        await refresh();
        if(targets.size===1&&targets.has(d.address)){
            $("name-tail").value=name.slice(d.state.hardware_code===5?11:10);
            $("name-feedback").textContent=ui("已确认 {0}。断开后将以此名称广播。",name);
            $("portable-status").textContent=ui("已连接 {0} · 本机蓝牙", name);
        }
    }catch(e){$("name-feedback").textContent=ELinkI18n.diagnostic(e.message);}
    finally{editingName=false;connectionLocks();}
}
let lampBusy=false,lampNotice="",lampOwner="",lampTimeout,lampChoice=1,lampMap=[];
const lampNames={red:"红灯",green:"绿灯",blue:"蓝灯",yellow:"黄灯",white:"白灯",none:"不亮"};
const lampButtons=[...$("lamp-swatches").querySelectorAll("button")];
const lampInputs=[];
const lampKey=(address,kind)=>"elink-light-"+kind+"/"+address;
function lampDefaults(s){
    // Verified on ZKC21V fa7cf2b5, ZKC21B 84f3a11e and ZKC21S b45fd75c.
    if([1,5].includes(s?.hardware_code)&&ELinkProtocol.lampChannels(s)===3)return ["green","red","blue"];
    if(s?.hardware_code===3)return ["red","green","blue"];
    return ["green","",""];
}
function lampLoad(d){
    lampMap=lampDefaults(d.state);
    lampChoice=1;
    try{
        const data=JSON.parse(localStorage.getItem(lampKey(d.address,"colors")));
        const channel=Number(localStorage.getItem(lampKey(d.address,"choice")));
        if(Array.isArray(data))for(let i=0;i<3;i++){
            if(typeof data[i]==="string"&&Object.hasOwn(lampNames,data[i]))lampMap[i]=data[i];
        }
        if(Number.isInteger(channel)&&channel>0&&channel<=3)lampChoice=channel;
    }catch{}
}
function lampPick(channel){
    if(lampBusy||!lampOwner)return;
    lampChoice=channel;
    try{localStorage.setItem(lampKey(selected().address,"choice"),String(channel));}
    catch{message(ui("灯色未保存，请检查浏览器设置。"),true);}
    connectionLocks();
}
for(let i=0;i<3;i++){
    const channel=i+1;
    lampButtons[i].onclick=()=>lampPick(channel);
    const row=document.createElement("div"),label=document.createElement("label"),picker=document.createElement("select"),test=document.createElement("button");
    label.textContent=ui("灯 "+channel);
    label.htmlFor=picker.id="lamp-map-"+channel;
    picker.add(new Option(ui("未标记"),""));
    for(const [color,name] of Object.entries(lampNames))picker.add(new Option(ui(name),color));
    test.type="button";test.textContent=ui("试闪");test.setAttribute("aria-label",ui("试闪灯 {0}",channel));
    test.onclick=()=>useLamp(singleDevice().address,"test",channel);
    row.append(label,picker,test);$("lamp-map-rows").append(row);
    lampInputs.push(picker);
}
function lampRefresh(locked){
    const d=targets.size===1?selected():null,s=d?.state,connected=otaLinkReady(d);
    const owner=connected?d.address+"/"+s?.firmware_id:"",count=connected?ELinkProtocol.lampChannels(s):0;
    if(lampOwner!==owner){
        lampOwner=owner;lampNotice="";clearTimeout(lampTimeout);
        if($("lamp-colors").open)$("lamp-colors").close();
        if(connected)lampLoad(d);
        $("lamp-seconds").value="3";$("lamp-duty").value="1";
    }
    const canFind=connected&&ELinkProtocol.canLocate(s),ready=connected&&count>0;
    const active=lampMap.map((v,i)=>v&&v!=="none"&&i<count?i+1:0).filter(Boolean);
    if(!active.includes(lampChoice))lampChoice=active[0]||0;
    const disabled=locked||lampBusy||!connected||editingName;
    for(const node of document.querySelectorAll(".light-panel button, .light-panel select"))node.disabled=disabled;
    for(const [i,btn] of lampButtons.entries()){
        const c=lampMap[i],visible=active.includes(i+1);
        btn.hidden=!visible;
        if(!visible)continue;
        btn.dataset.color=c;
        const title=ui(lampNames[c]);
        const text=active.filter(ch=>lampMap[ch-1]===c).length>1?title+" "+(i+1):title;
        if(btn.lastChild.textContent!==text)btn.lastChild.textContent=text;
        btn.setAttribute("aria-pressed",String(lampChoice===i+1));
        btn.title=ui("灯 "+(i+1))+" · "+title;
    }
    $("lamp-config").hidden=count!==3;
    $("lamp-controls").hidden=!ready;
    $("lamp-locate").hidden=connected&&!canFind;
    $("lamp-locate").disabled=disabled||!!count&&!lampChoice;
    $("lamp-on").disabled=disabled||!lampChoice;
    $("lamp-channel-row").hidden=!active.length;
    $("lamp-update").hidden=!connected||!!count||!ELinkProtocol.otaBoard(s,firmwareVersions);
    const msg=!connected?ui("连接并选中一台屏幕后可控制指示灯。"):
        !count?ui("请升级固件以控制灯光。"):
        !lampChoice?ui("请在校色中试闪并标记可用的灯。"):
        count===3&&lampMap.some(c=>!c)?ui("点校色，逐路试闪并确认实际颜色。"):
        count===1?ui("当前固件仅开放一路指示灯。"):ui("识别时按所选灯色短闪三次。");
    if($("lamp-state").textContent!==(lampNotice||msg))$("lamp-state").textContent=lampNotice||msg;
    if($("lamp-colors").open){
        $("lamp-cancel").disabled=false;
        $("lamp-test-result").textContent=lampNotice;
    }
}
$("lamp-config").onclick=()=>{
    const d=singleDevice();
    if(!otaLinkReady(d)||ELinkProtocol.lampChannels(d.state)!==3)return;
    $("lamp-map-target").textContent=screenName(d.address);
    lampInputs.forEach((e,i)=>e.value=lampMap[i]);
    $("lamp-test-result").textContent="";
    $("lamp-colors").showModal();
};
$("lamp-defaults").onclick=()=>{
    const defaults=lampDefaults(singleDevice().state);
    lampInputs.forEach((e,i)=>e.value=defaults[i]);
};
$("lamp-cancel").onclick=()=>$("lamp-colors").close();
$("lamp-save").onclick=()=>{
    const d=singleDevice();
    if(!otaLinkReady(d)||lampOwner!==d.address+"/"+d.state.firmware_id)return;
    const defaults=lampDefaults(d.state);
    lampMap=lampInputs.map((e,i)=>e.value||defaults[i]);
    try{localStorage.setItem(lampKey(d.address,"colors"),JSON.stringify(lampMap));}
    catch{message(ui("灯色未保存，请检查浏览器设置。"),true);}
    $("lamp-colors").close();connectionLocks();
};
async function useLamp(address,action,trial=0){
    if(lampBusy||operationBusy()||editingName||batching)return;
    lampBusy=true;connectionLocks();
    try{
        const d=state.devices.find(v=>v.address===address);
        if(action==="locate"){
            if(!otaLinkReady(d))await connectScreen(address);
            else if(targets.size!==1||!targets.has(address))selectDevice(address);
        }
        const target=singleDevice(),s=target.state;
        if(target.address!==address||!otaLinkReady(target))throw Error(ui("此屏幕未连接"));
        if(action==="locate"&&!ELinkProtocol.canLocate(s)){
            openTab("firmware");message(ui("这台屏幕需升级固件才能闪灯识别。"));return;
        }
        const off=action==="off",test=action==="test",find=action==="locate",pulse=test||find;
        const count=ELinkProtocol.lampChannels(s);
        const seconds=off?0:pulse?3:Number($("lamp-seconds").value);
        const duty=off?0:pulse?1:Number($("lamp-duty").value);
        const channel=off?0:test?trial:lampChoice;
        if(find&&!count)await ELinkBLE.locate(address);
        else{
            if(!off&&(!channel||channel>count))throw Error(ui("请在校色中试闪并标记可用的灯。"));
            await ELinkBLE.lamp(address,channel,seconds,duty);
        }
        if(lampOwner!==address+"/"+s.firmware_id)return;
        clearTimeout(lampTimeout);
        lampNotice=test?ui("灯 {0} 已收到试闪指令，请观察颜色。",channel):
            find?ui("指示灯短闪三次，画面保持不变。"):off?ui("指示灯已关闭。"):ui("指示灯已开启，{0} 秒后自动熄灭。",seconds);
        $("portable-status").textContent=screenName(address)+" · "+lampNotice;
        const note=$("portable-status").textContent;
        lampTimeout=setTimeout(()=>{
            lampNotice="";
            if($("portable-status").textContent===note)$("portable-status").textContent=ui("已连接 {0} · 本机蓝牙",screenName(address));
            connectionLocks();
        },off||!count?2200:seconds*1000);
    }catch(e){
        clearTimeout(lampTimeout);lampNotice=ELinkI18n.diagnostic(e.message);$("portable-status").textContent=lampNotice;
    }finally{lampBusy=false;connectionLocks();}
}
for(const action of ["on","off","locate"])$("lamp-"+action).onclick=()=>useLamp(singleDevice().address,action);
$("lamp-update").onclick=()=>openTab("firmware");

$("name-save").onclick=()=>applyName(false);
$("name-reset").onclick=()=>applyName(true);
$("name-tail").onkeydown=e=>{if(e.key==="Enter"&&!$("name-save").disabled){e.preventDefault();applyName(false);}};

function connectionLocks(){const busy=operationBusy()||batching,link=typeof portable==="undefined"?null:portable,transport=typeof ELinkBLE==="undefined"?null:ELinkBLE,linking=!link||!transport||deviceRequests>0||!!link.connecting||transport.working()||state.jobs.some(j=>["running","awaiting_display"].includes(j.status));transport?.syncActivation();showNameEditor(busy||linking||lampBusy);lampRefresh(busy||linking);$("tvscan").disabled=$("scan").disabled=busy||linking;for(const id of ["register","manual-address","portable-address"])$(id).disabled=busy||linking;for(const card of $("fleet").querySelectorAll("[data-address]")){const v=card.view,address=card.dataset.address,connected=link?.address===address&&!!link.device?.gatt.connected,waiting=state.jobs.some(j=>j.address===address&&["queued","waiting"].includes(j.status));v.rename.disabled=v.locate.disabled=busy||linking||lampBusy||editingName;v.connect.hidden=!!connected;v.disconnect.hidden=!connected;v.connect.disabled=linking||(busy&&!waiting);v.disconnect.disabled=busy||linking;v.check.disabled=v.inspect.disabled=v.remove.disabled=v.firmwareNotice.disabled=busy||linking;}}
function operationLocks(){renderUpgrade();const busy=operationBusy();$("restore-file").disabled=busy;connectionLocks();for(const id of ["display-controls","reminders","content"]){const panel=$(id);panel.inert=busy;panel.classList.toggle("operation-locked",busy);}$("operation-note").textContent=busy?ui("正在处理，请稍候。排队任务可取消。"):ui("设备控制已就绪。完成结果会保留在这里。");$("live-tasks").setAttribute("data-busy",String(busy));if(typeof updateOperationDialog==="function")updateOperationDialog(busy);}
function pending(address){return state.jobs.some(j=>j.address===address&&unfinished.includes(j.status));}
function pageIssue(d,action){if(action==="daily"&&d.state?.storage_mode===2)return ui("本次只加载了基础字库，无法显示每日英语。");if(action==="daily"&&!ELinkLessons.match(d.state))return ui("请先升级至 1.5.65 并重新读取状态");if(["week_zh","week_en"].includes(action)&&$("week-layout").value==="desk"&&!["1.5.61","1.5.62","1.5.63","1.5.64","1.5.65","1.5.66","1.5.67","2.0.0","2.0.1","2.0.2","3.0.2","3.0.3","3.0.4","3.0.5","3.0.6","3.0.7","3.0.8"].includes(firmwareVersions[d.state?.firmware_id]))return ui("台历式周历需先升级至 1.5.61 并重新读取状态");if(["week_zh","week_en"].includes(action)&&!["1.5.57","1.5.58","1.5.59","1.5.60","1.5.61","1.5.62","1.5.63","1.5.64","1.5.65","1.5.66","1.5.67","2.0.0","2.0.1","2.0.2","3.0.2","3.0.3","3.0.4","3.0.5","3.0.6","3.0.7","3.0.8"].includes(firmwareVersions[d.state?.firmware_id]))return ui("周历需要先升级至 1.5.57 或更新版并重新读取状态");if(pending(d.address))return ui("已有未完成任务");const s=d.state||{};if(action==="reminder"||action==="overview"){const reason=ELinkProtocol.reminderPageError(s);if(reason)return ui(reason);}if(s.capabilities_stale)return ui("网页已更新，请重新读取状态以确认设备能力");if(s.protocol!==1)return ui("请先读取状态或升级固件");if(action==="resume"&&ELinkProtocol.englishClock($("clock-timezone").value,ELinkI18n.language)&&!s.english_clock)return ui("英文节日时钟需要固件 1.5.38，请升级并读取状态");if(ELinkI18n.language==="en"&&(action==="calendar"||action==="photo_calendar"||action==="album"&&pageAction()==="photo_calendar")&&!s.calendar_en)return ui("英文月历和图片日历需要固件 1.5.36，请升级并读取状态");if(action==="api"&&!s.api_page)return ui("API 显示需要 1.5.32 或更新固件，请先升级并读取状态");if(ELinkProtocol.largeDates[action]?.compactEnglish&&!s.compact_english_calendar)return ui("此固件不支持新版英文大字日历");if(ELinkProtocol.largeDates[action]?.red&&!s.large_date_red)return ui("红色日期数字需要 1.5.31 或更新固件，请升级并读取状态");if(ELinkProtocol.largeDates[action]?.theme==="large_en"&&!s.large_date_en)return ui("英文大字日历需要 1.5.29 或更新固件，请升级并读取状态");if(action.startsWith("large_")&&!s.large_date)return ui("大字日历需要 1.5.28 或更新固件，请升级并读取状态");if((action==="album"||action==="album_stop")&&!s.offline_album)return ui("离线图库需要1.5.8，请先升级并读取状态");if(action==="album"&&(s.album?.protocol_version||0)<2)return s.album?ui("保存图库需1.5.8分步写入固件，请升级并读取状态"):ui("请读取状态，确认图库设置");if(action==="album"&&!s.album_minute_tick)return ui("离线轮播需升级1.5.9，修复换图计时");if(action==="photo_calendar"&&!s.photo_calendar_wide)return ui("新版宽图日历需要1.5.9固件");if(action==="album"&&albumSelection.length>(s.album_capacity||4))return ui("此固件最多 {0} 张，请减少选图", s.album_capacity||4);const cap={default:"default_page",resume:"bold_clock",calendar:"embedded_calendar",photo_calendar:"photo_calendar",reminder:"reminder_summary",overview:"reminder_summary"}[action];if(cap&&!s[cap])return action==="photo_calendar"&&["d78aa415","6c3279f4","14271ec2"].includes(s.firmware_id)?ui("请先读取状态以识别图片日历能力"):ui("所选页面需要升级固件");if(action==="photo_calendar"&&!s.photo_calendar_native_digits)return s.firmware_id==="14271ec2"?ui("请先读取状态以识别新版日历"):ui("新图片日历需要1.5.6，请先升级固件");return action==="resume"&&$("clock-timezone").value==="Europe/Amsterdam"&&!s.timezone_clock?ui("欧洲时钟需要 1.3.0 或更新固件，请先升级或读取状态"):"";}
function transferTiming(r){
    if(!Number.isFinite(r?.transfer_seconds))return "";
    const send=r.transfer_seconds.toFixed(1),refresh=(r.refresh_seconds??0).toFixed(1);
    return r.display_pixels_read===false?ui("传图 {0} 秒 · 刷新 {1} 秒",send,refresh):ui("传图 {0} 秒 · 刷新 {1} 秒 · 读回 {2} 秒",send,refresh,(r.readback_seconds??0).toFixed(1));
}
function screenName(address){
    const v=state.devices.find(d=>d.address===address);
    const name=v?.state?.ble_name||v?.name;
    if(name&&!/^web-[0-9a-f]{32}$/i.test(name))return name;
    if(address&&!/^web-[0-9a-f]{32}$/i.test(address))return address;
    return v?ui("屏幕 {0}",state.devices.indexOf(v)+1):ui("未登记屏幕");
}
function screenContent(d){
    const s=d.state||{};
    if(s.display_mode===0&&!s.busy&&s.time_initialized)return ui("时钟");
    if(s.display_mode===2&&!s.busy){
        const alert=state.reminders?.some(r=>r.address===d.address&&r.token!=null&&(r.token&65535)===s.transfer_id);
        return ui(alert?"任务提醒":"图片");
    }
    return modeLabel(s);
}
function modeLabel(s){const layout=ELinkProtocol.largeDateMode(s.display_mode);return s.busy?ui("正在刷新"):s.display_mode===0?(!s.time_initialized?ui("画面待确认"):s.bold_clock?ui("新版时钟"):ui("旧版时钟")):layout?ui("大字日历 · {0}", ELinkI18n.diagnostic(layout.title)):({1:ui("正在接收图片"),2:ui("图片 / 任务提醒"),26:ui("周历 · 经典式"),27:ui("周历 · 台历式"),28:ui("每日英语"),29:ui("TV 令牌"),3:ui("整月月历"),17:ui("英文月历"),18:ui("英文图片日历"),19:ui("英文离线图片日历"),4:ui("默认界面"),5:ui("今日任务汇总"),6:ui("图片日历"),7:ui("离线图片图库"),8:ui("离线图片日历"),33:ui("正在接收 API 推送"),34:ui("API 推送")}[s.display_mode]||ui("待读取"));}
function pageAction(){const page=document.querySelector('[name="page"]:checked').value;if(page!=="calendar")return page;const theme=$("calendar-theme").value;if(theme==="weekly")return ELinkI18n.language==="en"?"week_en":"week_zh";return Object.hasOwn(ELinkProtocol.largeDates,theme)&&$("date-color").value==="red"?theme+"_red":theme;}
function usesClassicCalendar(s){return !!s?.calendar_en&&!s.compact_english_calendar;}
function usesYellowPaper(s){const v=firmwareVersions[s?.firmware_id];return !!(s?.four_color&&v&&v.localeCompare("1.5.54","en",{numeric:true})>=0);}
function nativeCalendarType(s){return usesLargePanelText(s)||["1.5.40","1.5.41","1.5.42","1.5.43","1.5.44","1.5.45"].includes(firmwareVersions[s.firmware_id]);}
function panelPreview(path,s){
    if(usesInsetStatus(s)&&/^page-(calendar(-en)?|clock(-en)?)\.png$/.test(path))
        return path.replace(".png","-1.5.48.png");
    if(path==="page-calendar.png"&&(!s?.firmware_id||s.firmware_id==="4e0b27e3"))return "page-calendar-1.5.47.png";
    if(usesLargePanelText(s))return path.replace("-1.5.31","").replace(".png","-1.5.46.png");
    if(usesNewPanelFonts(s)&&/^page-(clock(-en)?|calendar(-en)?|photo-calendar(-en)?|large-b-red)\.png$/.test(path))
        return path.replace(".png","-1.5.45.png");
    return nativeCalendarType(s)?path.replace("-1.5.31","").replace(".png","-1.5.40.png"):path;}
function largeDatePreview(){
    const theme=pageAction(),choice=ELinkProtocol.largeDates[theme],image=$("large-date-preview");
    $("date-color-field").hidden=!choice;
    $("week-layout-field").hidden=theme!=="week_zh"&&theme!=="week_en";
    const month=theme==="calendar",photo=theme==="photo_calendar";
    image.hidden=!choice&&!month&&!photo;
    const s=selected()?.state;
    const reminderPreview=$("reminder-page-preview");
    const exampleVersion=v=>v?.startsWith("3.")?(s.hardware_code===3?"2.0.1":"2.0.2"):v;
    const reminderImage=s?.firmware_id&&["1.5.58","1.5.59","1.5.60","1.5.61","1.5.62","1.5.63","1.5.64","1.5.65","1.5.66","1.5.67","2.0.0","2.0.1","2.0.2","3.0.2","3.0.3","3.0.4","3.0.5","3.0.6","3.0.7","3.0.8"].includes(firmwareVersions[s.firmware_id])&&[1,3,5].includes(s.hardware_code)?"assets/"+({1:"ZKC21V",3:"ZKC21S",5:"ZKC21B"})[s.hardware_code]+"-reminders-"+exampleVersion(firmwareVersions[s.firmware_id])+".png":usesYellowPaper(s)?"assets/ZKC21B-reminders-1.5.54.png":usesInsetStatus(s)?"page-reminders-1.5.48.png":usesLargePanelText(s)?"page-reminders-1.5.46.png":usesNewPanelFonts(s)?"page-reminders-1.5.45.png":firmwareVersions[s?.firmware_id]==="1.5.44"?"page-reminders-1.5.44.png":"page-reminders.png";
    if(visiblePagePreviews.has(reminderPreview)&&reminderPreview.getAttribute("src")!==reminderImage)reminderPreview.src=reminderImage;
    const thumb=document.querySelector('.page-choices input[value="calendar"] ~ img');
    let zone;
    try {zone=calendarDisplayZone();} catch {zone=null;}
    const english=ELinkI18n.language==="en", calendarMode=english?17:3, instant=new Date();
    if(!zone){ELinkPanelPreview.cancel(thumb);thumb.removeAttribute("src");}
    else if(visiblePagePreviews.has(thumb))ELinkPanelPreview.show(thumb,calendarMode,zone,english,s?.battery_mv,instant,usesYellowPaper(s));
    const boot=$("default-page-preview");
    if(visiblePagePreviews.has(boot)){
        const version=firmwareVersions[s?.firmware_id], paired=ELinkProtocol.hardwareBranch(s,firmwareVersions);
        const bootImage=!s?.firmware_id?"assets/ZKC21V-OM6626-2.0.2.png":version&&version.localeCompare("1.5.49","en",{numeric:true})>=0&&paired&&(s.hardware_code===1||s.hardware_code===3||s.hardware_code===5)
            ? "assets/"+paired.label.replace(" / ","-")+"-"+exampleVersion(version)+".png" : usesInsetStatus(s)?"page-default-1.5.48.png":s?.firmware_id==="4e0b27e3"?"page-default-1.5.47.png":usesLargePanelText(s)?"page-default-1.5.46.png":"page-default.png";
        if(boot.getAttribute("src")!==bootImage)boot.src=bootImage;
    }
    if(theme==="week_en"||theme==="week_zh"){
        image.hidden=false;image.alt=ui("周历");
        if(zone)ELinkPanelPreview.show(image,ELinkProtocol.weekView(s,$("week-layout").value,firmwareVersions).mode,zone,theme==="week_en",s?.battery_mv,instant,usesYellowPaper(s));
        else {ELinkPanelPreview.cancel(image);image.removeAttribute("src");}
    }else if(month||choice) {
        image.alt=month?ui("设备月历"):ui("大字日历 {0}",ELinkI18n.diagnostic(choice.title));
        if(!zone){ELinkPanelPreview.cancel(image);image.removeAttribute("src");}
        else if(visiblePagePreviews.has(image))ELinkPanelPreview.show(image,month?calendarMode:choice.mode,zone,english,s?.battery_mv,instant,usesYellowPaper(s));
    } else {
        // The photo canvas already draws the selected picture and a live date column.
        ELinkPanelPreview.cancel(image);
        image.hidden=true;
    }
}
function pageControls(){
    restoreDeviceAlbum();
    largeDatePreview();
    const action=pageAction(), page=document.querySelector('[name="page"]:checked').value;
    const photo=action==="photo_calendar", image=action==="publish"||photo;
    $("daily-settings").hidden=action!=="daily";
    $("api-settings").hidden=action!=="api";
    $("calendar-settings").hidden=page!=="calendar";
    $("notice-settings").hidden=!image;
    $("clock-settings").hidden=page!=="resume";
    $("clock-four-color-note").hidden=!selected()?.state?.four_color;
    imageControls();
    const devices=state.devices.filter(d=>targets.has(d.address));
    ELinkLessons.refresh(devices);
    const ready=devices.filter(d=>!pageIssue(d,action)).length;
    const choosePhoto=photo&&!$("publish-template").value;
    $("selection-count").textContent=ui("已选择 {0} 台",devices.length);
    $("page-readiness").textContent=devices.length?ui("可应用 {0} / {1} 台；其余原因见屏幕卡片",ready,devices.length):ui("先选择上方屏幕");
    const apply=$("apply-page");
    if(choosePhoto)apply.textContent=ui("选择日历图片");
    else if(action==="daily")apply.textContent=ui("启用每日英语");
    else if(photo)apply.textContent=ui("启用图片日历");
    else if(image)apply.textContent=ui("显示当前图片");
    else apply.textContent=action==="reminder"?ui("显示今日任务汇总"):ui("显示到屏幕");
    apply.disabled=batching||(image&&galleryPending>0)||(!choosePhoto&&(!ready||(image&&!$("publish-template").value)));
    $("probe-selected").disabled=batching||!devices.some(d=>!pending(d.address));
    for(const id of ["select-all","select-none"])$(id).disabled=batching;
    for(const input of document.querySelectorAll('[name="page"],.fleet input'))input.disabled=batching;
    connectionLocks();
}
function fleet(){
    const host=$("fleet"),cards=new Map([...host.querySelectorAll('[data-address]')].map(el=>[el.dataset.address,el]));
    const {package:onlinePackage}=$("ota-online").dataset;
    const addresses=new Set(state.devices.map(d=>d.address));for(const a of targets)if(!addresses.has(a))targets.delete(a);
    if(state.devices.length)for(const p of host.querySelectorAll(':scope>p'))p.remove();
    for(const [a,card] of cards)if(!addresses.has(a))card.remove();
    const action=pageAction();
    for(const d of state.devices){
        let card=cards.get(d.address);
        if(!card){
            card=document.createElement("div");card.className="device-card";card.dataset.address=d.address;
            const label=document.createElement("label"),check=document.createElement("input"),name=document.createElement("strong"),mac=document.createElement("code"),status=document.createElement("span"),note=document.createElement("small"),info=document.createElement("small"),seen=document.createElement("small"),inspect=document.createElement("button"),connect=document.createElement("button"),disconnect=document.createElement("button"),remove=document.createElement("button"),buttons=document.createElement("div"),identity=document.createElement("details"),identTitle=document.createElement("summary"),metrics=document.createElement("small"),figure=document.createElement("figure"),image=document.createElement("img"),caption=document.createElement("figcaption"),more=document.createElement("details"),moreTitle=document.createElement("summary"),moreActions=document.createElement("div");
            const firmwareNotice=document.createElement("button");
            firmwareNotice.type="button";
            firmwareNotice.onclick=()=>{
                selectDevice(d.address);
                openTab("firmware");
            };
            check.type="checkbox";check.setAttribute("aria-label",ui("选择屏幕 {0}", screenName(d.address)));label.append(check,name);
            identTitle.textContent=ui("详细信息");identity.append(identTitle,mac,info,metrics,seen);figure.className="device-thumbnail";image.alt="";image.loading="lazy";image.decoding="async";figure.append(image,caption);
            check.onchange=()=>{if(check.checked)targets.add(d.address);else targets.delete(d.address);selectionChanged();};
            inspect.textContent=ui("单台设置");inspect.setAttribute("aria-label",ui("设置 {0}", screenName(d.address)));
            inspect.onclick=()=>{selectDevice(d.address);const mode=selected()?.state?.display_mode,layout=ELinkProtocol.largeDateMode(mode),page=layout?"calendar":{0:"resume",2:"publish",3:"calendar",4:"default",5:"reminder",6:"calendar",7:"publish",8:"calendar",17:"calendar",18:"calendar",19:"calendar",26:"calendar",27:"calendar",28:"daily",33:"api",34:"api"}[mode];if(page){if(page==="calendar"){if(mode===26||mode===27)$("week-layout").value=mode===27?"desk":"classic";setCalendarLanguage(mode===26||mode===27?"weekly":layout?.theme||([6,8,18,19].includes(mode)?"photo_calendar":"calendar"));$("date-color").value=layout?.red?"red":"black";}document.querySelector('[name="page"][value="'+page+'"]').checked=true;fleet();}$("page-readiness").scrollIntoView({behavior:"smooth",block:"center"});};
            connect.type=disconnect.type="button";connect.textContent=ui("连接");disconnect.textContent=ui("断开");connect.setAttribute("aria-label",ui("连接屏幕 {0}", screenName(d.address)));disconnect.setAttribute("aria-label",ui("断开屏幕 {0}", screenName(d.address)));
            connect.onclick=()=>perform(connect,()=>connectScreen(d.address));disconnect.onclick=()=>perform(disconnect,()=>disconnectScreen(d.address));
            remove.textContent=ui("取消登记");remove.setAttribute("aria-label",ui("取消登记 {0}", screenName(d.address)));
            remove.onclick=()=>perform(remove,async()=>{const stuck=(state.reminders||[]).filter(r=>r.address===d.address&&!["completed","cancelled"].includes(r.status)).length;if(!await confirmAction(stuck?ui("取消登记 {0}？该屏幕还有 {1} 项未完成提醒；未连接时无法把取消指令写入屏幕。确认后这些提醒会标记为已取消，等待任务和自动更新计划会停止，历史记录保留；屏幕日后重新连接时，已写入的提醒仍需手动清除。",screenName(d.address),stuck):ui("取消登记 {0}？该设备的等待任务和自动更新计划会停止，历史记录保留。",screenName(d.address))))return;await api("/api/unregister",{address:d.address,force:stuck>0||undefined});await refresh();message(ui("已取消登记。历史记录已保留；需要时可重新扫描或登记。"));});
            buttons.className="actions";more.className="card-more";moreTitle.textContent=ui("更多");moreActions.className="actions";moreActions.append(inspect,remove);more.append(moreTitle,moreActions);const locate=document.createElement("button");
            locate.className="card-locate";locate.type="button";locate.textContent=ui("闪灯识别");
            locate.onclick=()=>useLamp(d.address,"locate");
            const meta=document.createElement("div"),rename=document.createElement("button");
            rename.type="button";rename.className="card-rename";rename.setAttribute("aria-controls","rename-panel");
            rename.append($("rename").querySelector("svg").cloneNode(true),document.createTextNode(ui("重命名")));
            rename.onclick=()=>{
                if(operationBusy()||editingName||lampBusy||batching)return;
                selectDevice(d.address);showRename(true);
            };
            meta.className="device-meta";meta.append(identity,rename);
            buttons.append(connect,disconnect,locate,more);card.append(label,status,figure,firmwareNotice,note,meta,buttons);card.view={check,name,mac,locate,rename,status,info,firmwareNotice,note,seen,connect,disconnect,inspect,remove,image,caption,figure,metrics};host.append(card);
        }
        const v=card.view,s=d.state||{};v.check.checked=targets.has(d.address);v.name.textContent=screenName(d.address);v.rename.setAttribute("aria-label",ui("重命名 {0}",screenName(d.address)));v.locate.setAttribute("aria-label",ui("闪灯识别 {0}",screenName(d.address)));v.mac.hidden=/^web-/i.test(d.address);v.mac.textContent=v.mac.hidden?"":d.address;
        const attempt=typeof portable!=="undefined"&&portable.attempt?.address===d.address?portable.attempt:null;
        const connected=typeof portable!=="undefined"&&portable.address===d.address&&!!portable.session&&!!portable.device?.gatt.connected;
        const rescan=!connected&&typeof ELinkBLE!=="undefined"&&ELinkBLE.needsRescan(d.address);
        v.connect.textContent=rescan?ui("重新搜索并连接"):ui("连接");
        v.connect.setAttribute("aria-label",rescan?ui("重新搜索并连接 {0}",d.name):ui("连接屏幕 {0}",screenName(d.address)));
        v.status.textContent=(connected?ui("已连接 · "):attempt?.pending?ui("连接中 · "):ui("未连接 · "))+(pending(d.address)?ui("处理中 · "):"")+screenContent(d)+(Number.isFinite(s.battery_percent)?ui(" · 电量约{0}%", s.battery_percent):"");
        const failed=attempt?.error&&!connected;
        v.note.textContent=failed?ui("连接失败：{0}",ELinkI18n.diagnostic(attempt.error)):s.protocol===1?pageIssue(d,action):"";
        if(rescan&&!attempt?.pending)v.note.textContent=failed?ui("连接失败：{0} · 请点“重新搜索并连接”，在蓝牙列表中选择 {1}。",ELinkI18n.diagnostic(attempt.error),d.name):ui("请点“重新搜索并连接”，在蓝牙列表中选择 {0}。",d.name);
        v.note.title=attempt?.error&&!connected?ELinkI18n.diagnostic(attempt.error):"";
        v.note.hidden=!v.note.textContent;
        const currentVersion=firmwareVersions[s.firmware_id], branch=ELinkProtocol.hardwareBranch(s,firmwareVersions);
        v.info.textContent=(currentVersion?"V"+currentVersion:s.protocol===1?ui("版本待识别"):ui("状态待读取"))+(branch?" · "+branch.label:"");const metricParts=[];if(s.protocol===1)metricParts.push(ui("当前画面：{0}",screenContent(d)));if(Number.isFinite(s.battery_mv))metricParts.push(ui("电压：{0}V", (s.battery_mv/1000).toFixed(3)));if(s.preview_error)metricParts.push(ui("读图：{0}", s.preview_error));v.metrics.textContent=metricParts.join("\n");v.metrics.hidden=!metricParts.length;
        const onlineVersion=builtInVersion(s);v.firmwareNotice.hidden=!(Object.values(upgradeTargets).some(o=>o.hardware===s.hardware_code&&o.source.includes(s.firmware_id))&&ELinkProtocol.otaBoard(s,firmwareVersions)&&currentVersion&&onlinePackage&&onlineVersion&&currentVersion.localeCompare(onlineVersion,"en",{numeric:true})<0);
        if(!v.firmwareNotice.hidden)v.firmwareNotice.textContent=ui("可升级至固件 {0}",onlineVersion);
        v.seen.textContent=ui("最近连接：{0}",d.last_connected?new Date(d.last_connected*1000).toLocaleString(ELinkI18n.language,{hour12:false}):"—");
        const preview=d.preview;v.figure.hidden=!preview;if(preview)v.caption.textContent=preview.label;
        if(preview&&v.previewUrl!==preview.url){v.image.src=resource(preview.url);v.previewUrl=preview.url;}
        v.remove.disabled=batching||state.jobs.some(j=>j.address===d.address&&["running","awaiting_display"].includes(j.status));
        card.classList.toggle("selected",v.check.checked);card.classList.toggle("focused",d.address===$("device").value);
    }
    $("fleet-count").textContent=ui("{0} 台", state.devices.length);syncMenuState();pageControls();
    if(!state.devices.length&&!host.children.length){const p=document.createElement("p");p.textContent=ui("扫描或登记标签后，可选择多块屏幕。");host.append(p);}
}
function liveJobs(){
    const prepared=(state.reminders||[]).filter(r=>r.status==="pending"&&!r.previous_token&&!r.job_id).map(r=>({id:"pending-"+r.id,pending_reminder:r.id,address:r.address,action:"reminder",status:"queued",phase:ui("正在准备离线提醒，尚未派发"),progress:0,created:r.created,updated:r.updated})),active=[...state.jobs.filter(j=>unfinished.includes(j.status)),...prepared].sort((a,b)=>(["running","awaiting_display"].includes(b.status)?1:0)-(["running","awaiting_display"].includes(a.status)?1:0)||a.created-b.created),jobs=active.length?active:operationBusy()?[]:state.jobs.filter(j=>!operationRun||operationRun.ids.has(j.id)||!operationRun.previous.has(j.id)).sort((a,b)=>b.updated-a.updated).slice(0,1),host=$("live-jobs"),rows=new Map([...host.querySelectorAll('[data-job-id]')].map(el=>[el.dataset.jobId,el]));
    $("live-count").textContent=active.length?ui("{0} 项任务未完成", active.length):operationBusy()?ui("正在准备操作"):ui("暂无执行中的任务");
    if(!jobs.length){host.replaceChildren();const p=document.createElement("p");p.className="hint";p.textContent=state.operation?.scanning?ui("正在查找屏幕…"):operationBusy()?ui("正在准备…"):ui("当前没有待执行任务。");host.append(p);return;}
    for(const p of host.querySelectorAll(':scope>p'))p.remove();for(const [id,row] of rows)if(!jobs.some(j=>j.id===id))row.remove();
    for(const j of jobs){let row=rows.get(j.id);if(!row){row=document.createElement("div");row.className="live-job";row.dataset.jobId=j.id;const title=document.createElement("strong"),detail=document.createElement("span"),time=document.createElement("small"),progress=document.createElement("progress"),cancel=document.createElement("button");progress.max=100;cancel.textContent=ui("取消");cancel.onclick=()=>perform(cancel,async()=>{await api(j.pending_reminder?"/api/reminders/cancel-pending":"/api/cancel",{id:j.pending_reminder||j.id});await refresh();});row.append(title,detail,time,progress,cancel);row.view={title,detail,time,progress,cancel};host.append(row);}const v=row.view,percent=j.status==="succeeded"?100:Math.min(99,Math.max(0,Number(j.progress)||0));v.title.textContent=active.length===1&&unfinished.includes(j.status)?screenName(j.address):screenName(j.address)+" · "+(actions[j.action]||j.action)+" · "+labels[j.status];v.detail.textContent=j.phase===ui("查找标签广播")&&!j.error?ui("正在查找屏幕…"):j.error||(j.status==="succeeded"?(j.receipt?.boot_verified?j.phase:transferTiming(j.receipt)||ui("管理端已取得完成回执")):j.phase)||(j.status==="queued"?ui("等待前一台任务完成"):ui("等待设备回执"));if(unfinished.includes(j.status)&&!j.error)v.detail.textContent=ui("步骤：{0}", v.detail.textContent);v.title.hidden=false;v.time.hidden=["failed","delivery_unknown"].includes(j.status)||j.receipt?.result==="ota_begin_rejected";v.progress.hidden=v.time.hidden||percent===0;v.time.textContent=" "+percent+"%";v.progress.value=percent;v.progress.setAttribute("aria-label",ui("{0} 进度 {1}%", screenName(j.address), percent));v.cancel.hidden=!["queued","waiting"].includes(j.status);row.dataset.status=j.status;}
}
async function batch(action,payload={}){
    const devices=state.devices.filter(d=>targets.has(d.address));if(!devices.length)throw Error(ui("请先选择屏幕"));
    batching=true;pageControls();const results=[],submittedIds=[];
    try{const addresses=[];for(const d of devices){const issue=action==="probe"?(pending(d.address)?ui("已有未完成任务"):""):pageIssue(d,action);if(issue)results.push({address:d.address,error:issue});else addresses.push(d.address);}if(addresses.length){try{const reply=await api("/api/jobs/batch",{addresses,action,payload});for(const r of reply.results){results.push(r);if(r.id)submittedIds.push(r.id);}}catch(e){for(const address of addresses)results.push({address,error:e.message});}}batchResults=results;batchProgress();message(submittedIds.length?ui("已排队 {0} 台屏幕；顶部执行动态将显示实际进展，各台提交结果见下方。", submittedIds.length):ui("任务未提交；原因见下方。"),!submittedIds.length,submittedIds);await refresh();}finally{batching=false;pageControls();operationLocks();}
}
function batchProgress(){$("batch-result").textContent=batchResults.map(r=>{const j=state.jobs.find(j=>j.id===r.id);return screenName(r.address)+"："+(r.error||(j?labels[j.status]+(j.error?" · "+j.error:""):ui("已提交 · 请查看任务记录")));}).join("\n");}
function confirmAction(text,phrase=""){return new Promise(resolve=>{
    const dialog=$("confirm-dialog"),input=$("confirm-phrase"),button=dialog.querySelector('[value="confirm"]');
    $("confirm-title").textContent=phrase?ui("确认固件升级"):ui("确认操作");$("confirm-text").textContent=text;$("confirm-phrase-label").hidden=!phrase;$("confirm-phrase-instruction").textContent=phrase==="UPDATE"?ui("请输入大写 UPDATE 确认升级"):ui("请输入 {0} 以继续",phrase);
    input.value="";input.required=!!phrase;input.oninput=()=>button.disabled=!!phrase&&input.value.trim()!==phrase;input.oninput();button.textContent=phrase?ui("确认升级"):ui("确认");
    dialog.returnValue="";dialog.onclose=()=>resolve(dialog.returnValue==="confirm"&&(!phrase||input.value.trim()===phrase));dialog.showModal();
});}
function message(text,error=false,jobIds=[]){noticeJobIds=jobIds;$("message").hidden=false;$("message").textContent=error?ELinkI18n.diagnostic(text):text;$("message").className=error?"error":"";}
function clearQueuedMessage(){if(noticeJobIds.length&&!state.jobs.some(j=>noticeJobIds.includes(j.id)&&unfinished.includes(j.status))){$("message").hidden=true;noticeJobIds=[];}}
async function api(path,body,signal){
    if(signal?.aborted)throw Error(ui("操作已取消"));
    const device=!!body&&["/api/jobs","/api/jobs/batch","/api/reminders","/api/reminders/delete","/api/reminders/complete","/api/reminders/retry","/api/plans","/api/unregister"].includes(path);
    if(device&&operationBusy(path==="/api/unregister"&&body?.force?body.address:null))throw Error(ui("屏幕操作尚未完成，请查看顶部执行进度"));
    if(device){deviceRequests++;operationAwaiting=true;operationEpoch++;operationLocks();liveJobs();}
    try{if(body&&["/api/jobs","/api/jobs/batch"].includes(path))await ensurePortable(body.address||body.addresses[0]);const result=await ELinkLocal.api(path,body);if(device)void ELinkLocal.tick();for(const row of result?.results||[])if(row.error)row.error=ELinkI18n.diagnostic(row.error);if(device&&result.results?.some(r=>r.error))operationFailure(result.results.filter(r=>r.error).map(r=>screenName(r.address)+"："+r.error).join("\n"));return result;}
    catch(e){if(device)operationFailure(ELinkI18n.diagnostic(e.message));throw e;}
    finally{if(device){deviceRequests--;operationEpoch++;operationLocks();}}
}
function selected(){const address=targets.size===1?[...targets][0]:$("device").value;return state.devices.find(d=>d.address===address);}
function singleDevice(){if(targets.size!==1)throw Error(ui("单台操作请只选择一台屏幕"));const d=selected();if(!d)throw Error(ui("所选屏幕已取消登记，请重新选择"));return d;}
function selectionChanged(){if(targets.size===1){$("device").value=[...targets][0];loadSettings();}displayDevice();}
function selectDevice(address){targets.clear();if(address)targets.add(address);$("device").value=address;selectionChanged();}
function selectOptions(id,items,key,title,empty){
    const element=$(id),previous=element.value,options=element.options;
    if(options.length===items.length+1&&options[0].text===empty&&items.every((item,i)=>options[i+1].value===item[key]&&options[i+1].text===item[title]))return;
    element.replaceChildren(new Option(empty,""),...items.map(item=>new Option(item[title],item[key])));
    if(items.some(x=>x[key]===previous))element.value=previous;
}
function clockReadback(s){
    const line=$("clock-refresh-readback");
    line.hidden=s.last_clock_wave===undefined||s.display_mode!==0;
    if(line.hidden)return;
    const en=ELinkI18n.language==="en";
    const modes=en?["Waiting for clock","Full refresh","Minute partial refresh","Full refresh after BUSY timeout"]:["等待时钟首帧","全刷","分钟局刷","BUSY 超时后回退全刷"];
    line.textContent=(en?"Last clock update: ":"上次时钟刷新 · ")+(modes[s.last_clock_wave]||"—")+
        (en?" · Consecutive partials: ":" · 连续局刷 ")+s.clock_partial_count;
}
function otaLinkReady(d){
    return !!(d&&typeof portable!=="undefined"&&portable.address===d.address&&portable.session&&portable.device?.gatt.connected&&!d.state?.capabilities_stale);
}
function displayDevice(){connectionLocks();const d=selected(),s=d?.state||{};clockReadback(s);const single=targets.size===1,pending=state.jobs.some(j=>j.address===d?.address&&["queued","waiting","running","awaiting_display"].includes(j.status));for(const b of document.querySelectorAll("[data-elk]"))b.disabled=!(single&&d&&s.protocol===1)||pending;const full=$("refresh-mode").querySelector('[value="0"]');full.hidden=full.disabled=!(s.zkc21v||usesYellowPaper(s));$("refresh-mode").querySelector('[value="1"]').disabled=!s.global_clock_refresh;$("refresh-mode").querySelector('[value="2"]').disabled=!s.minute_region_refresh;for(const id of ["sync","probe"])$(id).disabled=!single||!d||pending;renderUpgrade();$("settings-note").textContent=single&&d?ui("设置对象：{0}", screenName(d.address)):ui("单台设置请只选择一台屏幕");fleet();}
function loadSettings(){const d=selected();if(!d)return;const s=d.state||{},c=d.settings||{};const mode=(s.four_color&&typeof firmwareVersions!=="undefined"&&firmwareVersions[s.firmware_id]&&firmwareVersions[s.firmware_id].localeCompare("1.5.54","en",{numeric:true})>=0)?0:s.zkc21v?(s.minute_region_refresh&&(s.mode??c.mode??2)!==0?2:0):(c.mode??s.mode)===1?1:2;$("refresh-mode").value=mode;$("full-every").value=Math.max(1,Math.min(60,c.full_every??s.full_every??10));const minutes=c.refresh_minutes??s.clock_refresh_minutes??5;const options=$("refresh-minutes");if(![...options.options].some(o=>Number(o.value)===minutes))options.add(new Option(ui("已保存：每 {0} 分钟", minutes),minutes));options.value=minutes;const zone=c.clock_timezone??s.clock_timezone??"local",menu=$("clock-timezone");if(menu.options&&![...menu.options].some(o=>o.value===zone))menu.add(new Option(zone,zone));menu.value=zone;updateClockPreview();minuteWarning();$("advertise-minutes").value=c.advertise_minutes??s.advertise_every_minutes??1;const window=c.window_seconds??s.advertise_window_seconds??0;$("connection-mode").value=window===0?"continuous":"window";$("window-seconds").value=window||60;connectionMode();showSaved();}
function showSaved(){renderSelection();}
function jobsTable(force=false){
    if(!force&&!$("jobs-live").checked)return;
    const tbody=$("jobs"),rows=new Map([...tbody.rows].map(row=>[row.dataset.jobId,row]));
    if(!state.jobs.length){if(!rows.has(undefined)){tbody.replaceChildren();const cell=tbody.insertRow().insertCell();cell.colSpan=5;cell.textContent=ui("尚无任务");}return;}
    const wanted=new Set(state.jobs.map(job=>job.id));
    for(const [id,row] of rows)if(!wanted.has(id))row.remove();
    state.jobs.forEach((job,index)=>{
        let row=rows.get(job.id);
        if(!row){
            row=document.createElement("tr");row.dataset.jobId=job.id;
            const time=row.insertCell();time.textContent=new Date(job.created*1000).toLocaleString(ELinkI18n.language);
            const address=document.createElement("small");address.textContent=screenName(job.address);time.append(address);
            row.insertCell().textContent=actions[job.action]||job.action;
            const status=row.insertCell(),progressCell=row.insertCell(),result=row.insertCell();result.className="job-result";
            const progress=document.createElement("progress");progress.max=100;progressCell.append(progress);
            const text=document.createElement("span"),details=document.createElement("details"),summary=document.createElement("summary"),pre=document.createElement("pre");
            summary.textContent=ui("查看回执");details.append(summary,pre);
            const preview=document.createElement("a");preview.href=resource("/api/jobs/"+job.id+"/preview.png");preview.textContent=ui("查看本次发送画面");preview.target="_blank";preview.rel="noopener";
            const cancel=document.createElement("button");cancel.textContent=ui("取消");
            cancel.onclick=()=>perform(cancel,async()=>{await api("/api/cancel",{id:job.id});await refresh();});
            result.append(text,details,preview,cancel);row.jobView={status,progress,text,details,pre,preview,cancel};
        }
        const v=row.jobView,status=labels[job.status]||job.status;
        if(v.status.textContent!==status)v.status.textContent=status;
        v.status.className=job.status==="succeeded"?"job-success":["failed","delivery_unknown"].includes(job.status)?"job-error":"";
        v.progress.value=job.progress;v.progress.setAttribute("aria-label",ui("任务进度 {0}%", job.progress));
        const text=job.error||(job.receipt?.result==="busy_completed"?(transferTiming(job.receipt)||ui("设备 BUSY 已结束，实际画面需查看屏幕")):job.status==="succeeded"?(job.receipt?.boot_verified?job.phase:ui("操作已确认")):"");
        if(v.text.textContent!==(text||job.phase||""))v.text.textContent=text||job.phase||"";
        const receipt=job.receipt&&Object.keys(job.receipt).length?JSON.stringify(job.receipt,null,2):"";
        v.details.hidden=!receipt;if(v.pre.textContent!==receipt)v.pre.textContent=receipt;
        v.preview.hidden=!job.has_preview;if(job.has_preview)v.preview.href=resource("/api/jobs/"+job.id+"/preview.png");v.cancel.hidden=!["queued","waiting"].includes(job.status);
        if(tbody.rows[index]!==row)tbody.insertBefore(row,tbody.rows[index]||null);
    });
}
function presentSummary(next){
    for(const job of next.jobs){
        // Present the precise outcome from older consoles without altering the saved receipt.
        if(job.action==="ota"&&job.status==="delivery_unknown"&&job.progress===2&&
           job.error==="OTA 未提交启动标记，新固件区保持无效：OM6626 升级失败，设备错误码 6"){
            job.status="failed";job.progress=0;job.committed=false;
            job.receipt={...job.receipt,result:"ota_begin_rejected",device_error:6,bytes_sent:0,original_error:job.error};
            job.error="OM6626 拒绝开始升级（错误码 6），已发送 0 字节固件。这次回执未记录电压或分区检查结果。";
        }
        if(job.action==="ota"&&job.status==="failed"&&job.progress===2&&!job.committed&&job.error==="设备报错：1"){
            job.progress=0;job.receipt={...job.receipt,result:"ota_preflight_failed",bytes_sent:0,device_error:1};
            job.error="升级前检查未通过（错误码 1），尚未发送固件。请重新连接后再升级。";
        }
        job.phase=ELinkI18n.diagnostic(job.phase);
        job.error=ELinkI18n.diagnostic(job.error);
    }
    for(const reminder of next.reminders||[])reminder.job_error=ELinkI18n.diagnostic(reminder.job_error);
    next.worker_error=ELinkI18n.diagnostic(next.worker_error);
    for(const template of next.templates){
        const path=JSON.parse(template.spec).builtin;
        const item=path&&galleryByPath.get(path);
        if(item && [item.title,item.english.title].includes(template.title)){
            const english=ELinkI18n.language==="en";
            template.title=english?item.english.title:item.title;
            if(item.english.previous_path && path===item.english.previous_path)
                template.title+=ui(" · 英文小注");
        }
    }
    for(const device of next.devices){
        if(device.preview)device.preview.label=ELinkI18n.diagnostic(device.preview.label);
        if(device.state?.preview_error)device.state.preview_error=ELinkI18n.diagnostic(device.state.preview_error);
        for(const image of device.state?.album?.items||[]){
            const match=next.templates.find(t=>t.id===image.template_id);
            if(match)image.title=match.title;
        }
    }
    return next;
}

let summarySignature="";
async function updateState(){
    const previousFirmware=selected()?.state?.firmware_id,previousProtocol=selected()?.state?.protocol,sequence=++refreshSequence,epoch=operationEpoch;
    const next=await api("/api/state/summary");
    if(sequence!==refreshSequence||epoch!==operationEpoch||deviceRequests>0)return;
    const signature=JSON.stringify([ELinkI18n.language,next]);
    if(!operationAwaiting&&signature===summarySignature){
        if(typeof portableRecover==="function")portableRecover();
        return;
    }
    state=presentSummary(next);operationAwaiting=false;
    const images=state.templates.flatMap(t=>{
        const spec=JSON.parse(t.spec);
        if(spec.kind!=="image")return [];
        const suffix=spec.builtin_layout==="calendar"?ui(" · 日历图"):spec.builtin_layout==="fullscreen"?ui(" · 全屏图"):"";
        return [{...t,choice_title:t.title+suffix}];
    });
    selectOptions("device",state.devices.map(d=>({...d,name:screenName(d.address)})),"address","name",ui("请选择设备"));
    selectOptions("publish-template",images,"id","choice_title",ui("请选择图片"));
    selectOptions("edit-template",images,"id","choice_title",ui("选择图片"));
    if(!$("device").value&&state.devices.length){$("device").value=state.devices[0].address;loadSettings();}
    else if(selected()?.state?.protocol!==previousProtocol||selected()?.state?.firmware_id!==previousFirmware)loadSettings();
    displayDevice();showSaved();savedImages(images);jobsTable();liveJobs();clearQueuedMessage();batchProgress();settingsProgress();
    reminderChoices();remindersList();editLabel();
    $("health").textContent=state.worker_alive?ui("浏览器本地运行"):state.worker_error?ui("管理端不可用"):ui("可在此页搜索或连接屏幕");
    if(state.worker_error)message(ui("设备后台异常：{0}",state.worker_error),true);
    operationLocks();
    summarySignature=signature;
    if(typeof portableRecover==="function")portableRecover();
}
async function perform(button,fn){button.disabled=true;try{await fn();}catch(e){message(e.message,true);if(button.id==="settings")$("settings-result").textContent=ui("未下发：{0}", ELinkI18n.diagnostic(e.message));}finally{button.disabled=false;displayDevice();editLabel();operationLocks();}}
function spec(){if(!upload||!cropImage)throw Error(ui("请先载入图片"));return {kind:"image",image:upload,crop:cropValues()};}
async function queue(action,payload={}){const d=singleDevice();const result=await api("/api/jobs",{address:d.address,action,payload});message(ui("{0}：任务已加入队列，{1}。请在任务记录查看结果。", screenName(d.address), actions[action]||action),false,[result.id]);await refresh();return result;}
$("api-help").onclick=()=>openTab("api-push");
$("choose-api").onclick=()=>{
    const radio=document.querySelector('[name="page"][value="api"]');
    radio.checked=true;openTab("screens");
    const target=targets.size?$("api-settings"):$("scan");
    target.scrollIntoView({block:"center"});
    if(!targets.size)$("scan").focus({preventScroll:true});
};
const menuHost=$("elink-sidebar"),menuNav=$("elink-menu"),menuToggle=$("menu-toggle");
const menuItems=Array.from(menuNav.querySelectorAll("[data-tab]"));
const largeMenu=window.matchMedia("(min-width:701px)"),compactMenu=window.matchMedia("(max-width:990px)");
function menuPreferenceKey(){return "elink213/menu/"+(compactMenu.matches?"tablet":"desktop");}
function setMenuLayout(explicit){
    let compact=compactMenu.matches;
    try{
        const saved=localStorage.getItem(menuPreferenceKey());
        if(saved==="yes"||saved==="no")compact=saved==="yes";
    }catch{}
    if(typeof explicit==="boolean"){
        compact=explicit;
        try{localStorage.setItem(menuPreferenceKey(),compact?"yes":"no");}catch{}
    }
    const small=largeMenu.matches&&compact;
    menuHost.classList.toggle("compact",small);
    const help=ui(small?"展开菜单":"收起菜单");
    menuToggle.title=help;
    menuToggle.setAttribute("aria-label",help);
    menuToggle.setAttribute("aria-expanded",String(!small));
    for(const btn of menuItems)btn.title=btn.querySelector(".menu-text").textContent;
    syncMenuHeight();
}
function syncMenuHeight(){
    if(!largeMenu.matches){
        const h=Math.ceil(menuNav.getBoundingClientRect().height);
        if(h>0)document.documentElement.style.setProperty("--nav-h",h+"px");
    }else document.documentElement.style.removeProperty("--nav-h");
}
function syncMenuState(){
    const connected=typeof portable==="undefined"?null:state.devices.find(d=>otaLinkReady(d));
    const label=connected?screenName(connected.address):ui("未连接屏幕");
    const status=$("menu-status");
    if(status.textContent!==label)status.textContent=label;
    status.parentElement.title=label;
    $("menu-dot").classList.toggle("live",!!connected);
    const pending=!!connected&&needsStable(connected);
    const ota=menuNav.querySelector('[data-tab="firmware"]');
    if(pending)ota.dataset.update=ui("可升级");else delete ota.dataset.update;
    const title=ota.querySelector(".menu-text").textContent+(pending?" · "+ui("可升级"):"");
    ota.title=title;
    ota.setAttribute("aria-label",title);
}
menuToggle.addEventListener("click",()=>{
    setMenuLayout(!menuHost.classList.contains("compact"));syncMenuState();
});
menuNav.addEventListener("keydown",event=>{
    if(!["ArrowUp","ArrowDown","Home","End"].includes(event.key)||!largeMenu.matches)return;
    const index=menuItems.indexOf(event.target);
    if(index<0)return;
    const n=menuItems.length;
    event.preventDefault();
    menuItems[event.key==="Home"?0:event.key==="End"?n-1:(n+index+(event.key==="ArrowDown"?1:-1))%n].focus();
});
for(const q of [largeMenu,compactMenu])q.addEventListener("change",()=>{setMenuLayout();syncMenuState();});
if(typeof ResizeObserver!=="undefined")new ResizeObserver(syncMenuHeight).observe(menuNav);
setMenuLayout();

function openTab(id){
    for(const tab of document.querySelectorAll(".tab"))tab.hidden=tab.id!==id;
    for(const nav of menuItems){
        const on=nav.dataset.tab===id;
        nav.classList.toggle("active",on);
        if(on)nav.setAttribute("aria-current","page");else nav.removeAttribute("aria-current");
    }
    $("page-title").textContent=document.querySelector('[data-tab="'+id+'"]').textContent;
    $("page-caption").parentElement.hidden=!(id==="screens"||id==="help");
    $("page-caption").textContent=ui(id==="help"?"设备连接、使用和故障排查":"选择 ELINK 开头的设备");
    if(id==="help")filterGuide();else cancelNfcCheck();
    window.scrollTo(0,0);
    if(id==="screens")pageControls();
    if(id==="tv")ELinkBLE.syncActivation();
    if(id==="firmware"){
        if(!targets.size&&state.devices.length===1)selectDevice(state.devices[0].address);
        renderUpgrade();
    }else if($("ota-manual").checked){upgradeReset();$("ota-advanced").open=false;}
    if(id==="content"){kindControls();savedImages();}
    if(id==="reminders"){
        if(!editingReminder&&targets.size)for(const input of document.querySelectorAll('[name="reminder-device"]'))input.checked=targets.has(input.value);
        reminderPreview().catch(e=>message(e.message,true));
    }
}
for(const b of document.querySelectorAll("[data-tab]"))b.onclick=()=>openTab(b.dataset.tab);
$("device").onchange=()=>selectDevice($("device").value);$("publish-template").onchange=()=>{showSaved();pageControls();};
$("register").onclick=()=>perform($("register"),async()=>{const r=await api("/api/register",{address:$("manual-address").value.trim()});await refresh();selectDevice(r.address);$("manual-address").value="";message(r.created?ui("已新增登记，请读取设备状态；扫描到标签时会同步蓝牙名称。"):ui("此地址已登记，保留原名称、设置和历史记录。"));});
const pixelPreference=$("strict-pixels");
pixelPreference.checked=localStorage.getItem("elink-strict-pixels")==="1";
pixelPreference.onchange=()=>localStorage.setItem("elink-strict-pixels",pixelPreference.checked?"1":"0");
window.addEventListener("elink-job-progress",({detail})=>{
    const row=state.jobs.find(j=>j.id===detail.id);
    if(!row||!unfinished.includes(row.status)||row.updated>detail.updated)return;
    Object.assign(row,detail,{phase:ELinkI18n.diagnostic(detail.phase)});
    liveJobs();
});
for(const id of ["probe","sync"])$(id).onclick=()=>perform($(id),()=>queue(id));
$("select-all").onclick=()=>{for(const d of state.devices)targets.add(d.address);selectionChanged();};
$("select-none").onclick=()=>{targets.clear();selectionChanged();};
for(const input of document.querySelectorAll('[name="page"]'))input.onchange=fleet;
$("calendar-theme").onchange=$("date-color").onchange=$("week-layout").onchange=fleet;
$("apply-page").onclick=()=>perform($("apply-page"),async()=>{const action=pageAction();if(action==="photo_calendar"&&!$("publish-template").value){openCalendarGallery();return;}if(action==="reminder"){await batch("overview");return;}const payload=["publish","photo_calendar"].includes(action)?{template_id:$("publish-template").value,...(action==="photo_calendar"?{photo_x:Number($("photo-x").value),calendar_language:ELinkI18n.language,...calendarZonePayload()}:{})}:action==="week_en"||action==="week_zh"?{week_layout:$("week-layout").value,clock_language:action==="week_en"?"en":"zh-CN",...calendarZonePayload()}:action==="calendar"?{calendar_language:ELinkI18n.language,...calendarZonePayload()}:action==="daily"?{clock_timezone:"local",...ELinkLessons.payload()}:action.startsWith("large_")?calendarZonePayload():action==="resume"?{mode:Number($("refresh-mode").value),full_every:Number($("full-every").value),clock_language:ELinkI18n.language,clock_timezone:$("clock-timezone").value,refresh_minutes:Number($("refresh-minutes").value)}:{};if(["publish","photo_calendar"].includes(action)){if(!payload.template_id)throw Error(ui("请先选择图片"));const addresses=[...targets].sort().join(",");if(!await confirmAction(ui("用当前预览替换所选屏幕的当前画面？只发送这一张，保留设备已保存的全部图库，自动换图会停止。")))return;if(addresses!==[...targets].sort().join(",")||payload.template_id!==$("publish-template").value||action!==pageAction()||(action==="photo_calendar"&&(payload.photo_x!==Number($("photo-x").value)||payload.calendar_language!==ELinkI18n.language||payload.clock_timezone!==calendarZonePayload().clock_timezone)))throw Error(ui("选择已变化，请重新确认"));}await batch(action,payload);});
$("probe-selected").onclick=()=>perform($("probe-selected"),()=>batch("probe"));
$("settings").onclick=()=>perform($("settings"),async()=>{if(!$("full-every").reportValidity())throw Error(ui("全刷间隔须为 1..60 次；设置尚未下发"));const result=await queue("settings",{clock_language:ELinkI18n.language,mode:Number($("refresh-mode").value),full_every:Number($("full-every").value),refresh_minutes:Number($("refresh-minutes").value),clock_timezone:$("clock-timezone").value,advertise_minutes:Number($("advertise-minutes").value),window_seconds:$("connection-mode").value==="continuous"?0:Number($("window-seconds").value)});settingsJob=result.id;settingsProgress();});
$("open-images").onclick=()=>openTab("content");
function localDateTime(epoch){const d=new Date(epoch*1000),pad=n=>String(n).padStart(2,"0");return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate())+"T"+pad(d.getHours())+":"+pad(d.getMinutes());}
function settingsProgress(){if(!settingsJob)return;const j=state.jobs.find(j=>j.id===settingsJob);if(!j)return;$("settings-result").textContent=screenName(j.address)+" · "+labels[j.status]+" · "+(j.status==="succeeded"?ui("设备已写入并读回验证；时钟离线自动更新"):j.error||j.phase||ui("等待下发"));}
function reminderChoices(){const host=$("reminder-devices"),choices=new Map([...host.children].map(el=>[el.querySelector("input").value,el]));for(const [address,label] of choices)if(!state.devices.some(d=>d.address===address))label.remove();for(const d of state.devices){let label=choices.get(d.address);if(!label){label=document.createElement("label");label.className="check";const input=document.createElement("input"),text=document.createElement("span");input.type="checkbox";input.name="reminder-device";input.value=d.address;label.append(input,text);host.append(label);}label.querySelector("span").textContent=screenName(d.address)+(d.state?.reminder_summary?"":ui(" · 需 V1.5.0"));label.querySelector("input").disabled=!!editingReminder;}}
function resetReminder(){editingReminder="";$("reminder-form").reset();$("reminder-due").value=localDateTime(Date.now()/1000+3600);repeatFields();$("reminder-form-title").textContent=ui("添加任务提醒");$("save-reminder").textContent=ui("添加提醒");$("reminder-zone").textContent=ui("按本机时区：{0}", Intl.DateTimeFormat().resolvedOptions().timeZone);reminderChoices();for(const input of document.querySelectorAll('[name="reminder-device"]'))input.checked=targets.has(input.value);reminderPreview().catch(e=>message(e.message,true));}
async function reminderPreview(){
    if($("reminders").hidden)return;
    const mode=$("reminder-mode").value,large=["red","both"].includes(mode),led=mode==="full-led";
    $("reminder-preview").hidden=true;$("reminder-preview-empty").hidden=false;
    $("reminder-body").maxLength=large?13:240;
    $("reminder-led-field").hidden=!led;$("reminder-led-minutes").disabled=!led;
    $("reminder-text-limit").textContent=mode.startsWith("full")?ui("红底白字适配字号和换行，超出四行时显示省略号。"):
        large?ui("大红字：最多12字，两行各6字（正文留空则显示标题）。"):ui("旧版提醒画面");
    const seq=++reminderPreviewSequence,due=new Date($("reminder-due").value).getTime()/1000;
    if(!Number.isFinite(due))return;
    const options=reminderOptions(due,true),title=$("reminder-title").value||ui("任务提醒");
    const target=state.devices.find(d=>d.address===document.querySelector('[name="reminder-device"]:checked')?.value)?.state||selected()?.state;
    const spec=ELinkRenderer.reminderSpec(title,$("reminder-body").value,due,ELinkProtocol.options(options));
    const r=ELinkProtocol.textReminder(target)
        ?await ELinkInsetStatusRenderer.textReminder(title,$("reminder-body").value,due,options,true)
        :await api("/api/preview",{firmware_id:target?.firmware_id,spec});
    if(seq!==reminderPreviewSequence)return;
    if(r.record_bytes)$("reminder-text-limit").textContent+=" "+ui("本条提醒占 {0} 字节（含字形和时间）",r.record_bytes);
    $("reminder-preview").src="data:image/png;base64,"+((spec.kind==="reminder"||r.record_bytes)&&usesYellowPaper(target)?ELinkPanelPreview.alertPng(r.frame,!!r.record_bytes):r.png);$("reminder-preview").hidden=false;$("reminder-preview-empty").hidden=true;
}
function editReminder(id){const r=(state.reminders||[]).find(r=>r.id===id);if(!r||!["pending","armed","needs_sync","displayed"].includes(r.status)||["running","awaiting_display"].includes(r.job_status))throw Error(ui("请等待当前日程写入完成，或先取消后重新添加"));editingReminder=id;$("reminder-title").value=r.title;$("reminder-body").value=r.body;$("reminder-due").value=localDateTime(r.due);const options=JSON.parse(r.options||"{}");$("reminder-mode").value=options.led_minutes!==undefined?(options.led_minutes?"full-led":"full"):options.led_blink?(options.large_red?"both":"led"):options.large_red?"red":"legacy";$("reminder-led-minutes").value=options.led_minutes||15;const mask=options.repeat_mask||0;$("reminder-repeat").value=[0,62,127].includes(mask)?String(mask):"custom";for(const day of document.querySelectorAll('[name="repeat-day"]'))day.checked=!!(mask&Number(day.value));$("reminder-check").value=options.check_minutes||1;$("reminder-duration").value=options.duration_minutes??5;repeatFields();$("reminder-form-title").textContent=ui("编辑任务提醒");$("save-reminder").textContent=ui("保存修改");reminderChoices();for(const input of document.querySelectorAll('[name="reminder-device"]'))input.checked=input.value===r.address;openTab("reminders");$("reminder-form").scrollIntoView({behavior:"smooth",block:"start"});}
function reminderStatus(r){if(r.status==="completed")return ui("已完成");if(r.status==="cancelled")return ui("设备已取消或检测到画面错误");if(r.status==="displayed")return ui("屏幕已显示 · 待处理");if(r.status==="needs_sync")return ui("标签已断电 · 需要重新校时");if(r.status==="armed"&&JSON.parse(r.options||"{}").repeat_mask)return ui("离线重复待提醒{0}", r.last_due?ui(" · 上次已显示 {0}", new Date(r.last_due*1000).toLocaleString(ELinkI18n.language)):"");if(r.status==="armed")return r.due<Date.now()/1000?ui("已到时间 · 待读回确认"):ui("已写入屏幕 · 离线待提醒");if(r.status==="pending")return ui("等待写入屏幕");if(["failed","cancelled","delivery_unknown"].includes(r.job_status))return ui("需重试或核对设备 · {0}", labels[r.job_status]);return r.status==="cancelling"?ui("等待设备确认取消"):(labels[r.job_status]||ui("等待写入屏幕"));}
function remindersList(){
    const host=$("reminder-list"),reminders=state.reminders||[],rows=new Map([...host.querySelectorAll('[data-reminder-id]')].map(el=>[el.dataset.reminderId,el]));
    $("reminder-count").textContent=ui("{0} 项待办", reminders.filter(r=>!["completed","cancelled"].includes(r.status)).length);
    if(!reminders.length){host.replaceChildren();const p=document.createElement("p");p.className="hint";p.textContent=ui("还没有任务提醒。添加日程并确认写入后，屏幕会独立提醒。");host.append(p);return;}
    for(const p of host.querySelectorAll(':scope>p'))p.remove();for(const [id,row] of rows)if(!reminders.some(r=>r.id===id))row.remove();
    for(const r of reminders){let row=rows.get(r.id);if(!row){row=document.createElement("div");row.className="reminder-row";row.dataset.reminderId=r.id;const title=document.createElement("strong"),time=document.createElement("time"),status=document.createElement("span"),body=document.createElement("p"),device=document.createElement("small"),buttons=document.createElement("div"),edit=document.createElement("button"),done=document.createElement("button"),remove=document.createElement("button"),retry=document.createElement("button"),sync=document.createElement("button");buttons.className="actions";edit.textContent=ui("编辑");done.textContent=ui("标为完成");remove.textContent=ui("删除");edit.onclick=()=>perform(edit,async()=>editReminder(r.id));done.onclick=()=>perform(done,async()=>{await api("/api/reminders/complete",{id:r.id});await refresh();message(state.reminders.some(r=>r.id===row.dataset.reminderId&&r.status==="cancelling")?ui("已请求完成，等待设备确认取消日程。"):ui("日程已完成；屏幕画面保留。"));});remove.onclick=()=>perform(remove,async()=>{if(!await confirmAction(ui("删除此日程？已写入的日程需要标签确认取消，任务历史保留。")))return;await api("/api/reminders/delete",{id:r.id});if(editingReminder===r.id)resetReminder();await refresh();message(state.reminders.some(r=>r.id===row.dataset.reminderId)?ui("已请求删除，等待标签确认取消。"):ui("日程已删除，任务历史保留。"));});retry.textContent=ui("重试 / 核对");retry.onclick=()=>perform(retry,async()=>{await api("/api/reminders/retry",{id:r.id});await refresh();message(ui("已排队重新核对标签日程。"));});sync.textContent=ui("校准标签时间");sync.onclick=()=>perform(sync,async()=>{const result=await api("/api/jobs",{address:r.address,action:"sync",payload:{quiet:true}});message(ui("校时已排队，请等待标签确认。"),false,[result.id]);await refresh();});buttons.append(edit,done,remove,retry,sync);row.append(title,time,status,body,device,buttons);row.view={title,time,status,body,device,edit,done,remove,retry,sync};host.append(row);}
        const v=row.view;v.title.textContent=r.title;v.time.dateTime=new Date(r.due*1000).toISOString();const config=JSON.parse(r.options||"{}");v.time.textContent=new Date((r.next_due||r.due)*1000).toLocaleString(ELinkI18n.language)+(config.repeat_mask?" · "+(config.repeat_mask===127?ui("每天"):config.repeat_mask===62?ui("工作日"):ui("每周重复")):ui(" · 仅一次"));v.status.textContent=reminderStatus(r);v.body.textContent=r.body+(r.job_error?"\n"+r.job_error:"");v.device.textContent=screenName(r.address);const sending=["running","awaiting_display"].includes(r.job_status);v.edit.disabled=sending||!["pending","armed","needs_sync","displayed"].includes(r.status);v.done.disabled=sending||["completed","cancelled","cancelling"].includes(r.status);v.remove.disabled=sending||r.status==="cancelling";v.sync.hidden=r.status!=="needs_sync";v.sync.disabled=pending(r.address);v.retry.hidden=!["failed","cancelled","delivery_unknown"].includes(r.job_status)||!["dispatched","cancelling"].includes(r.status);
    }
}
let reminderPreviewTimer=null;
for(const id of ["reminder-title","reminder-body","reminder-due","reminder-mode","reminder-repeat","reminder-led-minutes"])$(id).oninput=()=>{++reminderPreviewSequence;clearTimeout(reminderPreviewTimer);reminderPreviewTimer=setTimeout(()=>reminderPreview().catch(e=>message(e.message,true)),250);};
$("new-reminder").onclick=resetReminder;
$("reminder-form").onsubmit=e=>{e.preventDefault();perform($("save-reminder"),async()=>{const addresses=[...document.querySelectorAll('[name="reminder-device"]:checked')].map(input=>input.value);if(!addresses.length)throw Error(ui("请选择提醒屏幕"));const due=new Date($("reminder-due").value).getTime()/1000;if(!Number.isFinite(due)||due<=Date.now()/1000)throw Error(ui("请选择将来的提醒时间"));const r=await api("/api/reminders",{...(editingReminder?{id:editingReminder}:{}),addresses,title:$("reminder-title").value,body:$("reminder-body").value,due,options:reminderOptions(due)});await refresh();resetReminder();const held=addresses.filter(a=>ELinkProtocol.isApiMode(ELinkLocal.device(a).state?.display_mode)).length;
    message(held?ui("有 {0} 台屏幕正在显示 API 推送。提醒已留在本机，切回任务提醒并连接后再写入。",held)
        :ui("已保存 {0} 台屏幕的日程。写入后切换到任务汇总，确认完成后可关闭电脑。", r.ids.length));});};
function editLabel(){const t=state.templates.find(t=>t.id===editingTemplate);$("editing-label").textContent=t?ui("正在编辑：{0} · 保存将更新此图片", t.title):ui("新建图片");$("save-template").textContent=t?ui("保存修改"):ui("保存到浏览器");$("delete-template").disabled=!$("edit-template").value;}
function clearDraft(){
    const seq=++previewSequence;clearTimeout(previewTimer);
    if($("content").hidden)return;
    if(!upload||!cropImage){
        $("draft-preview").hidden=true;$("draft-preview").removeAttribute("src");
        $("draft-empty").hidden=false;$("draft-empty").textContent=ui("上传图片后自动预览");$("draft-hash").textContent=ui("上传后自动预览");
        return;
    }
    $("draft-hash").textContent=ui("正在更新像素预览…");
    previewTimer=setTimeout(()=>draftPreview().catch(e=>{if(seq!==previewSequence)return;$("draft-preview").hidden=true;$("draft-empty").hidden=false;$("draft-empty").textContent=ELinkI18n.diagnostic(e.message);$("draft-hash").textContent=ui("请完善内容后预览");}),250);
}
async function draftPreview(){
    if($("content").hidden||!upload||!cropImage)return;
    const seq=previewSequence,r=await api("/api/preview",{spec:spec(),four_color:!!usesYellowPaper(selected()?.state)});
    if(seq!==previewSequence)return;
    $("draft-preview").src="data:image/png;base64,"+r.png;$("draft-preview").hidden=false;$("draft-empty").hidden=true;
    $("draft-hash").textContent=ui("像素 SHA256：{0}",r.sha256);return r;
}
function kindControls(){drawCrop();clearDraft();}
$("upload").addEventListener("change",clearDraft);
// One validated candidate per screen and connection. Never reuse a manual file on a different target.
let upgradeTarget="", upgradeSession=null, upgradeEpoch=0, upgradeLoading=false, upgradeError="";
function upgradeReset(manual=false){
    ++upgradeEpoch;
    otaPackage=null;upgradeLoading=false;upgradeError="";
    $("ota-manual").checked=manual;
    $("ota-file").value="";
    $("ota-picker").hidden=!manual;
    $("ota-file").disabled=!manual;
}
function upgradeChoice(d){
    const s=d?.state||{},board=ELinkProtocol.otaBoard(s,firmwareVersions);
    const image=otaPackage?.images?.find(i=>i.board===board)||(board&&otaPackage?.board===board?otaPackage:null);
    const current=firmwareVersions[s.firmware_id],manual=$("ota-manual").checked;
    const version=image?.version||otaPackage?.version||(manual?"":builtInVersion(s));
    const info={image,board,current,version};
    function show(action,label,detail,tone=""){return {...info,action,label,detail,tone};}
    if(!d)return state.devices.length?show("","请选择屏幕","每次只升级一台屏幕。"):show("scan","搜索并连接屏幕","连接后将自动匹配固件。");
    const tvJob=state.jobs.find(j=>j.address===d.address&&j.action==="ota"&&unfinished.includes(j.status)&&j.receipt?.firmware_id===daTV);
    if(tvJob)return show("","正在升级",tvJob.phase||"等待原屏重启");
    if(!otaLinkReady(d))return show("connect","连接并检查版本","连接后将自动匹配固件。");
    if(s.protocol!==1||!board)return show("","暂不支持升级","此硬件分支尚无可用 OTA","error");
    if(!Object.hasOwn(upgradeTargets,s.firmware_id)&&!Object.values(upgradeTargets).some(o=>o.source.includes(s.firmware_id)&&o.hardware===s.hardware_code))return show("","不适用","未匹配此型号或固件标识。本页 ZKC21S 支持 2.0.1、3.0.2、3.0.3 或能启动的 3.0.4、3.0.5、3.0.6、3.0.7，ZKC21V 和 ZKC21B 支持 1.5.63 至 1.5.67、2.0.0 和 2.0.1。","error");
    const job=state.jobs.find(j=>j.address===d.address&&j.action==="ota"&&unfinished.includes(j.status));
    if(job)return show("","正在升级",job.phase||"正在升级");
    if(upgradeLoading)return show("","正在校验","正在加载并验证升级包…");
    if(upgradeError)return show("","校验失败",upgradeError,"error");
    if(!otaPackage)return show("","请选择升级包","请在高级选项中选择 JSON 升级包。");
    if(!image)return show("","型号不匹配","升级包与屏幕硬件不匹配","error");
    const exact=upgradeTargets[image.firmware_id];
    if(!exact||image.sha256!==exact.sha256||exact.hardware!==s.hardware_code||image.version!==builtInVersion(s)||
       (image.firmware_id!==s.firmware_id&&!exact.source.includes(s.firmware_id))||
       (s.hardware_code===3?!!s.om_app_ota:!s.om_app_ota))return show("","型号不匹配","此型号、原版本或文件校验值与内置升级包不匹配。","error");
    if(s.firmware_id===image.firmware_id)return show("","已是当前版本","屏幕固件与升级包一致，无需重复升级。","ok");
    if(current&&version&&current.localeCompare(version,"en",{numeric:true})>0)return show("","设备版本较新","已阻止安装较低版本的固件。","error");
    if(board===ELinkOTA.da&&(!upgradeTargets[image.firmware_id]?.source.includes(s.firmware_id)||image.firmware_id!==daTV||s.hardware_code!==3||s.om_app_ota||image.sha256!==upgradeTargets[daTV].sha256))return show("","型号不匹配","未匹配 ZKC21S 专用固件。","error");
    if(s.archive_denied)return show("install",ui("升级至 V{0}",version),"旧资源区不可用，可直接升级到 2.0.2。升级将清空屏上旧数据。");
    if(s.busy||(s.display_mode&31)===1)return show("probe","重新检查","屏幕正在刷新或接收画面，请待完成后重新检查。");
    if(board===ELinkOTA.da)return show("install",ui("升级至 V{0}",version),"已匹配 ZKC21S 三色屏。升级将写入备用固件区，逐块读回校验。TV 令牌已集成在同一固件内。","ok");
    return show("install",ui("升级至 V{0}",version),s.error===1&&s.om_app_ota?
        "检测到上次指令的错误码 1。开始前会重新检查存储和设备状态。":"型号与固件校验通过，确认后开始升级。","ok");
}
function renderUpgrade(){
    if($("firmware").hidden)return;
    const d=targets.size===1?selected():null,s=d?.state||{},address=d?.address||"";
    const live=otaLinkReady(d),session=live?portable.session:null,select=$("ota-device");
    const busy=operationBusy()||batching||!!portable.connecting||ELinkBLE.working()||editingName;
    const signature=JSON.stringify(state.devices.map(v=>[v.address,screenName(v.address)]));
    if(signature!==select.dataset.list){
        select.dataset.list=signature;
        select.replaceChildren(new Option(ui("请选择屏幕"),""),...state.devices.map(v=>new Option(screenName(v.address),v.address)));
    }
    select.value=address;select.hidden=!!d&&state.devices.length<=1||!state.devices.length;select.disabled=busy;
    $("ota-target").hidden=!select.hidden;
    $("ota-target").textContent=d?screenName(address):ui("尚未连接屏幕");
    if(upgradeTarget!==address||upgradeSession!==session){
        upgradeReset();upgradeTarget=address;upgradeSession=session;
        $("ota-advanced").open=false;$("sample-volts").textContent="";
    }
    const manual=$("ota-manual").checked;
    if(live&&!manual&&!otaPackage&&!upgradeLoading&&!upgradeError&&ELinkProtocol.otaBoard(s,firmwareVersions))void loadOTAPackage();
    const plan=upgradeChoice(d),link=$("ota-link");
    const info=$("space-info");
    info.hidden=!live||(!Object.hasOwn(omStorageVersions,s.firmware_id)&&![da201,da302,da303,da304,da305,da306,da306rc,da307,daTV].includes(s.firmware_id))||!s.storage_message;
    info.textContent=info.hidden?"":ELinkI18n.diagnostic(s.storage_message);
    link.textContent=ui(live?"已连接":"未连接");link.dataset.live=String(live);
    const parts=[ELinkProtocol.branches[s.hardware_code]?.label];
    if(parts[0])parts.push(ui(s.hardware_code===5?"四色屏":"三色屏"));
    if(live&&s.battery_mv)parts.push((s.battery_mv/1000).toFixed(3)+" V");
    $("ota-model").textContent=parts.filter(Boolean).join(" · ");
    $("ota-current").textContent=plan.current?"V"+plan.current:"—";
    $("ota-source").textContent=ui(manual?"手动升级包":"内置固件");
    $("ota-next").textContent=plan.version?"V"+plan.version:"—";
    $("ota-changes").hidden=manual;$("ota-custom-note").hidden=!manual;
    const releaseLabel=document.querySelector(".upgrade-release");
    releaseLabel.hidden=manual;
    releaseLabel.textContent=({1:"ZKC21V · V2.0.2",5:"ZKC21B · V2.0.2",3:"ZKC21S · TV 3.0.8"})[s.hardware_code]||"ZKC21V / B · 2.0.2　ZKC21S · TV 3.0.8";
    $("om-specific").hidden=s.hardware_code===3;
    $("classic-specific").hidden=[1,5].includes(s.hardware_code);
    document.querySelector(".upgrade-guide h2").textContent=ui(manual?"手动升级":"本次更新");
    $("ota-manual").disabled=busy;$("ota-file").disabled=!manual||busy;
    $("ota-diagnostics").hidden=!live||(!s.om_app_ota&&s.hardware_code!==3);
    $("ota-online").hidden=!upgradeError||manual;$("ota-online").disabled=busy||upgradeLoading;
    $("ota-rescan").hidden=!state.devices.length||live;$("ota-rescan").disabled=busy;
    $("ota-package").textContent=ELinkI18n.diagnostic(plan.detail);$("ota-package").dataset.tone=plan.tone;
    $("ota-install").textContent=ui(plan.label);$("ota-install").disabled=busy||!plan.action;
}
async function loadOTAPackage(file){
    const epoch=++upgradeEpoch;
    otaPackage=null;upgradeLoading=true;upgradeError="";
    try{
        if(!file){
            if($("ota-manual").checked)return;
            const config=$("ota-online").dataset;
            const path=selected()?.state?.hardware_code===3?config.daPackage:config.package;
            if(!path)throw Error(ui("请在高级选项中选择 JSON 升级包。"));
            const response=await fetch(new URL(path,location.href).href,{cache:"no-store"});
            if(!response.ok)throw Error(ui("在线固件加载失败（HTTP {0}），请稍后重试或选择本地升级包",response.status));
            file=await response.blob();
        }
        if(file.size>512*1024)throw Error(ui("升级包过大，不能使用完整 SPI 镜像"));
        const candidate=JSON.parse(await file.text());
        await api("/api/ota/validate",{package:candidate});
        if(epoch===upgradeEpoch)otaPackage=candidate;
    }catch(e){
        if(epoch===upgradeEpoch)upgradeError=ui("升级包未就绪：{0}", ELinkI18n.diagnostic(e.message));
    }finally{
        if(epoch===upgradeEpoch){upgradeLoading=false;renderUpgrade();}
    }
}
$("ota-device").onchange=()=>selectDevice($("ota-device").value);
$("ota-manual").onchange=()=>{upgradeReset($("ota-advanced").open&&$("ota-manual").checked);renderUpgrade();};
$("ota-advanced").ontoggle=()=>{
    if(!$("ota-advanced").open&&$("ota-manual").checked){upgradeReset();renderUpgrade();}
};
$("ota-file").onchange=()=>{
    if(!$("ota-manual").checked)return;
    const task=loadOTAPackage($("ota-file").files[0]);renderUpgrade();return task;
};
$("ota-online").onclick=()=>{upgradeReset();const task=loadOTAPackage();renderUpgrade();return task;};
$("ota-rescan").onclick=()=>$("scan").click();
$("ota-install").onclick=()=>perform($("ota-install"),async()=>{
    const d=targets.size===1?selected():null,plan=upgradeChoice(d);
    if(plan.action==="scan")return $("scan").click();
    if(plan.action==="connect")return connectScreen(d.address);
    if(plan.action==="probe")return queue("probe");
    if(plan.action!=="install"||operationBusy())return;
    const candidate=otaPackage,session=portable.session,source=d.state.firmware_id;
    const model=ELinkProtocol.branches[d.state.hardware_code]?.label||plan.board;
    if(!await confirmAction(ui(d.state.hardware_code===3?"为 {0}（{1}）安装 TV 令牌 {2}。升级前请备份重要内容。名称和设置可能重置，资源不完整时会清理旧数据。请保持供电和连接，直到确认新固件已启动。3.0.6 或 3.0.7 屏若已有身份，请在输入 UPDATE 后等待屏幕显示六位升级码，再在本页确认。":"将为 {0}（{1}）安装兼容测试版 {2}。预计数分钟，提交后重启一次。会写入固件并更新启动记录。升级将永久清空本屏的图库、提醒、名称和设置，停用这台屏的旧计划。不会删除浏览器原图。请保持供电并关闭其他蓝牙控制台。重启后继续等待资源安装完成。",screenName(d.address),model,plan.version),"UPDATE"))return;
    const target=singleDevice();
    if(target.address!==d.address||candidate!==otaPackage||session!==portable.session||source!==target.state?.firmware_id||
       !otaLinkReady(target)||operationBusy()||upgradeChoice(target).action!=="install")throw Error(ui("升级对象或升级包已变化，请重新确认"));
    await queue("ota",{package:candidate,source});
});
let cropImage=null,cropOriginal=null,cropLoad=0,drag=null;
function cropValues(){return {rotation:Number($("crop-rotation").value),mode:$("crop-fit").value,zoom:Number($("crop-scale").value)/100,x:Number($("crop-x").value)/100,y:Number($("crop-y").value)/100};}
function cropGeometry(){const c=cropValues(),scale=(c.mode==="cover"?Math.max:Math.min)(250/cropImage.width,122/cropImage.height)*c.zoom,w=cropImage.width*scale,h=cropImage.height*scale;return {w,h,rx:Math.max(0,(w-250)/2),ry:Math.max(0,(h-122)/2)};}
function drawCrop(){const show=$("kind").value==="image"&&!!cropImage;$("crop-editor").hidden=!show;if(!show)return;const canvas=$("crop-canvas"),ctx=canvas.getContext("2d"),c=cropValues(),g=cropGeometry();ctx.fillStyle="white";ctx.fillRect(0,0,250,122);if(c.mode==="stretch")ctx.drawImage(cropImage,0,0,250,122);else ctx.drawImage(cropImage,(250-g.w)/2+c.x*g.rx,(122-g.h)/2+c.y*g.ry,g.w,g.h);$("crop-scale-label").textContent=Math.round(c.zoom*100)+"%";$("crop-size").textContent=ui("原图 {0} × {1} · 屏幕 250 × 122", cropImage.width, cropImage.height);for(const id of ["crop-scale","crop-x","crop-y"])$(id).disabled=c.mode==="stretch";}
async function loadImage(encoded,crop={mode:"cover",zoom:1,x:0,y:0}){const seq=++cropLoad;upload="";cropImage=null;drawCrop();const im=new Image();await new Promise((resolve,reject)=>{im.onload=resolve;im.onerror=()=>reject(Error(ui("图片无法解码")));im.src="data:image/png;base64,"+encoded;});if(seq!==cropLoad)return;if(im.naturalWidth*im.naturalHeight>12_000_000)throw Error(ui("图片尺寸过大"));cropOriginal=im;upload=encoded;$("crop-rotation").value=crop.rotation||0;rotateCrop();$("crop-fit").value=crop.mode;$("crop-scale").value=crop.zoom*100;$("crop-x").value=crop.x*100;$("crop-y").value=crop.y*100;drawCrop();}
function rotateCrop(){if(!cropOriginal)return;const angle=Number($("crop-rotation").value),c=document.createElement("canvas");c.width=angle%180?cropOriginal.height:cropOriginal.width;c.height=angle%180?cropOriginal.width:cropOriginal.height;const ctx=c.getContext("2d");ctx.translate(c.width/2,c.height/2);ctx.rotate(angle*Math.PI/180);ctx.drawImage(cropOriginal,-cropOriginal.width/2,-cropOriginal.height/2);cropImage=c;}
$("crop-rotation").onchange=()=>{rotateCrop();$("crop-scale").value=100;$("crop-x").value=0;$("crop-y").value=0;drawCrop();clearDraft();};
for(const id of ["crop-fit","crop-scale","crop-x","crop-y"])$(id).oninput=()=>{drawCrop();clearDraft();};
$("crop-reset").onclick=()=>{$("crop-scale").value=100;$("crop-x").value=0;$("crop-y").value=0;drawCrop();clearDraft();};
$("crop-canvas").onpointerdown=e=>{if(!cropImage||$("crop-fit").value==="stretch")return;const c=cropValues();drag={id:e.pointerId,x:e.clientX,y:e.clientY,c};e.currentTarget.setPointerCapture(e.pointerId);};
$("crop-canvas").onpointermove=e=>{if(!drag||drag.id!==e.pointerId)return;const g=cropGeometry(),r=e.currentTarget.getBoundingClientRect();$("crop-x").value=100*Math.max(-1,Math.min(1,drag.c.x+(g.rx?(e.clientX-drag.x)*250/r.width/g.rx:0)));$("crop-y").value=100*Math.max(-1,Math.min(1,drag.c.y+(g.ry?(e.clientY-drag.y)*122/r.height/g.ry:0)));drawCrop();clearDraft();};
$("crop-canvas").onpointerup=$("crop-canvas").onpointercancel=()=>{drag=null;};
async function acceptImageFile(f){
    if(!f)return;
    if(f.type&&!f.type.startsWith("image/"))throw Error(ui("请选择 PNG、JPEG、WebP 或 BMP 图片"));
    if(f.size>2_000_000)throw Error(ui("图片限 2MB"));
    upload="";cropImage=null;drawCrop();
    const encoded=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=()=>reject(Error(ui("读取图片失败")));reader.readAsDataURL(f);});
    await loadImage(encoded);
    if(!editingTemplate){const base=f.name.replace(/\.[^.]+$/,"").trim().slice(0,80);if(base)$("template-name").value=base;}
    clearDraft();
    message(ui("图片已载入。点“保存并显示到屏幕”即可发送；需要微调时展开“调整位置”。"));
}
$("upload").onchange=()=>{const f=$("upload").files[0];$("upload").value="";perform($("upload"),()=>acceptImageFile(f));};
const uploadZone=$("upload-label");
uploadZone.addEventListener("dragover",e=>{e.preventDefault();uploadZone.classList.add("dragover");});
uploadZone.addEventListener("dragleave",()=>uploadZone.classList.remove("dragover"));
uploadZone.addEventListener("drop",e=>{e.preventDefault();uploadZone.classList.remove("dragover");const f=e.dataTransfer?.files?.[0];perform($("upload"),()=>acceptImageFile(f));});
document.addEventListener("paste",e=>{if($("content").hidden)return;const item=[...(e.clipboardData?.items||[])].find(i=>i.type.startsWith("image/"));if(!item)return;const f=item.getAsFile();if(f)perform($("upload"),()=>acceptImageFile(f));});
$("save-template").onclick=()=>perform($("save-template"),async()=>{const r=await api("/api/templates",{...(editingTemplate?{id:editingTemplate}:{}),title:$("template-name").value,spec:spec()});editingTemplate=r.id;await refresh();$("publish-template").value=r.id;$("edit-template").value=r.id;showSaved();editLabel();pageControls();message(ui("图片已保存。已排队任务保留原画面，新的发送使用更新图片。"));});
$("save-apply").onclick=()=>perform($("save-apply"),async()=>{const r=await api("/api/templates",{...(editingTemplate?{id:editingTemplate}:{}),title:$("template-name").value,spec:spec()});editingTemplate=r.id;await refresh();$("publish-template").value=r.id;$("edit-template").value=r.id;showSaved();editLabel();document.querySelector('[name="page"][value="publish"]').checked=true;openTab("screens");pageControls();try{localStorage.setItem("elink-last-publish-template",r.id);}catch(_){}if(targets.size&&!$("apply-page").disabled){$("apply-page").click();}else message(ui("图片已保存并选中。勾选要发送的屏幕后，点“显示到屏幕”。"));});
async function loadTemplate(id){const chosen=state.templates.find(t=>t.id===id);if(!chosen)throw Error(ui("请选择图片"));const t=await api("/api/templates/"+chosen.id);++previewSequence;clearTimeout(previewTimer);const s=JSON.parse(t.spec);if(s.kind!=="image")throw Error(ui("此处只编辑图片"));if(s.builtin||s.native_frame){$("publish-template").value=t.id;showSaved();message(ui("此图已是原生像素，直接应用到屏幕即可。"));openTab("screens");document.querySelector('[name="page"][value="'+(s.builtin_layout==="calendar"?"calendar":"publish")+'"]').checked=true;if(s.builtin_layout==="calendar")$("calendar-theme").value="photo_calendar";pageControls();return;}editingTemplate=t.id;$("edit-template").value=t.id;$("template-name").value=t.title;await loadImage(s.image,s.crop||{mode:"stretch",zoom:1,x:0,y:0});editLabel();await draftPreview();}
$("load-template").onclick=()=>perform($("load-template"),()=>loadTemplate($("edit-template").value));
let savedImageSignature="",savedImageOptions=[];
async function publishTemplate(id){const t=state.templates.find(x=>x.id===id),s=t?JSON.parse(t.spec||"{}"):{};if(s.builtin||s.native_frame||s.builtin_layout==="calendar"){await loadTemplate(id);return;}$("publish-template").value=id;try{localStorage.setItem("elink-last-publish-template",id);}catch(_){}showSaved();document.querySelector('[name="page"][value="publish"]').checked=true;openTab("screens");pageControls();message(ui("已选中图片。点“显示到屏幕”发送到勾选的屏幕。"));}
function restorePublishChoice(){try{const last=localStorage.getItem("elink-last-publish-template");if(last&&[...$("publish-template").options].some(o=>o.value===last)){$("publish-template").value=last;showSaved();pageControls();}}catch(_){}}
function savedImages(images=savedImageOptions){
    savedImageOptions=images;
    if($("content").hidden||!$("saved-gallery").open)return;
    const signature=JSON.stringify(images.map(t=>[t.id,t.title,t.sha256]));if(signature===savedImageSignature)return;savedImageSignature=signature;
    const host=$("saved-images");host.replaceChildren();
    if(!images.length){const p=document.createElement("p");p.className="hint";p.textContent=ui("还没有保存图片，上传或选用内置图后会显示在这里。");host.append(p);}
    for(const t of images){
        const tile=document.createElement("div"),image=document.createElement("img"),title=document.createElement("span"),actions=document.createElement("div"),apply=document.createElement("button"),edit=document.createElement("button");
        tile.className="image-choice";image.width=250;image.height=122;image.loading="lazy";image.decoding="async";image.fetchPriority="low";
        image.dataset.path="/api/templates/"+t.id+"/preview.png?v="+t.sha256;image.alt=t.title;title.textContent=t.choice_title||t.title;
        actions.className="tile-actions";apply.type=edit.type="button";apply.textContent=ui("显示到屏幕");edit.textContent=ui("编辑");
        apply.setAttribute("aria-label",ui("显示 {0} 到屏幕",t.choice_title||t.title));edit.setAttribute("aria-label",ui("编辑 {0}",t.choice_title||t.title));
        apply.onclick=()=>perform(apply,()=>publishTemplate(t.id));edit.onclick=()=>perform(edit,()=>loadTemplate(t.id));
        actions.append(apply,edit);tile.append(image,title,actions);host.append(tile);
    }
    loadVisibleThumbnails(host);
}
$("saved-gallery").ontoggle=()=>savedImages();
$("new-template").onclick=()=>{editingTemplate="";$("edit-template").value="";$("template-name").value=ui("我的图片");upload="";cropImage=null;cropOriginal=null;++cropLoad;$("upload").value="";kindControls();editLabel();};
$("edit-template").onchange=editLabel;
$("delete-template").onclick=()=>perform($("delete-template"),async()=>{const id=$("edit-template").value,t=state.templates.find(t=>t.id===id);if(!t)throw Error(ui("请选择要删除的模板"));if(!await confirmAction(ui("删除“{0}”？引用它的自动更新计划会停止，已排队任务和历史画面保留。", t.title)))return;const r=await api("/api/templates/delete",{id});if(editingTemplate===id)$("new-template").onclick();await refresh();editLabel();message(ui("模板已删除{0}。历史任务保留。", r.stopped_plans?ui("，已停止 {0} 项关联计划", r.stopped_plans):""));});
$("export-backup").onclick=()=>perform($("export-backup"),async()=>{await ELinkLocal.api("/api/state/summary");ELinkLocal.backup();message(ui("备份已下载；设备、图片和提醒仅保存在当前浏览器。"));});
$("previous-backup").onclick=()=>perform($("previous-backup"),()=>ELinkLocal.previousBackup());
$("restore-file").onchange=()=>perform($("restore-file"),async()=>{const file=$("restore-file").files[0];if(!file)return;if(file.size>150000000)throw Error(ui("备份过大"));const value=JSON.parse(await file.text());await ELinkLocal.validateImport(structuredClone(value));if(!await confirmAction(ui("将恢复此备份到当前浏览器，原数据会自动备份。旧队列和更新计划不会自动执行，请连接设备核对提醒。")))return;await ELinkLocal.importBackup(value);targets.clear();$("previous-backup").hidden=false;await refresh();message(ui("备份已导入；请连接屏幕并读取状态。旧队列已停止。"));});
$("jobs-live").onchange=()=>jobsTable();
$("jobs-refresh").onclick=()=>perform($("jobs-refresh"),async()=>{await refresh();jobsTable(true);});
document.addEventListener("DOMContentLoaded",async()=>{
    try{
        const c=await api("/api/config");
        token=c.token;firmwareVersions=c.firmware_versions||{};
        initGallery(c.gallery||[]);initOperationDialog();
        $("previous-backup").hidden=!c.has_previous_backup;$("version").textContent="Web "+c.version;
        await refresh();
        restorePublishChoice();editLabel();resetReminder();
        observePagePreviews();
        nextPreviewMinute();
        setInterval(()=>refresh().catch(e=>{$("health").textContent=ui("管理端不可用");message(e.message,true);}),2500);
        await portableRestore();
    }catch(e){$("health").textContent=ui("本地工作区不可用");message(e.message,true);}
},{once:true});

function connectionMode(){ $("receive-window").hidden=$("connection-mode").value!=="window"; }
$("connection-mode").onchange=connectionMode;

function minuteWarning(){$("minute-warning").hidden=Number($("refresh-minutes").value)!==1;}
$("refresh-minutes").onchange=minuteWarning;
$("clock-timezone").onchange=()=>{updateClockPreview();largeDatePreview();showSaved();fleet();};

function repeatFields(){$("reminder-weekdays").hidden=$("reminder-repeat").value!=="custom";}
$("reminder-repeat").onchange=repeatFields;
function reminderOptions(due,preview=false){
    const value=$("reminder-repeat").value,mode=$("reminder-mode").value;
    const mask=value==="custom"?[...document.querySelectorAll('[name="repeat-day"]:checked')].reduce((n,input)=>n|Number(input.value),0):Number(value);
    if(value==="custom"&&!mask&&!preview)throw Error(ui("请至少选择一个重复日期"));
    const led=mode==="full-led",minutes=led?Number($("reminder-led-minutes").value):0;
    if(led&&!preview)ELinkProtocol.int(minutes,1,30,ui("LED 闪烁时长"));
    return {large_red:["red","both"].includes(mode),led_blink:["led","both"].includes(mode),
        ...(mode.startsWith("full")?{led_minutes:led?(preview?15:minutes):0}:{}),repeat_mask:mask,
        check_minutes:Number($("reminder-check").value),duration_minutes:Number($("reminder-duration").value),utc_offset:-new Date(due*1000).getTimezoneOffset()*60};
}

let refreshPending=null;
function refresh(){
    if(!refreshPending)refreshPending=updateState().finally(()=>{refreshPending=null;});
    return refreshPending;
}

$("console-language").onchange=async event=>{
    const selector=event.target;
    selector.disabled=true;
    const currentId=$("publish-template").value;
    const current=state.templates.find(t=>t.id===currentId);
    const originalPath=current&&JSON.parse(current.spec).builtin;
    const art=galleryByPath.get(originalPath);
    const theme=$("calendar-theme").value;
    ELinkI18n.select(event.target.value);
    delete $("ota-device").dataset.list;
    ELinkBLE.syncActivation();
    renderStaticLanguage();
    setMenuLayout();syncMenuState();
    if(!$("help").hidden){$("page-caption").textContent=ui("设备连接、使用和故障排查");filterGuide();}
    else $("page-caption").textContent=ui("选择 ELINK 开头的设备");
    translateActionLabels();
    setCalendarLanguage(theme);
    largeDatePreview();
    $("page-title").textContent=document.querySelector("[data-tab].active").textContent;
    renderGalleryCards();
    albumListKey=savedImageSignature="";
    for(const id of ["fleet","reminder-list","jobs","live-jobs"])$(id).replaceChildren();
    $("reminder-form-title").textContent=editingReminder?ui("编辑任务提醒"):ui("添加任务提醒");
    $("save-reminder").textContent=editingReminder?ui("保存修改"):ui("添加提醒");
    $("reminder-zone").textContent=ui("按本机时区：{0}",Intl.DateTimeFormat().resolvedOptions().timeZone);
    $("portable-status").textContent=portable.device?.gatt?.connected
        ?ui("已连接 {0} · 本机蓝牙",state.devices.find(d=>d.address===portable.address)?.state?.ble_name||portable.device.name):ui("在列表中连接已登记屏幕，或搜索并连接附近屏幕");
    try{
        const path=art?.path;
        if(path && path!==originalPath){
            let id="";
            try{id=await builtinTemplate(path);}catch(error){message(error.message,true);}
            await refresh();
            if($("publish-template").value===currentId)$("publish-template").value=id;
            showSaved();
            pageControls();
        }else await refresh();
        kindControls();
        pageControls();
        jobsTable(true);
        await reminderPreview();
    }catch(e){message(e.message,true);}
    finally{selector.disabled=false;}
};

function refreshTimePreviews(){if(!$("screens").hidden){updateClockPreview();largeDatePreview();}}
function observePagePreviews(){
    const images=document.querySelectorAll(".page-choices img, #large-date-preview");
    if(typeof IntersectionObserver==="undefined"){
        for(const image of images)visiblePagePreviews.add(image);
        refreshTimePreviews();
        return;
    }
    const observer=new IntersectionObserver(entries=>{
        for(const {target,isIntersecting} of entries){
            if(isIntersecting)visiblePagePreviews.add(target);
            else visiblePagePreviews.delete(target);
        }
        refreshTimePreviews();
    });
    for(const image of images)observer.observe(image);
}
function nextPreviewMinute(){setTimeout(()=>{if(!document.hidden)refreshTimePreviews();nextPreviewMinute();},60000-Date.now()%60000+20);}
document.addEventListener("visibilitychange",()=>{if(!document.hidden)refreshTimePreviews();});

// Remember which collapsed advanced sections this browser opened; the ids are stable across releases.
function initAdvancedMemory(){
    const key="elink-advanced-open";
    let saved={};
    try{saved=JSON.parse(localStorage.getItem(key)||"{}")||{};}catch{}
    if(typeof saved!=="object"||Array.isArray(saved))saved={};
    for(const details of document.querySelectorAll("details.advanced")){
        if(!details.id)continue;
        if(Object.hasOwn(saved,details.id))details.open=!!saved[details.id];
        details.addEventListener("toggle",()=>{try{saved[details.id]=details.open;localStorage.setItem(key,JSON.stringify(saved));}catch{}});
    }
}
initAdvancedMemory();

$("go-ota").onclick=()=>{openTab("firmware");
};

function otaPowerInfo(result,sourceId){
    const en=ELinkI18n.language==="en", current=firmwareVersions[sourceId];
    const known=["1.5.60","1.5.61","1.5.62","1.5.63","1.5.64","1.5.65","1.5.66","1.5.67","2.0.0","2.0.1","2.0.2","3.0.2","3.0.3","3.0.4","3.0.5","3.0.6","3.0.7","3.0.8"].includes(current),limit=[da201,da302,da303,da304,da305,da306,da306rc,da307,daTV].includes(sourceId)?2850:known?2800:2900;
    const sampled=result.guard_mv,latest=result.battery_mv_after_rejection;
    const why=known?(sampled? (en?"Measured "+sampled+" mV at the OTA check.":"升级检查读到 "+sampled+" mV。"):(en?"No valid ADC sample at the OTA check.":"升级检查没有有效的 ADC 读数。")):
        (en?"The receiver reported a low or unavailable reading. It does not return the exact OTA sample.":"设备报告电压偏低或采样无效。旧固件未返回检查瞬间的读数。");
    const later=latest?(en?"After rejection, the filtered reading was "+latest+" mV.":"拒绝后显示电压为 "+latest+" mV（平滑值）。"):(en?"No display voltage available.":"未读到显示电压。");
    return en?"OTA refused before transfer (0 bytes). Receiver "+(current||"—")+", minimum "+limit+" mV. "+why+" "+later:
        "设备拒绝开始升级，已发送 0 字节。当前固件 "+(current||"版本未知")+"，门槛 "+limit+" mV。"+why+later;
}
$("check-volts").onclick=async()=>{
    const button=$("check-volts"),box=$("sample-volts"),en=ELinkI18n.language==="en";
    button.disabled=true;
    try{
        const d=singleDevice(),s=d.state;
        if(!otaLinkReady(d))throw Error(en?"Connect one display and read its status first.":"请先连接一台屏幕并读取状态。");
        if(!ELinkProtocol.otaBoard(s,firmwareVersions))throw Error(en?"Unsupported display.":"未识别屏幕型号。");
        const version=firmwareVersions[s.firmware_id],limit=["1.5.60","1.5.61","1.5.62","1.5.63","1.5.64","1.5.65","1.5.66","1.5.67","2.0.0","2.0.1","2.0.2","3.0.2","3.0.3","3.0.4","3.0.5","3.0.6","3.0.7","3.0.8"].includes(version)?(s.hardware_code===3?2850:2800):2900,readings=[];
        const who=(screenName(d.address))+" · "+(version||"—")+" · "+(s.hardware_code===3?(en?"Console minimum ":"网页升级门槛 "):(en?"Receiver limit ":"当前固件门槛 "))+limit+" mV";
        for(let i=0;i<10;i++){
            if(i)await new Promise(r=>setTimeout(r,1050));
            if(singleDevice().address!==d.address||!otaLinkReady(d)||ELinkBLE.working())throw Error(en?"Device changed or busy.":"设备已变更、断开或正在执行任务。");
            const mv=await ELinkBLE.displayVoltage(d.address);
            readings.push(mv);
            box.textContent=who+"\n"+(en?"Filtered reading ":"显示电压 ")+(i+1)+"/10   "+readings.map(x=>x??"—").join(" · ")+" mV";
        }
        const ok=readings.filter(Number.isFinite);
        const range=ok.length?Math.min(...ok)+"–"+Math.max(...ok)+" mV":"—";
        const msg=ok.length<10?(en?"Some readings are unavailable.":"有无效读数。"):
            Math.max(...ok)<limit?(en?"All display readings were below the limit.":"显示电压持续低于门槛。"):
            Math.min(...ok)<limit?(en?"Readings crossed the limit.":"显示电压在门槛附近波动。"):
            (en?"Display readings reached the limit. The guard sample can differ.":"显示电压达到门槛，实际检查读数仍可能不同。");
        box.textContent+="\n"+range+" · "+msg;
    }catch(e){box.textContent=e.message;}finally{button.disabled=false;}
};
