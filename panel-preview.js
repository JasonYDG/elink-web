"use strict";
const ELinkPanelPreview = (() => {
    const modules = new Map();
    const requests = new WeakMap();
    function load(fourColor) {
        if (!modules.has(fourColor)) modules.set(fourColor, (async () => {
            const response = await fetch(fourColor ? "panel-preview-four.wasm?v=1.5.54" : "panel-preview.wasm?v=1.1.59");
            if (!response.ok) throw Error("Panel preview HTTP "+response.status);
            const {instance} = await WebAssembly.instantiate(await response.arrayBuffer(), {});
            return instance.exports;
        })().catch(error => { modules.delete(fourColor); throw error; }));
        return modules.get(fourColor);
    }
    async function show(image, mode, zone, english, millivolts, now = new Date(), fourColor = false) {
        const t = ELinkProtocol.wall(zone, now);
        const key = [mode,zone,english,millivolts,fourColor,t.year,t.month,t.day,
                     mode===0?t.hour:0,mode===0?t.minute:0].join("|");
        if (requests.get(image)===key) return;
        requests.set(image,key);
        try {
            const native = await load(fourColor);
            if (requests.get(image)!==key) return;
            const lunar = ELinkProtocol.lunar(t.year,t.month,t.day);
            const p = native.render_preview(mode, Number(english), t.year,t.month,t.day,
                t.weekday,t.hour,t.minute,...lunar,millivolts||0);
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
    function alertPng(encoded) {
        const frame = ELinkProtocol.decode64(encoded);
        // The device adds the date background after loading the stored alert.
        for (let x=5; x<83; x++) for (let y=5; y<25; y++) {
            const offset=(249-x)*16+(y>>3);
            frame[4000+offset] |= frame[offset] & (128>>(y&7));
        }
        return ELinkRenderer.png(frame,true);
    }
    return {show,cancel,alertPng};
})();
