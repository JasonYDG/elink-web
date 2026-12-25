"use strict";
let operationRun=null,operationCloseTimer=null;
function operationFailure(text){if(operationRun)operationRun.error=text;}
function operationWaiting(){return !deviceRequests&&state.jobs.some(j=>["queued","waiting"].includes(j.status))&&!state.jobs.some(j=>["running","awaiting_display"].includes(j.status));}
function updateOperationElapsed(){if(operationRun)$("operation-elapsed").textContent=ui("本次已用时 {0} 秒 · {1}", Math.floor(((operationRun.end??Date.now())-operationRun.start)/1000), operationRun.end===undefined?ui("正在处理，请查看当前阶段"):ui("操作已结束"));}
function updateOperationDialog(busy){
    const dialog=$("operation-dialog");
    if(busy){
        clearTimeout(operationCloseTimer);operationCloseTimer=null;
        if(!operationRun||operationRun.end!==undefined){operationRun={start:Date.now(),previous:new Set(state.jobs.map(j=>j.id)),ids:new Set(),error:""};$("operation-elapsed").textContent=ui("本次已用时 0 秒 · 正在准备操作");}
        delete operationRun.end;
        for(const j of state.jobs)if(unfinished.includes(j.status)||!operationRun.previous.has(j.id))operationRun.ids.add(j.id);
        const active=state.jobs.filter(j=>unfinished.includes(j.status)),waiting=operationWaiting();$("operation-title").textContent=active.length===1?(actions[active[0].action]||ui("正在处理")):active.length>1?ui("正在处理 {0} 项任务", active.length):ui("正在处理");$("operation-help").hidden=true;$("operation-close").hidden=!waiting;$("operation-close").textContent=waiting?ui("返回屏幕列表连接"):ui("关闭并查看结果");$("operation-error").hidden=true;
        $("operation-help").textContent=ui("正在处理，请稍候。排队任务可取消。");
        if(!waiting)delete operationRun.hideWaiting;
        if(!dialog.open&&!operationRun.hideWaiting)dialog.showModal();
        return;
    }
    if(!operationRun)return;
    $("operation-help").hidden=false;$("operation-close").textContent=ui("关闭并查看结果");
    operationRun.end??=Date.now();updateOperationElapsed();
    for(const j of state.jobs)if(!operationRun.previous.has(j.id))operationRun.ids.add(j.id);
    const jobs=state.jobs.filter(j=>operationRun.ids.has(j.id)),failures=jobs.filter(j=>["failed","delivery_unknown"].includes(j.status));
    const error=operationRun.error||failures.map(j=>screenName(j.address)+"："+(j.error||labels[j.status])).join("\n");
    if(error){
        if(!dialog.open)dialog.showModal();
        if(jobs.length===1&&failures[0]?.receipt?.firmware_id===daTV&&failures[0].receipt.result==="ota_readback_verified"){
            clearTimeout(operationCloseTimer);operationCloseTimer=null;
            $("operation-title").textContent=ui("固件已提交 · 等待核对启动版本");
            $("operation-error").textContent=ELinkI18n.diagnostic(error);$("operation-error").hidden=false;
            $("operation-close").hidden=false;
            $("operation-help").textContent=ui("请连接原屏。若已是 3.0.8，请在“TV 激活”点“读取状态”核对 TV 令牌。");
            $("operation-note").textContent=ui("不会自动重复提交固件。");return;
        }
        const before=failures.length>0&&failures.length===jobs.length&&failures.every(j=>j.receipt?.result==="ota_preflight_failed");
        const refused=failures.length>0&&failures.length===jobs.length&&failures.every(j=>j.receipt?.result==="ota_begin_rejected");
        clearTimeout(operationCloseTimer);operationCloseTimer=null;
        $("operation-title").textContent=before?ui("升级前检查未通过"):refused?ui("设备拒绝开始升级"):ui("操作需要核对");
        $("operation-error").textContent=ELinkI18n.diagnostic(error);$("operation-error").hidden=false;$("operation-close").hidden=false;
        $("operation-help").textContent=(before||refused)?ui("原固件仍在运行。"):ui("请核对失败原因和设备画面，再决定后续操作。");
        $("operation-note").textContent=(before||refused)?"":ui("本次结果待核对，关闭后可查看任务记录。");return;
    }
    const boot=jobs.find(j=>j.status==="succeeded"&&j.receipt?.boot_verified);
    if(boot&&jobs.length===1){
        $("operation-title").textContent=ui("固件 3.0.8 已升级");
        $("operation-help").textContent=ELinkI18n.diagnostic(boot.receipt.setup_note)||ui("TV 令牌已验证，校时完成。");
        $("operation-note").textContent=ui("本次结果已保存在任务记录中。");
        $("operation-close").hidden=false;
        if(boot.receipt.setup_note)return;
        if(!operationCloseTimer)operationCloseTimer=setTimeout(()=>{operationCloseTimer=null;if(operationBusy())return;dialog.close();operationRun=null;},4500);
        return;
    }
    const cancelled=jobs.length&&jobs.every(j=>j.status==="cancelled");$("operation-title").textContent=cancelled?ui("等待任务已取消"):ui("操作已完成");$("operation-help").textContent=cancelled?ui("已停止尚未执行的任务。"):jobs.length?ui("已收到设备完成回执。"):ui("请求处理完成。");
    if(!operationCloseTimer)operationCloseTimer=setTimeout(()=>{operationCloseTimer=null;if(operationBusy())return;dialog.close();operationRun=null;},650);
}
function initOperationDialog(){
    const dialog=$("operation-dialog");dialog.addEventListener("cancel",e=>{if(operationBusy())e.preventDefault();else operationRun=null;});
    $("operation-close").onclick=()=>{if(operationWaiting()){operationRun.hideWaiting=true;dialog.close();}else if(!operationBusy()){dialog.close();operationRun=null;}};
    setInterval(updateOperationElapsed,1000);
}
