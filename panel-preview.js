"use strict";
const ELinkPanelPreview = (() => {
    const modules = new Map();
    const requests = new WeakMap();
    function load(fourColor) {
        if (!modules.has(fourColor)) modules.set(fourColor, (async () => {
            const response = await fetch(fourColor==="legacy-4"?"panel-preview-four.wasm?v=1.5.54":fourColor==="legacy-3"?"panel-preview.wasm?v=1.1.59":typeof fourColor==="string"&&/^(old|week)-/.test(fourColor)?"panel-"+fourColor+".wasm":fourColor==="da"?"panel-preview-da.wasm":fourColor ? "panel-preview-four-162.wasm" : "panel-preview-162.wasm");
            if (!response.ok) throw Error("Panel preview HTTP "+response.status);
            const {instance} = await WebAssembly.instantiate(await response.arrayBuffer(), {});
            return instance.exports;
        })().catch(error => { modules.delete(fourColor); throw error; }));
        return modules.get(fourColor);
    }
    async function show(image, mode, zone, english, millivolts, now = new Date(), fourColor = false) {
        const t = ELinkProtocol.wall(zone, now);
        const version=typeof selected==="function"&&typeof firmwareVersions!=="undefined"&&firmwareVersions[selected()?.state?.firmware_id];const legacy=version&&version.localeCompare("1.5.57","en",{numeric:true})<0;const da=typeof selected==="function"&&selected()?.state?.hardware_code===3;const old=(mode===6||mode===18)&&typeof firmwareVersions!=="undefined"&&firmwareVersions[selected()?.state?.firmware_id]==="1.5.58";const weekly=mode===27||(mode===26&&(!selected()?.state?.firmware_id||["1.5.61","1.5.62","1.5.63","1.5.64","1.5.65","1.5.66","1.5.67","2.0.0","2.0.1","2.0.2","3.0.2","3.0.3","3.0.4","3.0.5","3.0.6","3.0.7","3.0.8"].includes(firmwareVersions[selected().state.firmware_id])));const key = [mode,zone,english,millivolts,fourColor,da,old,weekly,legacy,t.year,t.month,t.day,
                     mode===0?t.hour:0,mode===0?t.minute:0].join("|");
        if (requests.get(image)===key) return;
        if(requests.has(image) && requests.get(image).split("|")[2]!==String(english))image.removeAttribute("src");
        requests.set(image,key);
        try {
            const native = await load(legacy?(fourColor?"legacy-4":"legacy-3"):weekly?"week-"+(da?"s":fourColor?"b":"v"):old?"old-"+(da?"da":fourColor?"quad":"tri"):da?"da":fourColor);
            if (requests.get(image)!==key) return;
            const lunar = ELinkProtocol.lunar(t.year,t.month,t.day);
            if(weekly)native.week_style(Number(mode===27));
            const p = native.render_preview(weekly?26:mode, Number(english), t.year,t.month,t.day,
                t.weekday,t.hour,t.minute,...lunar,millivolts||0,25);
            if (!p) throw Error("Unsupported panel layout");
            const frame = new Uint8Array(native.memory.buffer,p,8000);
            image.src = "data:image/png;base64,"+ELinkRenderer.png(frame,fourColor);
        } catch(error) {
            if (requests.get(image)!==key) return;
            image.removeAttribute("src");
            image.alt = t.year+"-"+String(t.month).padStart(2,"0")+"-"+String(t.day).padStart(2,"0")+" · "+zone;
            requests.delete(image);
            console.warn("Panel preview",error);
        }
    }
    function cancel(image) { requests.delete(image); }
    function alertPng(encoded,textRecord=false) {
        const frame = ELinkProtocol.decode64(encoded);
        // The device adds the date background after loading the stored alert.
        for (let x=textRecord?0:5; x<(textRecord?250:83); x++) for (let y=textRecord?0:5; y<(textRecord?32:25); y++) {
            const offset=(249-x)*16+(y>>3);
            frame[4000+offset] |= frame[offset] & (128>>(y&7));
        }
        return ELinkRenderer.png(frame,true);
    }
    return {show,cancel,alertPng};
})();
