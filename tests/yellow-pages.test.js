"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const fs=require("node:fs"), path=require("node:path"), crypto=require("node:crypto");

// Hashes of the OM6626 frame read after the JD79651 refresh on 2026-11-27 12:35.
// For photo calendars only the 76-column date area is generated on the device.
const expected = [
  [
    0,
    "31d29c05bd0a880559ea4a2988a325143b41c50cf8ca1d00cb07e41603745d64"
  ],
  [
    3,
    "97e97b735123ef6a260d258fdc4eda8d7409ed8bda4e0ca763bf04dbf04585b0"
  ],
  [
    17,
    "b3741f95b0403620d81a74932309607afdc073213336696269f58607d7f30b1d"
  ],
  [
    9,
    "926c9854c4a9373c8c49260114146e97040bab4ac3e71ab696c955b25784634f"
  ],
  [
    10,
    "daa52e53c841ef879d21eb196f46de332085c0af0d7100ef6852e5a7198087ac"
  ],
  [
    11,
    "f211bea6e95418c743c5857d6fada2de65b97e43623b4ce23021e9bbb44347e5"
  ],
  [
    12,
    "a56d36158b5dd132157006d0a51c74a5a059ddd4dcde17e44443031997e6b91c"
  ],
  [
    13,
    "66fcdaaa04edc4abfe88b58c1b60ace63b99cfd54c27c4e7f50b129fb0b3ed7c"
  ],
  [
    14,
    "d6e034a2a2bb3c56b6d9ca5eb24130986958c9c6c63329f0ff9c23534aaf420a"
  ],
  [
    15,
    "7c2658c53a5fde5779d83fcfb8263751aeb499450cea001475f0bac64c335403"
  ],
  [
    16,
    "f923d1a5b29349be1fb9242bb3aec221262b2dc98e38c5bfe7c9d7dae3ad9e26"
  ],
  [
    20,
    "c5e6d4c1d59a011152d73940a02a7c400c672c5636f83130b75f2e4f3d8e9b2a"
  ],
  [
    21,
    "f184d889460ff67d0bf3cfa39d64fec7eb05887edc7588635f387cadff7c7f05"
  ],
  [
    22,
    "a7ab82ddaccfc6821d59dd32f871dfe4f72a3bb33ab5cb5a531a17dbdaf66049"
  ],
  [
    23,
    "f8ec61f27d731b014cb6a9a2a25e933eeae6095a333ffb85c65a67c68f1b11cf"
  ],
  [
    24,
    "7fa81397361a36ee146ead3037fbbb0d8c7f53176702769729e22b5c718c54b5"
  ],
  [
    25,
    "c7cb12ac6fd0a7e2fbc62608cc8ac784591ab15b3f8ad0519cc35b8e127441de"
  ],
  [
    6,
    "4dba3b83760e0806bdb8af18054eff45b323548a4a0c98ba2830b9125ef35596"
  ],
  [
    18,
    "0c3706fa2108fb78f130932a4ea704e0332b60a1cc4d3d442baed5210e15591e"
  ]
];
test("four-colour web previews match the ARM clock and calendar frames", async () => {
    const wasm=fs.readFileSync(path.join(__dirname,"../panel-preview-four.wasm"));
    const {instance}=await WebAssembly.instantiate(wasm,{});
    for(const [mode,sha] of expected){
        const p=instance.exports.render_preview(mode,0,2026,11,27,5,12,35,6,9,19,3000);
        assert.ok(p);
        const frame=Buffer.from(instance.exports.memory.buffer,p,8000);
        const area=[6,18].includes(mode)?Buffer.concat([frame.subarray(0,1216),frame.subarray(4000,5216)]):frame;
        assert.equal(crypto.createHash("sha256").update(area).digest("hex"),sha,"mode "+mode);
    }
});

test("the four-colour reminder preview highlights the date paper and preserves ink and message body",()=>{
    const vm=require("node:vm"), P=require("../protocol.js");
    const frame=new Uint8Array(8000); frame.fill(255,0,4000);
    const offset=(249-10)*16+1;
    frame[offset]&=~192; frame[offset+4000]|=64; // adjacent black and red foreground
    const context={ELinkProtocol:P,ELinkRenderer:{png(data,four){assert.equal(four,true);return data;}}};
    const source=fs.readFileSync(path.join(__dirname,"../panel-preview.js"),"utf8");
    const preview=vm.runInNewContext(source+"\nELinkPanelPreview",context);
    const after=preview.alertPng(P.bytes64(frame));
    for(let x=0;x<250;x++)for(let y=0;y<128;y++){
        const i=(249-x)*16+(y>>3),bit=128>>(y&7);
        assert.equal(after[i]&bit,frame[i]&bit);
        const expected=frame[i+4000]|(x>=5&&x<83&&y>=5&&y<25?frame[i]&bit:0);
        assert.equal(after[i+4000]&bit,expected&bit);
    }
});
