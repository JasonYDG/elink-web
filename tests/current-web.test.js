"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const root=path.join(__dirname,".."),read=f=>fs.readFileSync(path.join(root,f),"utf8");
global.ELinkProtocol=require("../protocol.js");
const OTA=require("../ota.js");
test("the active console uses the board-specific bundles, checks their contents and requires UPDATE",async()=>{
    const html=read("index.html"),code=read("app.js");
    const config=JSON.parse(read("config.json"));
    const pkg=attr=>JSON.parse(read(html.match(new RegExp('data-'+attr+'="([^"]+)"'))[1]));
    const om=pkg('package'),da=pkg('da-package');
    const labels=[["fa7cf2b5",1,"2.0.2"],["84f3a11e",5,"2.0.2"],["9b7d063d",3,"3.0.8"]];
    assert.equal((await OTA.validate(om)).targets,2);
    const all=[...om.images,da];
    for(const [id,hardware_code,version] of labels){
        const image=all.find(i=>i.firmware_id===id);
        assert.equal((await OTA.validate(image,image.board)).version,version);
        assert.equal(config.firmware_versions[id],version);
        assert.equal(ELinkProtocol.lampChannels({hardware_code,firmware_id:id}),3);
        for(const other of all.filter(i=>i!==image))await assert.rejects(OTA.validate(image,other.board));
        await assert.rejects(OTA.validate({...image,sha256:"0".repeat(64)},image.board));
    }
    assert.match(code.slice(code.indexOf('$("ota-install").onclick')),/await confirmAction\([^]*?,"UPDATE"\)[^]*?await queue\("ota"/);
});
