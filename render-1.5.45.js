"use strict";
function createPanelRenderer(largeText=false,insetStatus=false){
    const P=ELinkProtocol;
    const batteryX=insetStatus?188:194,statusLeft=batteryX-18;
    let fontIndex;const fonts=new Map();
    function canvas(w=250,h=122){const c=document.createElement("canvas");c.width=w;c.height=h;return c;}
    async function font(size){
        fontIndex??=fetch("fonts/text-fonts.json?v=wqy-1.5.33").then(r=>{if(!r.ok)throw Error("点阵字库目录加载失败");return r.json();}).catch(e=>{fontIndex=null;throw e;});
        const meta=(await fontIndex).sizes[size];if(!meta)throw Error("点阵字库不支持字号："+size);
        if(!fonts.has(size))fonts.set(size,(async()=>{
            const r=await fetch("fonts/"+meta.file+"?v=wqy-1.5.33");if(!r.ok)throw Error("点阵字库加载失败："+size);
            const bytes=new Uint8Array(await r.arrayBuffer());if(bytes.length!==meta.bytes||await P.sha256(bytes)!==meta.sha256)throw Error("点阵字库校验失败："+size);
            const v=P.view(bytes),count=v.getUint32(8,true),start=12+count*9,glyphs=new Map();
            if(String.fromCharCode(...bytes.subarray(0,4))!=="ELF1"||v.getUint32(4,true)!==size||count!==meta.glyphs||start>bytes.length)throw Error("点阵字库格式无效");
            let end=start,previous=-1;
            for(let i=0;i<count;i++){const pos=12+i*9,cp=v.getUint32(pos,true),offset=start+v.getUint32(pos+4,true),width=bytes[pos+8],stride=Math.ceil(width/8);if(cp<=previous||cp>0x10ffff||!width||offset!==end||offset+stride*size>bytes.length)throw Error("点阵字形无效");glyphs.set(cp,{width,stride,offset});end=offset+stride*size;previous=cp;}
            if(end!==bytes.length)throw Error("点阵字库长度无效");return {bytes,glyphs};
        })().catch(e=>{fonts.delete(size);throw e;}));return fonts.get(size);
    }
    const panelSources=new Map();
    async function panelSource(key){
        if(!panelSources.has(key))panelSources.set(key,(async()=>{
            const latin=key==="latin",name=latin?"panel-terminus.json":"panel-wqy-"+key+".gz";
            const response=await fetch("fonts/"+name+"?v=1.5.40");
            if(!response.ok)throw Error("Panel font could not be loaded");
            if(latin)return response.json();
            const stream=new Blob([await response.arrayBuffer()]).stream().pipeThrough(new DecompressionStream("gzip"));
            const data=new Uint8Array(await new Response(stream).arrayBuffer()),stride=key==="bold"?50:Math.ceil(key/8)*key+2;
            if(data.length%stride)throw Error("Invalid panel font");
            const entries=new Map();
            for(let pos=0;pos<data.length;pos+=stride)entries.set(data[pos]+256*data[pos+1],data.subarray(pos+2,pos+stride));
            return entries;
        })().catch(e=>{panelSources.delete(key);throw e;}));
        return panelSources.get(key);
    }
    function unpackCell(bytes,width,rows,size,top){
        const bits=new Uint8Array(size*width),stride=Math.ceil(width/8);
        for(let y=0;y<rows;y++)if(y+top>=0&&y+top<size)for(let x=0;x<width;x++)
            bits[(y+top)*width+x]=Number(Boolean(bytes[y*stride+(x>>3)]&(128>>(x&7))));
        return {width,bits};
    }
    async function panelCell(ch,size){
        const cp=ch.codePointAt(0);
        if(cp>=32&&cp<=126){
            const strike=[32,28,24,22,20,18,16,14,12].find(n=>n<=size);
            const face=(await panelSource("latin"))[strike],len=Math.ceil(face.width/8)*strike*2;
            const hex=face.bits.slice((cp-32)*len,(cp-31)*len);
            return unpackCell(Uint8Array.from(hex.match(/../g),v=>parseInt(v,16)),face.width,strike,size,Math.floor((size-strike)/2));
        }
        if(cp>=0x3400&&cp<=0x9fff||cp>=0xf900&&cp<=0xfaff){
            const strike=size<16?12:16,raw=(await panelSource(strike)).get(cp);
            if(raw)return unpackCell(raw,strike,strike,size,Math.floor((size-strike)/2));
        }
        const {bytes,glyphs}=await font(size),g=glyphs.get(cp);
        if(!g)throw Error("点阵字库缺字："+ch);
        return unpackCell(bytes.subarray(g.offset),g.width,size,size,0);
    }
    async function mask(text,size,readCell=panelCell){
        const cells=await Promise.all(Array.from(String(text),ch=>readCell(ch,size)));
        const width=cells.reduce((n,c)=>n+c.width,0),bits=new Uint8Array(width*size);let off=0;
        for(const c of cells){for(let y=0;y<size;y++)bits.set(c.bits.subarray(y*c.width,(y+1)*c.width),y*width+off);off+=c.width;}
        return {width,height:size,bits};
    }
    async function paint(ctx,text,x,y,size,color="black",limit=24,right=244,bottom=122){
        let s=Array.from(String(text)).slice(0,limit).join("");if(!s)return;
        const readCell=largeText?alertCell:panelCell;
        if(largeText)size=Math.max(16,size);
        let m=await mask(s,size,readCell);
        for(const next of (largeText?[32,28,24,20,18,16]:[32,28,24,20,18,16,14,12]))if(next<size&&(m.width>right-x||y+m.height>bottom)){size=next;m=await mask(s,size,readCell);}
        while(s&&m.width>right-x){s=Array.from(s).slice(0,-1).join("");m=await mask(s+"…",size,readCell);}if(!s)return;
        let left=m.width,top=m.height;for(let yy=0;yy<m.height;yy++)for(let xx=0;xx<m.width;xx++)if(m.bits[yy*m.width+xx]){left=Math.min(left,xx);top=Math.min(top,yy);}
        ctx.fillStyle=color==="#be0000"&&size<18?"black":color;
        for(let yy=top;yy<m.height;yy++)for(let xx=left;xx<m.width;xx++)if(m.bits[yy*m.width+xx])ctx.fillRect(x+xx-left,y+yy-top,1,1);
    }
    async function statusIcon(ctx,percent){
        ctx.fillStyle="black";const rows=[48,56,60,567,1843,1023,252,120,252,1023,1843,567,60,56,48];
        rows.forEach((row,y)=>{for(let x=0;x<11;x++)if(row&(1<<(10-x)))ctx.fillRect(statusLeft+x,8+y,1,1);});
        ctx.fillRect(batteryX,10,17,11);ctx.fillStyle="white";ctx.fillRect(batteryX+2,12,13,7);
        ctx.fillStyle="black";ctx.fillRect(batteryX+17,13,2,5);
        if(Number.isFinite(percent))ctx.fillRect(batteryX+3,13,Math.round(percent*11/100),5);
        const m=await mask(Number.isFinite(percent)?percent+"%":"--%",largeText?16:12);
        for(let y=0;y<m.height;y++)for(let x=0;x<m.width;x++)if(m.bits[y*m.width+x])ctx.fillRect(batteryX+24+x,10+y,1,1);
    }
    function stamp(ctx,cell,x,y,color,weight=1,weightY=weight){
        ctx.fillStyle=color;
        for(let row=0;row<cell.height;row++)for(let col=0;col<cell.width;col++)
            if(cell.bits[row*cell.width+col])
                ctx.fillRect(x+col,y+row,Math.min(weight,cell.width-col),Math.min(weightY,cell.height-row));
    }
    async function wrapReminder(value,size,width,readCell=panelCell){
        const text=String(value??"").replace(/\r\n?/g,"\n").replace(/[\t ]+/g," ").trim();
        if(!text)return [];
        const widths=new Map();
        for(const ch of new Set(text.replaceAll("\n","")))widths.set(ch,(await readCell(ch,size)).width);
        const measure=s=>Array.from(s,ch=>widths.get(ch)).reduce((a,b)=>a+b,0);
        const lines=[];
        for(const paragraph of text.split("\n")){
            let line="";
            for(const token of paragraph.trim().match(/[A-Za-z0-9][A-Za-z0-9._:/+%-]*|./gu)??[]){
                if(token===" "&&!line)continue;
                if(measure(line+token)<=width){line+=token;continue;}
                if(/^[，。！？；：、）】]/u.test(token)&&Array.from(line.trimEnd()).length>1){
                    const chars=Array.from(line.trimEnd()),last=chars.pop();
                    lines.push(chars.join(""));line=last+token;continue;
                }
                if(line)lines.push(line.trimEnd());
                line="";
                for(const ch of token.trimStart()){
                    if(measure(line+ch)>width){lines.push(line);line="";}
                    line+=ch;
                }
            }
            lines.push(line.trimEnd());
        }
        return lines;
    }
    async function ellipsizeReminder(line,size,width,readCell=panelCell){
        const chars=Array.from(line.trimEnd());
        while((await mask(chars.join("")+"…",size,readCell)).width>width)chars.pop();
        return chars.join("").trimEnd()+"…";
    }
    async function reminderHeader(ctx,percent,date,due,daily=false){
        const supplied=typeof date==="string"?/^\d{4}-(\d{2})-(\d{2})$/u.exec(date):null;
        const today=new Date(),month=supplied?Number(supplied[1]):today.getMonth()+1;
        const day=supplied?Number(supplied[2]):today.getDate();
        const size=largeText?16:12,readCell=largeText?alertCell:panelCell;
        stamp(ctx,await mask(`${month}月${day}号`,size,readCell),8,8,"black");
        await statusIcon(ctx,percent);
        if(due){
            const label=await mask(ui("到期"),size,readCell);
            ctx.fillStyle="black";
            ctx.fillRect(84,5,label.width+10,largeText?21:18);
            stamp(ctx,label,89,8,"white");
            if(daily){
                const dailyLabel=await mask(largeText&&ELinkI18n.language==="en"?"DAILY":ui("每天"),size,readCell);
                stamp(ctx,dailyLabel,Math.min(102+label.width,statusLeft-3-dailyLabel.width),8,"black");
            }
        }else{
            ctx.fillStyle="black";ctx.fillRect(8,27,236,1);
        }
    }
    const hanGlyph=/\p{Unified_Ideograph}/u;
    async function alertCell(ch,size){
        if(size===16 && hanGlyph.test(ch)){
            const data=await panelSource("bold"),raw=data.get(ch.codePointAt(0));
            if(raw)return unpackCell(raw,17,16,16,0);
        }
        return panelCell(ch,size);
    }
    async function largeAlert(value,width,height,gap){
        const chars=Array.from(value);
        if(chars.length<2||chars.length>10||!/^[^\n]+$/u.test(value)||!hanGlyph.test(value))return null;
        const full=await mask(value,16,alertCell);
        for(const scale of [4,3,2]){
            if(full.width*scale<=width)return {cells:[full],scale};
            if(32*scale+gap>height)continue;
            const middle=value.length/2;
            const words=new Intl.Segmenter("zh-CN",{granularity:"word"}).segment(value);
            const breaks=Array.from(words,word=>word.index).slice(1).sort((a,b)=>Math.abs(a-middle)-Math.abs(b-middle));
            breaks.push(chars.slice(0,Math.ceil(chars.length/2)).join("").length);
            for(const split of breaks){
                const first=await mask(value.slice(0,split),16,alertCell);
                const second=await mask(value.slice(split),16,alertCell);
                if(Math.max(first.width,second.width)*scale<=width)return {cells:[first,second],scale};
            }
        }
        return null;
    }
    async function reminderPage(ctx,spec,percent){
        const title=String(spec.title??"").trim(),body=String(spec.body??"").trim();
        const value=[title,body===title?"":body].filter(Boolean).join("\n");
        if(!value)throw Error(ui("请输入提醒内容"));
        const contentY=28,contentHeight=94,width=234,gap=5;
        let lines,size;
        for(const candidate of hanGlyph.test(value)?[16]:[32,24,20,16]){
            size=candidate;
            lines=await wrapReminder(value,size,width,alertCell);
            if(lines.length*(size+gap)-gap<=contentHeight)break;
        }
        if(lines.length>4){
            lines=lines.slice(0,4);
            lines[3]=await ellipsizeReminder(lines[3],size,width,alertCell);
        }
        ctx.fillStyle="#be0000";ctx.fillRect(0,contentY,250,122-contentY);
        await reminderHeader(ctx,percent,spec.date,true,spec.repeat_mask===127);
        const big=largeText?await largeAlert(value,width,contentHeight,gap):null;
        if(big){
            const height=16*big.scale,y=contentY+Math.floor((contentHeight-big.cells.length*height-(big.cells.length-1)*gap)/2);
            for(const [index,cell] of big.cells.entries()){
                const left=Math.floor((250-cell.width*big.scale)/2),top=y+index*(height+gap);
                ctx.fillStyle="white";
                for(let row=0;row<16;row++)for(let col=0;col<cell.width;col++)
                    if(cell.bits[row*cell.width+col])ctx.fillRect(left+col*big.scale,top+row*big.scale,big.scale,big.scale);
            }
            return;
        }
        const y=contentY+Math.floor((contentHeight-lines.length*size-(lines.length-1)*gap)/2);
        for(const [index,line] of lines.entries()){
            if(!line)continue;
            const cell=await mask(line,size,alertCell);
            const x=lines.length<=2?Math.floor((250-cell.width)/2):8;
            stamp(ctx,cell,x,y+index*(size+gap),"white");
        }
    }
    async function listLines(title,limit){
        const readCell=largeText?alertCell:panelCell;
        const lines=await wrapReminder(title,16,168,readCell);
        if(lines.length>limit)lines[limit-1]=await ellipsizeReminder(lines[limit-1],16,168,readCell);
        return lines.slice(0,limit);
    }
    async function reminderList(ctx,items,percent,date){
        const size=largeText?16:12,readCell=largeText?alertCell:panelCell;
        await reminderHeader(ctx,percent,date,false);
        if(!items.length){
            const empty=await mask("今日无任务",size,readCell);
            stamp(ctx,empty,Math.floor((250-empty.width)/2),67,"black");
            return;
        }
        let y=31;
        const shown=Math.min(5,items.length);
        for(const [index,item] of items.slice(0,shown).entries()){
            const lines=await listLines(item.title,index===0&&shown<5?2:1);
            const [month,day]=item.date.split("/").map(Number);
            stamp(ctx,await mask(`${month}月${day}号`,size,readCell),largeText?182:184,largeText?y:y+2,"black");
            for(const line of lines){
                stamp(ctx,await mask(line,16,readCell),8,y,"black");
                y+=18;
            }
        }
        if(shown<items.length)stamp(ctx,await mask(`另有${items.length-shown}项`,size,readCell),96,8,"black");
    }
    function png(frame){const c=canvas();c.getContext("2d").putImageData(new ImageData(P.pixels(frame),250,122),0,0);return c.toDataURL("image/png").split(",")[1];}
    async function result(c){const r=P.quantize(c.getContext("2d").getImageData(0,0,250,122).data);return {png:png(r.frame),frame:P.bytes64(r.frame),sha256:await P.sha256(r.frame),red_pixels:r.red_pixels};}
    function image(encoded){return new Promise((resolve,reject)=>{if(typeof encoded!=="string"||encoded.length>2666668)throw Error("图片过大（限 2MB）");const im=new Image();im.onload=()=>{if(im.naturalWidth*im.naturalHeight>12000000)reject(Error("图片超过 1200 万像素"));else resolve(im);};im.onerror=()=>reject(Error("图片无法解码，请使用 PNG、JPEG、WebP 或 BMP"));im.src="data:image/png;base64,"+encoded;});}
    async function render(spec,percent=null){
        if(!spec||typeof spec!=="object")throw Error("模板必须是对象");const c=canvas(),ctx=c.getContext("2d");ctx.fillStyle="white";ctx.fillRect(0,0,250,122);
        if(spec.kind==="image"){
            if(spec.native_frame){const frame=P.decode64(spec.native_frame);if(frame.length!==8000)throw Error("原生图片须为 8000 字节");return {frame:P.bytes64(frame),png:png(frame),sha256:await P.sha256(frame),red_pixels:frame.subarray(4000).reduce((n,b)=>n+b.toString(2).replaceAll("0","").length,0)};}
            const im=await image(spec.image),crop=spec.crop||{mode:"stretch",rotation:0,zoom:1,x:0,y:0},rotation=crop.rotation??0,zoom=crop.zoom??1,x=crop.x??0,y=crop.y??0;
            if(!["cover","contain","stretch"].includes(crop.mode)||![0,90,180,270].includes(rotation)||![zoom,x,y].every(Number.isFinite)||zoom<1||zoom>4||Math.abs(x)>1||Math.abs(y)>1)throw Error("裁切参数不合法");
            const rotated=canvas(rotation%180?im.height:im.width,rotation%180?im.width:im.height),rc=rotated.getContext("2d");rc.translate(rotated.width/2,rotated.height/2);rc.rotate(rotation*Math.PI/180);rc.drawImage(im,-im.width/2,-im.height/2);
            if(crop.mode==="stretch")ctx.drawImage(rotated,0,0,250,122);else{const scale=(crop.mode==="cover"?Math.max:Math.min)(250/rotated.width,122/rotated.height)*zoom,w=rotated.width*scale,h=rotated.height*scale;ctx.drawImage(rotated,(250-w)/2+x*Math.max(0,(w-250)/2),(122-h)/2+y*Math.max(0,(h-122)/2),w,h);}
            return result(c);
        }
        const now=new Date(),date=[now.getFullYear(),String(now.getMonth()+1).padStart(2,"0"),String(now.getDate()).padStart(2,"0")].join("-"),time=[now.getHours(),now.getMinutes()].map(n=>String(n).padStart(2,"0")).join(":"),fields={"{date}":date,"{time}":time,"{weekday}":new Intl.DateTimeFormat(ELinkI18n.language,{weekday:"long"}).format(now)};
        const value=key=>Object.entries(fields).reduce((s,[a,b])=>s.replaceAll(a,b),String(spec[key]??"")),red=spec.red===false?"black":"#be0000",kind=spec.kind||"notice";
        if(kind==="reminder"){
            await reminderPage(ctx,spec,percent);
        }else if(kind==="reminder_list"){
            await reminderList(ctx,spec.items,percent,spec.date);
        }else if(kind==="notice"&&spec.large_red){
            const lines=P.reminderLines(spec.title,spec.body);await statusIcon(ctx,percent);
            await paint(ctx,ui("任务提醒"),8,7,18,"black",12,168,30);
            for(let i=0;i<lines.length;i++){
                const m=await mask(lines[i],32),x=Math.floor((250-m.width)/2),y=lines.length===1?57:40+i*38;
                if(m.width>234)throw Error("大红字超出屏幕宽度");ctx.fillStyle="#be0000";
                for(let yy=0;yy<32;yy++)for(let xx=0;xx<m.width;xx++)if(m.bits[yy*m.width+xx])ctx.fillRect(x+xx,y+yy,1,1);
            }
        }else if(kind==="notice"){
            await paint(ctx,value("title")||ui("电子标签"),8,7,24,red,18,168,34);await statusIcon(ctx,percent);ctx.fillStyle="black";ctx.fillRect(8,35,234,1);
            const lines=(value("body")||ui("欢迎使用")).split(/\r?\n/).slice(0,2);for(let i=0;i<lines.length;i++)await paint(ctx,lines[i],8,45+i*26,lines.length>1?24:32,"black",18);await paint(ctx,value("footer"),8,104,18,"black",26);
        }else if(kind==="meeting"){
            await paint(ctx,value("title")||ui("会议室"),6,3,16,"black",18);ctx.fillStyle=spec.occupied?red:"black";ctx.fillRect(6,29,239,38);await paint(ctx,spec.occupied?ui("使用中"):ui("可使用"),14,33,24,"white");await paint(ctx,value("body").split(/\r?\n/)[0],6,69,16,"black",26);await paint(ctx,value("footer"),6,104,16,"black",26);
        }else if(kind==="calendar"){
            await paint(ctx,value("title")||ui("今日安排"),6,1,24,red,18);const lines=value("body").split(/\r?\n/).slice(0,3);for(let i=0;i<lines.length;i++)await paint(ctx,lines[i],6,29+i*22,18,"black",22);await paint(ctx,value("footer"),6,105,16,"black",26);
        }else if(kind==="clock"){
            const text=value("body");if(!/^\d{1,2}:\d{2}$/.test(text)||+text.split(":")[0]>23||+text.split(":")[1]>59)throw Error("时钟时间须为 HH:MM");await paint(ctx,value("title")||ui("日期"),6,0,17,"black",28);await paint(ctx,text,8,19,64,"black",5);await paint(ctx,value("footer"),6,99,16,"black",30);
        }else throw Error("未知模板类型");return result(c);
    }
    function reminderSpec(title,body,due,o){
        const date=new Date(due*1000);
        if(o.led_minutes===undefined)return {kind:"notice",large_red:!!o.large_red,title,body:body||title,footer:date.toLocaleString(ELinkI18n.language),red:true};
        return {kind:"reminder",title,body,date:new Date((due+o.utc_offset)*1000).toISOString().slice(0,10),repeat_mask:o.repeat_mask};
    }
    async function reminderTitle(title){
        const bits=new Uint8Array(504),lines=await wrapReminder(title,12,168);
        if(lines.length>2)lines[1]=await ellipsizeReminder(lines[1],12,168);
        for(const [index,line] of lines.slice(0,2).entries()){
            const m=await mask(line,12);
            for(let y=0;y<12;y++)for(let x=0;x<m.width;x++)if(m.bits[y*m.width+x])
                bits[(index*12+y)*21+(x>>3)]|=128>>(x&7);
        }
        return bits;
    }
    // ERM2. A single UTF-16 string holds both views. Each unique character uses
    // one 8x16 or 16x16 font cell, independent of font scale and repetition.
    async function textReminder(title,body,due,options,preview=false) {
        const o=P.options(options), modern=o.led_minutes!==undefined;
        title=String(title).trim();
        body=String(body||"").trim();
        const value=(!modern&&o.large_red?body||title:[title,body===title?"":body].filter(Boolean).join("\n"));
        if(!title)throw Error(ui("请输入提醒内容"));
        const cellWidth=c=>c.charCodeAt(0)<128?8:16;
        const measure=line=>Array.from(line).reduce((n,c)=>n+cellWidth(c),0);
        async function wrap(text,scale,width,max) {
            const lines=await wrapReminder(text,16,width,async ch=>({width:cellWidth(ch)*scale}));
            if(max&&lines.length>max){
                lines.length=max;
                let last=lines[max-1].trimEnd();
                while(measure(last+"…")*scale>width)last=last.slice(0,-1);
                lines[max-1]=last+"…";
            }
            return lines;
        }
        const summary=await wrap(title,1,168,2);
        let lines,scale=4;
        for(;scale>=1;scale--){
            lines=await wrap(value,scale,234,scale===1?4:0);
            if(lines.length*(16*scale+5)-5<=86)break;
        }
        const h=new Uint8Array(36),style=modern?0:o.large_red?1:2;
        h.set([169,o.repeat_mask,o.check_minutes,o.duration_minutes]);
        P.view(h).setInt32(4,o.utc_offset,true);
        h[8]=modern?192+o.led_minutes:o.led_blink?165:192;
        h[9]=scale;h[11]=style;
        const y0=28+Math.floor((94-lines.length*(16*scale+5)+5)/2);
        let text="";
        function span(i,line,x,y){
            let offset=text.indexOf(line);
            if(offset<0){offset=text.length;text+=line;}
            h.set([offset,line.length,x,y],12+4*i);
        }
        lines.forEach((line,i)=>span(i+2,line,lines.length>2?8:Math.floor((250-measure(line)*scale)/2),y0+i*(16*scale+5)));
        summary.forEach((line,i)=>span(i,line,8,0));
        if(text.length>255||/[\u0000-\u001f\ud800-\udfff]/.test(text))throw Error(ui("提醒包含无法显示的字符"));
        h[10]=text.length;
        const data=Array.from(h),font=new Map();
        function word(k){data.push(k&255,k>>8);}
        for(const ch of text)word(ch.charCodeAt(0));
        for(const ch of new Set(text)){
            const c=await panelCell(ch,16),w=cellWidth(ch);
            word(ch.charCodeAt(0));
            const bits=new Uint8Array(2*w);
            for(let y=0;y<16;y++)for(let x=0;x<w;x++){
                const px=x-Math.floor((w-c.width)/2);
                if(px>=0&&px<c.width&&c.bits[y*c.width+px])bits[(y*w+x)>>3]|=128>>(x&7);
            }
            font.set(ch,bits);data.push(...bits);
        }
        if(data.length>3960)throw Error(ui("文字超出屏幕，请精简正文"));
        const record=new Uint8Array(data);
        if(!preview)return {text_record:P.bytes64(record),sha256:await P.sha256(record)};
        const c=canvas(),ctx=c.getContext("2d");
        ctx.fillStyle="white";ctx.fillRect(0,0,250,122);
        if(modern){ctx.fillStyle="#be0000";ctx.fillRect(0,28,250,94);}
        await reminderHeader(ctx,null,new Date((due+o.utc_offset)*1000).toISOString().slice(0,10),false,false);
        ctx.fillStyle=modern?"white":style===1?"#be0000":"black";
        for(let i=20;i<36;i+=4){
            let x=h[i+2];
            for(const ch of text.slice(h[i],h[i]+h[i+1])){
                const w=cellWidth(ch),bits=font.get(ch);
                for(let k=0;k<w*16;k++)if(bits[k>>3]&(128>>(k&7)))
                    ctx.fillRect(x+(k%w)*scale,h[i+3]+Math.floor(k/w)*scale,scale,scale);
                x+=w*scale;
            }
        }
        return {...await result(c),record_bytes:record.length+20};
    }

    async function reminderPackage(title,body,due,o){
        const rendered=await render(reminderSpec(title,body,due,o));
        if(o.led_minutes===undefined)return rendered;
        const frame=P.decode64(rendered.frame),bits=await reminderTitle(title);
        // The 250×122 panel uses 122 of each gate's 128 RAM bits.
        for(let i=144,group=0;i<bits.length;i+=3){
            const value=(bits[i]<<16)|(bits[i+1]<<8)|bits[i+2];
            for(let shift=18;shift>=0;shift-=6,group++){
                const pos=group<248?15+group*16:4015+(group-248)*16;
                frame[pos]=(frame[pos]&192)|((value>>shift)&63);
            }
        }
        return {...rendered,frame:P.bytes64(frame),sha256:await P.sha256(frame)};
    }
    async function metadata(title,options,large=false){
        const o=P.options(options),modern=o.led_minutes!==undefined;
        const b=new Uint8Array(modern||o.led_blink?157:156);
        b.set([large?166:165,o.repeat_mask,o.check_minutes,o.duration_minutes]);
        if(modern)b[156]=192+o.led_minutes;else if(o.led_blink)b[156]=165;
        P.view(b).setInt32(4,o.utc_offset,true);
        if(modern)b.set((await reminderTitle(title)).subarray(0,144),8);
        else{
            const height=large?16:12,width=large?72:96,stride=large?9:12;let m=await mask(title,height);
            if(large&&m.width>width){while(title&&(await mask(title+"…",height)).width>width)title=Array.from(title).slice(0,-1).join("");m=await mask(title+"…",height);}
            for(let y=0;y<height;y++)for(let x=0;x<Math.min(width,m.width);x++)if(m.bits[y*m.width+x])b[8+y*stride+(x>>3)]|=128>>(x&7);
        }
        P.view(b).setUint32(152,P.crc32(b.subarray(0,152)),true);return b;
    }
    async function noticeBattery(encoded,percent){const c=canvas(),ctx=c.getContext("2d");ctx.drawImage(await image(encoded),0,0);ctx.fillStyle="white";ctx.fillRect(statusLeft,8,250-statusLeft,15);await statusIcon(ctx,percent);return result(c);}
    let calendarGlyphs, photoDays, englishCalendar;
    function englishLabel(ctx,art,center,y,text,scale=1,color="black"){
        const width=Array.from(text,ch=>ch===" "?3:6).reduce((a,b)=>a+b,0);
        const tight=scale===2&&width===42?1:0;
        let x=center-Math.floor(((width-1)*scale-6*tight)/2);
        ctx.fillStyle=color;
        for(const ch of text){
            if(ch===" "){x+=3*scale;continue;}
            const columns=art.columns[art.alphabet.indexOf(ch)].match(/../g);
            for(const column of columns){
                const bits=parseInt(column,16);
                for(let row=0;row<7;row++)if(bits&(1<<row))ctx.fillRect(x,y+row*scale,scale,scale);
                x+=scale;
            }
            x+=scale-tight;
        }
    }
    async function dateColumn(zone="local",now=new Date(),language="zh-CN",classic=false,native=false){
        calendarGlyphs??=fetch("fonts/calendar-glyphs.json?v=wqy-1.5.33").then(r=>{if(!r.ok)throw Error("日历字体加载失败");return r.json();}).catch(e=>{calendarGlyphs=null;throw e;});
        photoDays??=fetch("fonts/simhei-photo-days.json?v=1.5.35").then(r=>{if(!r.ok)throw Error("图片日历日期加载失败");return r.json();}).catch(e=>{photoDays=null;throw e;});
        if(language==="en")englishCalendar??=fetch("fonts/calendar-en.json?v=1.5.36").then(r=>{if(!r.ok)throw Error("Calendar labels could not be loaded");return r.json();}).catch(e=>{englishCalendar=null;throw e;});
        const [glyphs,art,en]=await Promise.all([calendarGlyphs,photoDays,language==="en"?englishCalendar:null]);
        const t=P.wall(zone,now),c=canvas(),ctx=c.getContext("2d");ctx.fillStyle="white";ctx.fillRect(0,0,250,122);
        const panel=native?await panelSource("latin"):null;
        function stamp(g,x,y,height){
            for(let yy=0;yy<height;yy++)for(let xx=0;xx<g.width;xx++)
                if(Number(g.bits[yy*g.width+xx]))ctx.fillRect(x+xx,y+yy,1,1);
        }
        async function draw(text,size,y,x,color="black"){
            const cells=await Promise.all(Array.from(text,ch=>panel?alertCell(ch,size):glyphs[size][ch]));
            const width=cells.reduce((n,g)=>n+g.width,0);
            x??=212-Math.floor(width/2);ctx.fillStyle=color;
            for(const g of cells){stamp(g,x,y,size);x+=g.width;}
            return width;
        }
        async function englishCaption(y,text,color="black"){
            if(!panel){englishLabel(ctx,en,212,y,text,2,color);return;}
            await draw(text,20,y+13-panel[20].ascent,undefined,color);
        }
        if(en&&!classic)await englishCaption(1,en.months[t.month-1]);
        else if(en)englishLabel(ctx,en,212,5,en.months[t.month-1]+" "+t.year);
        else await draw(t.year+"/"+String(t.month).padStart(2,"0"),largeText&&panel?16:12,2);ctx.fillStyle="#be0000";
        for(const [index,x,y] of art.days[t.day-1]){
            const {w,h,bits}=art.sprites[index],stride=Math.ceil(w/8);
            const bytes=Uint8Array.from(bits.match(/../g),pair=>parseInt(pair,16));
            for(let row=0;row<h;row++)for(let col=0;col<w;col++)
                if(bytes[row*stride+(col>>3)]&(128>>(col%8)))ctx.fillRect(x+col,y+row,1,1);
        }
        ctx.fillStyle="black";ctx.fillRect(174,58,76,20);
        if(en)await englishCaption(61,en.weekdays[t.weekday],"white");
        else await draw("星期"+"日一二三四五六"[t.weekday],panel?16:18,60,panel?187:185,"white");
        if(en&&!classic){
            const [animalYear]=P.lunar(t.year,t.month,t.day);
            await englishCaption(84,String(t.year));
            await englishCaption(104,en.zodiac[animalYear%12],"#be0000");
            return P.quantize(ctx.getImageData(0,0,250,122).data).frame;
        }
        const [,m,n]=P.lunar(t.year,t.month,t.day),label=({10:"初十",20:"二十",30:"三十"})[n]||((n<10?"初":n<20?"十":"廿")+"一二三四五六七八九"[n%10-1]);
        if(en)englishLabel(ctx,en,212,82,(m&128?"LEAP ":"LUNAR ")+String((m&127)+1).padStart(2,"0")+"/"+String(n).padStart(2,"0"));
        else await draw((m&128?"闰":"")+"正二三四五六七八九十冬腊"[m&127]+(largeText&&panel&&(m&128)?"":"月")+label,largeText&&panel?16:m&128?12:panel?16:18,81);
        const terms="小寒 大寒 立春 雨水 惊蛰 春分 清明 谷雨 立夏 小满 芒种 夏至 小暑 大暑 立秋 处暑 白露 秋分 寒露 霜降 立冬 小雪 大雪 冬至".split(" "),seconds=[0,1272283,2547462,3828568,5117483,6416376,7726093,9047327,10379235,11721860,13072410,14428379,15787551,17145937,18501082,19850188,21190911,22520708,23839844,25146961,26443845,27730671,29010666,30284551];
        const today=Date.UTC(t.year,t.month-1,t.day);let found;
        for(const year of [t.year,t.year+1]){const yy=year-2020,leap=yy?Math.floor((yy-1)/4)+1:0;for(let i=0;i<24;i++){const day=Math.floor((451804+20950*yy-leap*86400+seconds[i])/86400),days=Math.round((Date.UTC(year,0,1)+day*86400000-today)/86400000);if(days>=0){found=[i,days];break;}}if(found)break;}
        const [index,days]=found;
        if(en){
            englishLabel(ctx,en,212,96,en.terms[index],1,"#be0000");
            englishLabel(ctx,en,212,109,days?"IN "+days+(days===1?" DAY":" DAYS"):"TODAY");
            return P.quantize(ctx.getImageData(0,0,250,122).data).frame;
        }
        const name=terms[index],countdown=days?days+(largeText&&panel?"天":"天后"):"今日";
        if(largeText&&panel){
            const width=(await mask(countdown,16,alertCell)).width,x=212-Math.floor((36+width)/2);
            await draw(name,16,102,x,"#be0000");await draw(countdown,16,102,x+36);
            return P.quantize(ctx.getImageData(0,0,250,122).data).frame;
        }
        const width=panel?(await mask(countdown,12)).width:Array.from(countdown,ch=>glyphs[12][ch].width).reduce((a,b)=>a+b,0);
        const x=212-Math.floor((36+width)/2);
        await draw(name,panel?16:18,panel?102:101,x,"#be0000");await draw(countdown,12,106,x+36);
        return P.quantize(ctx.getImageData(0,0,250,122).data).frame;
    }
    async function nativeListRecord(title,frame,metadata){
        // The alert card is black/white above y=28 and red/white below.
        // Its black plane fully determines these visible red-plane pixels.
        const wire=frame.slice(),red=wire.subarray(4000);
        for(let i=0;i<1008;i++){
            const row=i%16,mask=row<3?0:row===3?15:row===15?192:255;
            if((red[i]&(row===15?192:255))!==((~wire[i])&mask))
                throw Error("提醒版式与屏幕像素格式不匹配");
        }
        red.fill(0,0,1008);
        const compact=await listLines(title,1),expanded=await listLines(title,2);
        for(const [row,line] of [compact[0],...expanded].entries()){
            const m=await mask(line||"",16,largeText?alertCell:panelCell);
            for(let y=0;y<16;y++)for(let x=0;x<m.width;x++)if(m.bits[y*m.width+x])
                red[row*336+y*21+(x>>3)]|=128>>(x&7);
        }
        const meta=metadata.slice();
        meta[0]=expanded.length>1?168:167;
        P.view(meta).setUint32(152,P.crc32(meta.subarray(0,152)),true);
        return {frame:wire,metadata:meta};
    }
    return {render,png,textReminder,metadata,reminderSpec,reminderPackage,nativeListRecord,noticeBattery,font,dateColumn};
}

const ELinkFontRenderer=createPanelRenderer();
const ELinkLargeTextRenderer=createPanelRenderer(true);
const ELinkInsetStatusRenderer=createPanelRenderer(true,true);

function usesNewPanelFonts(state){
    return usesLargePanelText(state) || state.firmware_id==="8e31d783";
}
function usesLargePanelText(state){
    return usesInsetStatus(state) || ["1c2d59fe","4e0b27e3"].includes(state.firmware_id);
}
function usesInsetStatus(state){
    return !state?.firmware_id || [1,3,5].includes(state.hardware_code) || ["c6d8ed1d","7a6b3438"].includes(state.firmware_id);
}
function rendererForFirmware(state){
    if(!usesNewPanelFonts(state))return ELinkRenderer;
    if(usesInsetStatus(state))return ELinkInsetStatusRenderer;
    return usesLargePanelText(state)?ELinkLargeTextRenderer:ELinkFontRenderer;
}
