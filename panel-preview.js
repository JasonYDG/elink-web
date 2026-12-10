"use strict";
const ELinkPanelPreview = (() => {
    let modulePromise;
    const requests = new WeakMap();
    function load() {
        if (!modulePromise) modulePromise = (async () => {
            const response = await fetch("panel-preview.wasm?v=1.1.59");
            if (!response.ok) throw Error("Panel preview HTTP "+response.status);
            const {instance} = await WebAssembly.instantiate(await response.arrayBuffer(), {});
            return instance.exports;
        })().catch(error => { modulePromise = null; throw error; });
        return modulePromise;
    }
    async function show(image, mode, zone, english, millivolts, now = new Date()) {
        const t = ELinkProtocol.wall(zone, now);
        const key = [mode,zone,english,millivolts,t.year,t.month,t.day,
                     mode===0?t.hour:0,mode===0?t.minute:0].join("|");
        if (requests.get(image)===key) return;
        requests.set(image,key);
        try {
            const native = await load();
            if (requests.get(image)!==key) return;
            const lunar = ELinkProtocol.lunar(t.year,t.month,t.day);
            const p = native.render_preview(mode, Number(english), t.year,t.month,t.day,
                t.weekday,t.hour,t.minute,...lunar,millivolts||0);
            if (!p) throw Error("Unsupported panel layout");
            const frame = new Uint8Array(native.memory.buffer,p,8000);
            image.src = "data:image/png;base64,"+ELinkRenderer.png(frame);
        } catch(error) {
            if (requests.get(image)!==key) return;
            image.removeAttribute("src");
            image.alt = t.year+"-"+String(t.month).padStart(2,"0")+"-"+String(t.day).padStart(2,"0")+" · "+zone;
            requests.delete(image);
            console.warn("Panel preview",error);
        }
    }
    function cancel(image) { requests.delete(image); }
    return {show,cancel};
})();
