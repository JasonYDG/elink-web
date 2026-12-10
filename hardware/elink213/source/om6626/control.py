"""Serve the ELINK213 console using the connected panel's refresh capabilities."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import io
import os
from pathlib import Path
from urllib.parse import urlsplit
import webbrowser


def replace_exact(text, before, after):
    if text.count(before) != 1:
        raise ValueError(f"Console version does not have the expected entry point: {before[:100]}")
    return text.replace(before, after)


def load_overrides(web):
    if (web / "firmware/elink213-1.5.48-dual.elink-update.json").is_file():
        read = lambda file: (web / file).read_text(encoding="utf-8")
        index = read("index.html")
        if (web / "panel-preview.js").is_file() and 'src="panel-preview.js?' in index:
            return {}
        for script in ("protocol.js", "browser-ble.js", "app.js"):
            index = replace_exact(index, script+"?v=1.1.58", script+"?v=partial-t1")
        protocol = replace_exact(read("protocol.js"), "if(c.mode===0)c.mode=2;return c;", "return c;")
        browser = replace_exact(read("browser-ble.js"),
            'if(s.zkc21v)c={...c,mode:0,refresh_minutes:s.firmware_id==="7a6b3231"?Math.max(5,c.refresh_minutes):c.refresh_minutes};',
            'if(s.zkc21v)c={...c,mode:s.minute_region_refresh&&c.mode!==0?2:0,refresh_minutes:s.firmware_id==="7a6b3231"?Math.max(5,c.refresh_minutes):c.refresh_minutes};'
            'else if(c.mode===0)c={...c,mode:2};')
        app = replace_exact(read("app.js"), "const mode=s.zkc21v?0:(c.mode??s.mode)===1?1:2;",
            "const mode=s.zkc21v?(s.minute_region_refresh&&(c.mode??s.mode??2)!==0?2:0):(c.mode??s.mode)===1?1:2;")
        return {"/index.html":index, "/protocol.js":protocol, "/browser-ble.js":browser, "/app.js":app}
    protocol = (web / "protocol.js").read_text(encoding="utf-8") + """
{
    const decode = ELinkProtocol.status;
    ELinkProtocol.status = bytes => {
        const status = decode(bytes);
        if (status.firmware_id === "7a6b3231") {
            status.photo_calendar = status.photo_calendar_wide = status.photo_calendar_commit = true;
        }
        return status;
    };
}
"""
    browser = (web / "browser-ble.js").read_text(encoding="utf-8")
    # GCC14's optional album probe can leave S[9] at 6 even when the
    # independent reminder service is usable. Consume only that probe error.
    browser = replace_exact(browser,
        'if(s.error!==6)throw e;caps.offline_album=false;return null;',
        '''if(s.error!==6)throw e;
            if(s.firmware_id==="7a6b3438"){
                if(s.busy)throw e;
                await write(Uint8Array.of(0x99,s.clock_refresh_minutes,
                    s.advertise_every_minutes,s.advertise_window_seconds));
                const checked=await status();
                if(checked.error||checked.busy)throw Error("图库探测后状态未恢复，设备错误码 "+checked.error);
                const key=cacheKey(s);
                if(capCache.has(key))capCache.set(key,{...capCache.get(key),offline_album:false});
            }
            caps.offline_album=false;return null;''')
    # A fresh device read after reconnect must be able to discover a restored album.
    browser = replace_exact(browser,
        'if(capCache.has(key))caps={...capCache.get(key)};',
        '''if(freshBattery&&s.firmware_id==="7a6b3438"&&capCache.get(key)?.offline_album===false)
                capCache.delete(key);
            if(capCache.has(key))caps={...capCache.get(key)};''')
    browser = replace_exact(browser,
        'async function overview(j,s){',
        '''async function overview(j,s){
        if(s.firmware_id==="7a6b3438"&&!s.busy&&s.error===6){
            const album=await albumState();
            if(!album)s={...s,...await status(),offline_album:false};
        }''')
    browser = replace_exact(browser,
        'c=P.settings({...c,advertise_minutes:1,window_seconds:0});',
        'c=P.settings({...c,advertise_minutes:1,window_seconds:0});'
        'if(s.firmware_id==="7a6b3231")c={...c,mode:0,refresh_minutes:Math.max(5,c.refresh_minutes)};'
        'if(s.firmware_id==="7a6b3438")c={...c,mode:0};')
    browser = replace_exact(browser, 'if(j.action==="ota")return await upgrade(j,s);',
        'if(j.action==="ota"){if(["7a6b3231","7a6b3438"].includes(s.firmware_id))'
        'throw Error("ZKC21V 测试版通过 J-Flash 升级");return await upgrade(j,s);}')
    index = (web / "index.html").read_text(encoding="utf-8")
    index = replace_exact(index, 'protocol.js?v=1.1.56', 'protocol.js?v=zkc21v-48')
    index = replace_exact(index, 'browser-ble.js?v=1.1.56', 'browser-ble.js?v=zkc21v-48-summary')
    return {"/index.html": index, "/protocol.js": protocol, "/browser-ble.js": browser}


class ConsoleHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, directory, overrides, **kwargs):
        self.overrides = overrides
        super().__init__(*args, directory=directory, **kwargs)

    def send_head(self):
        path = urlsplit(self.path).path
        if path == "/":
            path = "/index.html"
            self.path = path
        if path in self.overrides:
            content = self.overrides[path].encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8" if path.endswith(".html")
                             else "text/javascript; charset=utf-8")
            self.send_header("Content-Length", str(len(content)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return io.BytesIO(content)
        local = Path(self.translate_path(self.path))
        root = Path(self.directory).resolve()
        if not local.resolve().is_relative_to(root) or local.is_dir():
            self.send_error(404)
            return None
        return super().send_head()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    shared_web = Path(__file__).resolve().parents[2] / "build/pages-zkc21v-compat"
    parser.add_argument("--web", type=Path, default=shared_web if shared_web.is_dir()
                        else Path("F:/AI/2.13-Elink/source/web"))
    parser.add_argument("--port", type=int, default=18766)
    parser.add_argument("--no-open", action="store_true")
    opts = parser.parse_args()
    web = opts.web.resolve()
    handler = partial(ConsoleHandler, directory=os.fspath(web), overrides=load_overrides(web))
    with ThreadingHTTPServer(("127.0.0.1", opts.port), handler) as server:
        url = f"http://127.0.0.1:{opts.port}/"
        print(url, flush=True)
        if not opts.no_open:
            webbrowser.open(url)
        server.serve_forever()
