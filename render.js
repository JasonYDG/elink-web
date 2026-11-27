"use strict";
const ELinkRenderer = (() => {
    const P=ELinkProtocol;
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
            const data=new Uint8Array(await new Response(stream).arrayBuffer()),stride=Math.ceil(key/8)*key+2;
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
            const strike=size===12?14:[32,28,24,22,20,18,16,14,12].find(n=>n<=size);
            const face=(await panelSource("latin"))[strike],len=Math.ceil(face.width/8)*strike*2;
            const hex=face.bits.slice((cp-32)*len,(cp-31)*len);
            return unpackCell(Uint8Array.from(hex.match(/../g),v=>parseInt(v,16)),face.width,strike,size,size===12?11-face.ascent:Math.floor((size-strike)/2));
        }
        if(cp>=0x3400&&cp<=0x9fff||cp>=0xf900&&cp<=0xfaff){
            const strike=size<16?12:16,raw=(await panelSource(strike)).get(cp);
            if(raw)return unpackCell(raw,strike,strike,size,Math.floor((size-strike)/2));
        }
        const {bytes,glyphs}=await font(size),g=glyphs.get(cp);
        if(!g)throw Error("点阵字库缺字："+ch);
        return unpackCell(bytes.subarray(g.offset),g.width,size,size,0);
    }
    async function mask(text,size){
        const cells=await Promise.all(Array.from(String(text),ch=>panelCell(ch,size)));
        const width=cells.reduce((n,c)=>n+c.width,0),bits=new Uint8Array(width*size);let off=0;
        for(const c of cells){for(let y=0;y<size;y++)bits.set(c.bits.subarray(y*c.width,(y+1)*c.width),y*width+off);off+=c.width;}
        return {width,height:size,bits};
    }
    async function paint(ctx,text,x,y,size,color="black",limit=24,right=244,bottom=122){
        let s=Array.from(String(text)).slice(0,limit).join("");if(!s)return;let m=await mask(s,size);
        for(const next of [32,28,24,20,18,16,14,12])if(next<size&&(m.width>right-x||y+m.height>bottom)){size=next;m=await mask(s,size);}
        while(s&&m.width>right-x){s=Array.from(s).slice(0,-1).join("");m=await mask(s+"…",size);}if(!s)return;
        let left=m.width,top=m.height;for(let yy=0;yy<m.height;yy++)for(let xx=0;xx<m.width;xx++)if(m.bits[yy*m.width+xx]){left=Math.min(left,xx);top=Math.min(top,yy);}
        ctx.fillStyle=color==="#be0000"&&size<18?"black":color;
        for(let yy=top;yy<m.height;yy++)for(let xx=left;xx<m.width;xx++)if(m.bits[yy*m.width+xx])ctx.fillRect(x+xx-left,y+yy-top,1,1);
    }
    async function statusIcon(ctx,percent){
        ctx.fillStyle="black";const rows=[48,56,60,567,1843,1023,252,120,252,1023,1843,567,60,56,48];
        rows.forEach((row,y)=>{for(let x=0;x<11;x++)if(row&(1<<(10-x)))ctx.fillRect(176+x,8+y,1,1);});
        ctx.fillRect(194,10,17,11);ctx.fillStyle="white";ctx.fillRect(196,12,13,7);ctx.fillStyle="black";ctx.fillRect(211,13,2,5);
        if(Number.isFinite(percent))ctx.fillRect(197,13,Math.round(percent*11/100),5);
        // The 11px label cap aligns with the battery body's top and bottom edges.
        const m=await mask(Number.isFinite(percent)?percent+"%":"--%",12);
        for(let y=0;y<m.height;y++)for(let x=0;x<m.width;x++)if(m.bits[y*m.width+x])ctx.fillRect(218+x,10+y,1,1);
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
        if(kind==="notice"&&spec.large_red){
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
    async function metadata(title,options,large=false){
        const o=P.options(options),height=large?16:12,width=large?72:96,stride=large?9:12;let m=await mask(title,height);
        if(large&&m.width>width){while(title&&(await mask(title+"…",height)).width>width)title=Array.from(title).slice(0,-1).join("");m=await mask(title+"…",height);}
        const b=new Uint8Array(o.led_blink?157:156);b.set([large?166:165,o.repeat_mask,o.check_minutes,o.duration_minutes]);if(o.led_blink)b[156]=165;P.view(b).setInt32(4,o.utc_offset,true);
        for(let y=0;y<height;y++)for(let x=0;x<Math.min(width,m.width);x++)if(m.bits[y*m.width+x])b[8+y*stride+(x>>3)]|=128>>(x&7);P.view(b).setUint32(152,P.crc32(b.subarray(0,152)),true);return b;
    }
    async function noticeBattery(encoded,percent){const c=canvas(),ctx=c.getContext("2d");ctx.drawImage(await image(encoded),0,0);ctx.fillStyle="white";ctx.fillRect(176,8,74,15);await statusIcon(ctx,percent);return result(c);}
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
            const cells=await Promise.all(Array.from(text,ch=>panel?panelCell(ch,size):glyphs[size][ch]));
            const width=cells.reduce((n,g)=>n+g.width,0);
            x??=212-Math.floor(width/2);ctx.fillStyle=color;
            for(const g of cells){stamp(g,x,y,size);x+=g.width;}
            return width;
        }
        async function englishCaption(y,text,color="black"){
            if(!panel){englishLabel(ctx,en,212,y,text,2,color);return;}
            await draw(text,22,y+14-panel[22].ascent,undefined,color);
        }
        if(en&&!classic)await englishCaption(1,en.months[t.month-1]);
        else if(en)englishLabel(ctx,en,212,5,en.months[t.month-1]+" "+t.year);
        else await draw(t.year+"/"+String(t.month).padStart(2,"0"),12,2);ctx.fillStyle="#be0000";
        for(const [index,x,y] of art.days[t.day-1]){
            const {w,h,bits}=art.sprites[index],stride=Math.ceil(w/8);
            const bytes=Uint8Array.from(bits.match(/../g),pair=>parseInt(pair,16));
            for(let row=0;row<h;row++)for(let col=0;col<w;col++)
                if(bytes[row*stride+(col>>3)]&(128>>(col%8)))ctx.fillRect(x+col,y+row,1,1);
        }
        ctx.fillStyle="black";ctx.fillRect(174,58,76,20);
        if(en)await englishCaption(61,en.weekdays[t.weekday],"white");
        else await draw("星期"+"日一二三四五六"[t.weekday],18,60,panel?188:185,"white");
        if(en&&!classic){
            const [animalYear]=P.lunar(t.year,t.month,t.day);
            await englishCaption(84,String(t.year));
            await englishCaption(104,en.zodiac[animalYear%12],"#be0000");
            return P.quantize(ctx.getImageData(0,0,250,122).data).frame;
        }
        const [,m,n]=P.lunar(t.year,t.month,t.day),label=({10:"初十",20:"二十",30:"三十"})[n]||((n<10?"初":n<20?"十":"廿")+"一二三四五六七八九"[n%10-1]);
        if(en)englishLabel(ctx,en,212,82,(m&128?"LEAP ":"LUNAR ")+String((m&127)+1).padStart(2,"0")+"/"+String(n).padStart(2,"0"));
        else await draw((m&128?"闰":"")+"正二三四五六七八九十冬腊"[m&127]+"月"+label,m&128?12:18,81);
        const terms="小寒 大寒 立春 雨水 惊蛰 春分 清明 谷雨 立夏 小满 芒种 夏至 小暑 大暑 立秋 处暑 白露 秋分 寒露 霜降 立冬 小雪 大雪 冬至".split(" "),seconds=[0,1272283,2547462,3828568,5117483,6416376,7726093,9047327,10379235,11721860,13072410,14428379,15787551,17145937,18501082,19850188,21190911,22520708,23839844,25146961,26443845,27730671,29010666,30284551];
        const today=Date.UTC(t.year,t.month-1,t.day);let found;
        for(const year of [t.year,t.year+1]){const yy=year-2020,leap=yy?Math.floor((yy-1)/4)+1:0;for(let i=0;i<24;i++){const day=Math.floor((451804+20950*yy-leap*86400+seconds[i])/86400),days=Math.round((Date.UTC(year,0,1)+day*86400000-today)/86400000);if(days>=0){found=[i,days];break;}}if(found)break;}
        const [index,days]=found;
        if(en){
            englishLabel(ctx,en,212,96,en.terms[index],1,"#be0000");
            englishLabel(ctx,en,212,109,days?"IN "+days+(days===1?" DAY":" DAYS"):"TODAY");
            return P.quantize(ctx.getImageData(0,0,250,122).data).frame;
        }
        const name=terms[index],countdown=days?days+"天后":"今日",width=Array.from(countdown,ch=>glyphs[12][ch].width).reduce((a,b)=>a+b,0),termWidth=panel?32:36,x=212-Math.floor((termWidth+width)/2);await draw(name,18,101,x,"#be0000");await draw(countdown,12,106,x+termWidth);
        return P.quantize(ctx.getImageData(0,0,250,122).data).frame;
    }
    return {render,png,metadata,noticeBattery,font,dateColumn};
})();
