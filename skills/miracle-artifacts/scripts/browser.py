#!/usr/bin/env python3
"""Open a bundled page the way the hub serves it and report what a person would run into.

Drives any Chromium-family browser over the DevTools protocol with the standard library alone. The page is
served from 127.0.0.1 under the hub's own content policy, with a stand-in for window.hub that answers from the
working folder's data/, so what breaks in the hub breaks here first.
"""
from __future__ import annotations

import base64
import json
import os
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, build_opener

NAMES = ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "chrome", "msedge", "microsoft-edge", "brave-browser"]
PLACES = [r"C:\Program Files\Google\Chrome\Application\chrome.exe", r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
          r"C:\Program Files\Microsoft\Edge\Application\msedge.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/snap/bin/chromium", "/opt/pw-browsers/chromium"]
CSP = ("default-src 'self' 'unsafe-inline' data: blob:; connect-src 'self'; "
       "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals")
VIEWS = {"phone": (390, 844, 2, True), "tablet": (820, 1180, 1, True), "desk": (1280, 800, 1, False)}


class BrowserError(Exception):
    pass


def _is_snap(path: str) -> bool:
    """A snap, or Ubuntu's script that hands over to one. A snap cannot start inside an errand's sandbox."""
    real = os.path.realpath(path)
    if path.startswith("/snap/") or real.startswith("/snap/") or os.path.basename(real) in ("snap", "snapd"):
        return True
    try:
        with open(real, "rb") as f:
            head = f.read(4096)
    except OSError:
        return False
    return head.startswith(b"#!") and b"/snap/" in head


def browsers() -> list[str]:
    """Every browser worth trying, best first."""
    named = os.environ.get("MIRACLE_BROWSER")
    if named:
        found = shutil.which(named) or (named if Path(named).is_file() else None)
        return [found] if found else []
    found = [p for p in map(shutil.which, NAMES) if p] + [p for p in PLACES if Path(p).is_file()]
    return sorted(dict.fromkeys(found), key=_is_snap)


def find_browser() -> str | None:
    return next(iter(browsers()), None)


class Socket:
    """The part of RFC 6455 a DevTools client needs: masked text out, text in."""

    def __init__(self, url: str):
        u = urlsplit(url)
        self.sock = socket.create_connection((u.hostname, u.port), timeout=30)
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((f"GET {u.path} HTTP/1.1\r\nHost: {u.hostname}:{u.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                           f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        self.buf = b""
        while b"\r\n\r\n" not in self.buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise BrowserError("the browser closed the connection")
            self.buf += chunk
        head, self.buf = self.buf.split(b"\r\n\r\n", 1)
        if b" 101 " not in head.split(b"\r\n", 1)[0]:
            raise BrowserError("the browser refused the connection")

    def _take(self, n: int) -> bytes:
        while len(self.buf) < n:
            chunk = self.sock.recv(max(65536, n - len(self.buf)))
            if not chunk:
                raise BrowserError("the browser closed the connection")
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def send(self, text: str, op: int = 1) -> None:
        data = text.encode()
        mask = os.urandom(4)
        n = len(data)
        head = bytes([0x80 | op]) + (bytes([0x80 | n]) if n < 126 else bytes([0xFE]) + struct.pack(">H", n) if n < 65536 else bytes([0xFF]) + struct.pack(">Q", n))
        whole = int.from_bytes(data, "big") ^ int.from_bytes((mask * (n // 4 + 1))[:n], "big")
        self.sock.sendall(head + mask + whole.to_bytes(n, "big"))

    def recv(self, timeout: float) -> str | None:
        """One message, or None when nothing arrived in time (only between messages, never inside one)."""
        if not self.buf:
            self.sock.settimeout(max(0.01, timeout))
            try:
                self.buf = self.sock.recv(65536)
            except (TimeoutError, socket.timeout):
                return None
            finally:
                self.sock.settimeout(30)
            if not self.buf:
                raise BrowserError("the browser closed the connection")
        out = b""
        while True:
            a, b = self._take(2)
            n = b & 0x7F
            if n == 126:
                n = struct.unpack(">H", self._take(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._take(8))[0]
            body = self._take(n)
            op = a & 0x0F
            if op == 9:
                self.send(body.decode("latin-1"), 10)
                return None
            if op == 8:
                raise BrowserError("the browser closed the connection")
            if op in (0, 1, 2):
                out += body
                if a & 0x80:
                    return out.decode("utf-8", "replace")


class Browser:
    def __init__(self) -> None:
        paths = browsers()
        if not paths:
            raise BrowserError("no Chromium-family browser found. Install chromium, or set MIRACLE_BROWSER to one")
        self.dir = tempfile.mkdtemp(prefix="miracle-look-")
        self.proc: subprocess.Popen[bytes] | None = None
        last = ""
        # A browser that cannot use its own sandbox (Ubuntu's AppArmor) is tried once more without it. It has no
        # network either way: every name but this machine's own leads nowhere.
        for path, extra in [(p, x) for p in paths for x in ([], ["--no-sandbox"])]:
            port_file = Path(self.dir) / "DevToolsActivePort"
            port_file.unlink(missing_ok=True)
            log = Path(self.dir) / "log.txt"
            with log.open("wb") as err:
                self.proc = subprocess.Popen(
                    [path, "--headless=new", "--remote-debugging-port=0", f"--user-data-dir={self.dir}", "--no-first-run",
                     "--no-default-browser-check", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-gpu", "--hide-scrollbars", "--proxy-server=direct://",
                     "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", *extra, "about:blank"],
                    stdout=subprocess.DEVNULL, stderr=err)
            end = time.time() + 15
            while time.time() < end and self.proc.poll() is None:
                if port_file.is_file() and len(port_file.read_text().splitlines()) >= 2:
                    self.port = int(port_file.read_text().splitlines()[0])
                    return
                time.sleep(0.05)
            last = log.read_text(errors="replace").strip()[-300:]
            self._stop()
        self.close()
        raise BrowserError(f"the browser did not start: {last or 'no reason given'}")

    def page(self) -> "Page":
        # Never through a proxy: this is the browser on this machine.
        raw = build_opener(ProxyHandler({})).open(f"http://127.0.0.1:{self.port}/json/list", timeout=10).read()
        target = next(t for t in json.loads(raw) if t["type"] == "page")
        return Page(Socket(target["webSocketDebuggerUrl"]))

    def _stop(self) -> None:
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(5)

    def close(self) -> None:
        self._stop()
        for _ in range(10):
            shutil.rmtree(self.dir, ignore_errors=True)
            if not Path(self.dir).exists():
                return
            time.sleep(0.1)


class Page:
    def __init__(self, ws: Socket):
        self.ws, self.n, self.events = ws, 0, []
        for domain in ("Page", "Runtime", "Log", "Network"):
            self.call(f"{domain}.enable")

    def call(self, method: str, timeout: float = 20, **params):
        self.n += 1
        me = self.n
        self.ws.send(json.dumps({"id": me, "method": method, "params": params}))
        end = time.time() + timeout
        while time.time() < end:
            raw = self.ws.recv(end - time.time())
            if raw is None:
                continue
            msg = json.loads(raw)
            if msg.get("id") == me:
                if "error" in msg:
                    raise BrowserError(f"{method}: {msg['error'].get('message')}")
                return msg.get("result", {})
            if "method" in msg:
                self.events.append(msg)
        raise BrowserError(f"{method} took longer than {timeout:.0f} s; the page may be stuck in a loop")

    def settle(self, seconds: float) -> None:
        end = time.time() + seconds
        while time.time() < end:
            raw = self.ws.recv(end - time.time())
            if raw:
                msg = json.loads(raw)
                if "method" in msg:
                    self.events.append(msg)

    def wait_load(self, timeout: float = 15) -> None:
        end = time.time() + timeout
        while time.time() < end:
            if any(e["method"] == "Page.loadEventFired" for e in self.events):
                return
            self.settle(0.05)
        raise BrowserError("the page did not finish loading")

    def eval(self, js: str):
        r = self.call("Runtime.evaluate", expression=js, returnByValue=True, awaitPromise=True)
        if "exceptionDetails" in r:
            raise BrowserError("the check itself failed: " + str(r["exceptionDetails"].get("exception", {}).get("description"))[:300])
        return r["result"].get("value")

    def problems(self) -> list[str]:
        out: list[str] = []
        for e in self.events:
            p = e["params"]
            if e["method"] == "Runtime.exceptionThrown":
                d = p["exceptionDetails"]
                text = (d.get("exception") or {}).get("description") or d.get("text", "")
                out.append(f"script error: {_short(text)}")
            elif e["method"] == "Runtime.consoleAPICalled" and (p["type"] in ("error", "assert") or str((p["args"] or [{}])[0].get("value", "")).startswith("viz: ")):
                out.append("console error: " + _short(" ".join(str(a.get("value", a.get("description", ""))) for a in p["args"])))
            elif e["method"] == "Log.entryAdded" and p["entry"]["level"] == "error":
                entry = p["entry"]
                if not entry.get("url", "").endswith("/favicon.ico"):
                    out.append("browser error: " + _short(entry["text"] + (" " + entry["url"][:120] if entry.get("url") else "")))
        return list(dict.fromkeys(out))


def _short(s: str, n: int = 260) -> str:
    s = re.sub(r"(?: at)?(?: [\w.$<>]+)? \(?http://127\.0\.0\.1:\d+/\w*:\d+:\d+\)?", "", re.sub(r"\s+", " ", str(s))).strip()
    return s if len(s) <= n else s[: n - 1] + "\u2026"


SHIM = r"""<script>(function(){
var D=__DATA__,CAPS=__CAPS__,SHARED=__SHARED__,mem={},files={};
function ok(v){return Promise.resolve(v)}
function has(c){return CAPS.indexOf(c)>=0}
function need(c,f){return function(){if(SHARED)return Promise.reject(new Error('hub.'+c+' is not available on a shared page'));if(!has(c))return Promise.reject(new Error('Artifact does not have capability "'+c+'": add it to capabilities in artifact.json'));return ok(f.apply(null,arguments))}}
function info(n){return{name:n,bytes:JSON.stringify(D[n]).length,rows:Array.isArray(D[n])?D[n].length:undefined,updatedAt:new Date().toISOString()}}
window.hub={artifact:{id:'preview',title:document.title,scope:'global',version:1,latest:1,capabilities:CAPS,readOnly:SHARED},shared:SHARED,
data:{list:function(){return ok(Object.keys(D).map(info))},get:function(n){return n in D||!Object.keys(D).length?ok(D[n]):Promise.reject(new Error('No dataset called "'+n+'"'))},
on:function(n,cb){if(typeof n==='function'){cb=n;n='*'}var live=true;setTimeout(function(){Object.keys(D).forEach(function(k){if(live&&(n==='*'||!n||n===k))cb(D[k],info(k))})},0);return function(){live=false}}},
store:{get:need('store',function(k){return mem[k]}),set:need('store',function(k,v){return mem[k]=v}),list:need('store',function(){return Object.keys(mem).map(function(k){return{key:k,value:mem[k]}})}),remove:need('store',function(k){delete mem[k]})},
files:{list:need('files',function(){return Object.keys(files)}),read:need('files',function(n){return files[n]||''}),write:need('files',function(n,v){files[n]=v;return{ok:true}}),remove:need('files',function(n){delete files[n]})},
submit:function(){return has('submit')?ok({status:SHARED?'waiting':'submitted'}):Promise.reject(new Error('Artifact does not have capability "submit"'))},
ask:need('ask',function(){return{text:'(an answer from the local model)'}}),query:need('query',function(){return{items:[]}}),
live:function(){if(!SHARED&&!has('live'))console.error('hub.live needs the capability "live" in artifact.json');return function(){}}};
})();</script>"""

PROBE = r"""(function(){
var W=document.documentElement.clientWidth,out={},de=document.documentElement;
function vis(e){var r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none'&&+s.opacity>0.05}
function name(e){var t=(e.innerText||e.textContent||e.getAttribute('aria-label')||'').replace(/\s+/g,' ').trim().slice(0,40);var c=typeof e.className==='string'?e.className:(e.className&&e.className.baseVal)||'';return e.tagName.toLowerCase()+(e.id?'#'+e.id:c?'.'+c.trim().split(/\s+/)[0]:'')+(t?' "'+t+'"':'')}
function hiddenBy(e){for(var p=e.parentElement;p&&p!==de;p=p.parentElement){var o=getComputedStyle(p).overflowX;if(o!=='visible')return p}return null}
var cv=document.createElement('canvas');cv.width=cv.height=1;var cx=cv.getContext('2d',{willReadFrequently:true});
function rgba(c){cx.clearRect(0,0,1,1);cx.fillStyle='#000';cx.fillStyle=c;cx.fillRect(0,0,1,1);var d=cx.getImageData(0,0,1,1).data;return[d[0],d[1],d[2],d[3]/255]}
function over(a,b){return[0,1,2].map(function(i){return a[i]*a[3]+b[i]*(1-a[3])}).concat(1)}
function lum(c){var v=c.slice(0,3).map(function(x){x/=255;return x<=.03928?x/12.92:Math.pow((x+.055)/1.055,2.4)});return .2126*v[0]+.7152*v[1]+.0722*v[2]}
function ratio(a,b){a=lum(a);b=lum(b);return(Math.max(a,b)+.05)/(Math.min(a,b)+.05)}
function ground(e){var stack=[];for(var p=e;p;p=p.parentElement){var s=getComputedStyle(p);if(s.backgroundImage!=='none'&&p!==document.body&&p!==de)return null;if(s.mixBlendMode!=='normal'||s.filter!=='none')return null;var c=rgba(s.backgroundColor);if(c[3]>0){stack.push(c);if(c[3]>=.999)break}}var g=[255,255,255,1];while(stack.length)g=over(stack.pop(),g);return g}
out.width=de.scrollWidth;out.window=W;out.height=de.scrollHeight;
out.wide=[];if(de.scrollWidth>W+1){[].forEach.call(document.body.querySelectorAll('*'),function(e){var r=e.getBoundingClientRect();if(r.right+scrollX>W+1&&vis(e)&&!hiddenBy(e)&&out.wide.length<5)out.wide.push(name(e)+' reaches '+Math.round(r.right)+'px')})}
var tw=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT),n,small={},faint={},body={},cut={},chars=0;
while(n=tw.nextNode()){var t=n.nodeValue.trim();if(!t)continue;var e=n.parentElement;if(!e||/^(SCRIPT|STYLE|NOSCRIPT|TITLE|DESC|OPTION)$/i.test(e.tagName)||!vis(e))continue;
var rg=document.createRange();rg.selectNodeContents(n);var r=rg.getBoundingClientRect();if(r.width<2||r.height<2)continue;
var s=getComputedStyle(e),svg=e.namespaceURI.indexOf('svg')>=0,size=parseFloat(s.fontSize);if(svg&&e.getScreenCTM){var m=e.getScreenCTM();if(m)size*=Math.sqrt(Math.abs(m.a*m.d-m.b*m.c))}
chars+=t.length;if(size<11)small[name(e)]=Math.round(size*10)/10;else if(t.length>90&&size<15.5)body[name(e)]=Math.round(size*10)/10;
if(e.closest('[aria-hidden=true]')===null){var g=ground(e);if(g&&!svg){var c=over(rgba(s.color),g),k=ratio(c,g),big=size>=24||(size>=18.6&&+s.fontWeight>=700);if(k<(big?3:4.5)-.05)faint[name(e)]=k.toFixed(1)}}
var h=hiddenBy(e);if(h){var hs=getComputedStyle(h),b=h.getBoundingClientRect();if(hs.overflowX==='hidden'&&hs.textOverflow!=='ellipsis'&&b.width>4&&(r.left<b.left-2||r.right>b.right+2)&&!e.closest('[aria-hidden=true]'))cut[name(e)]=1}
if(r.left+scrollX<-2)cut[name(e)]=1}
function top(o){return Object.keys(o).slice(0,6).map(function(k){return k+(o[k]===1?'':' ('+o[k]+')')}).concat(Object.keys(o).length>6?['and '+(Object.keys(o).length-6)+' more']:[])}
// A drawn line (a ring, a rule, an arrow) laid over the page must not run through words that are not its own.
var struck={},lines=[];
[].forEach.call(document.querySelectorAll('svg'),function(v){if(v.closest('.viz')||!vis(v))return;for(var a=v,lift=false;a&&a!==document.body;a=a.parentElement){var ps=getComputedStyle(a);if(+ps.zIndex<0)return;if(ps.position==='absolute'||ps.position==='fixed')lift=true}if(!lift)return;
[].slice.call(v.querySelectorAll('path,ellipse,circle,line,polyline,polygon,rect'),0,40).forEach(function(q){var ss=getComputedStyle(q),m=q.getScreenCTM&&q.getScreenCTM();if(!m||ss.stroke==='none'||!q.getTotalLength||+ss.strokeOpacity<.4||+ss.opacity<.4)return;var g=ground(v);if(g&&ratio(over(rgba(ss.stroke),g),g)<2)return;
var L=q.getTotalLength(),N=Math.min(400,Math.max(20,Math.round(L*Math.sqrt(Math.abs(m.a*m.d-m.b*m.c))/3)));for(var i=0;i<=N;i++){var pt=q.getPointAtLength(L*i/N).matrixTransform(m);lines.push([pt.x,pt.y])}})});
if(lines.length){tw=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);while(n=tw.nextNode()){if(!n.nodeValue.trim())continue;var pe=n.parentElement;if(!pe||pe.closest('svg,script,style,[aria-hidden=true]')||!vis(pe))continue;var rr=document.createRange();rr.selectNodeContents(n);
[].forEach.call(rr.getClientRects(),function(b){var y0=b.top+b.height*.25,y1=b.bottom-b.height*.25,hit=0;lines.forEach(function(k){if(k[0]>b.left+1&&k[0]<b.right-1&&k[1]>y0&&k[1]<y1)hit++});if(hit>=2)struck[name(pe)]=1})}}
out.struck=top(struck);
// A word or number carried over to the next line in its middle. A break after a hyphen, slash or soft hyphen is meant.
var broken={};tw=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);while(n=tw.nextNode()){var be=n.parentElement;if(!be||be.closest('svg,script,style,pre,code[data-break],[aria-hidden=true]')||!vis(be))continue;
if(n.parentElement.getBoundingClientRect().height<parseFloat(getComputedStyle(be).fontSize)*1.9)continue;
var wr=/[^\s\-\u2010-\u2014\/\u00ad\u200b]{3,}/g,w;while(w=wr.exec(n.nodeValue)){if(w[0].length>32)continue;var br=document.createRange();br.setStart(n,w.index);br.setEnd(n,w.index+1);var a0=br.getBoundingClientRect();br.setStart(n,w.index+w[0].length-1);br.setEnd(n,w.index+w[0].length);var a1=br.getBoundingClientRect();if(a0.height&&a1.top>a0.top+a0.height*.6&&getComputedStyle(be).writingMode==='horizontal-tb')broken[name(be)+' breaks "'+w[0]+'"']=1}}
out.split=top(broken);
out.said=[];
[].forEach.call(document.querySelectorAll('h1,h2,h3,h4,p,li,dt,dd,figcaption,blockquote,.viz-title,.viz-sub'),function(e){if(!vis(e)||e.querySelector('p,li,dd,h2,h3'))return;var t=e.innerText.replace(/\s+/g,' ').trim();if(t&&out.said.length<400)out.said.push(t.slice(0,600))});
out.small=top(small);out.body=top(body);out.faint=top(faint);out.cut=top(cut);out.chars=chars;
out.tap=[];[].forEach.call(document.querySelectorAll('button,input:not([type=hidden]),select,textarea,summary,[role=button],a[href]'),function(e){if(!vis(e))return;if(e.closest('.viz')||e.tagName==='A'&&getComputedStyle(e).display==='inline')return;var l=e.closest('label')||e.labels&&e.labels[0];var r=e.getBoundingClientRect(),q=l?l.getBoundingClientRect():r;if(Math.max(r.height,q.height)<36&&out.tap.length<6)out.tap.push(name(e)+' is '+Math.round(Math.max(r.height,q.height))+'px tall')});
out.unnamed=[];[].forEach.call(document.querySelectorAll('button,input:not([type=hidden]):not([type=submit]),select,textarea,a[href]'),function(e){if(!vis(e))return;var t=(e.getAttribute('aria-label')||e.getAttribute('aria-labelledby')||e.title||(e.labels&&e.labels.length&&e.labels[0].innerText)||(/^(BUTTON|A)$/.test(e.tagName)?(e.innerText||(e.querySelector('img[alt],svg title')?'x':'')):'')||'').trim();if(!t&&out.unnamed.length<6)out.unnamed.push(name(e))});
out.noalt=[].filter.call(document.images,function(i){return!i.hasAttribute('alt')}).length;
out.broken=[].filter.call(document.images,function(i){return i.complete&&!i.naturalWidth}).length;
out.charts=[].map.call(document.querySelectorAll('.viz-error'),function(e){return e.innerText.replace(/\s+/g,' ').slice(0,200)});
out.waiting=[].filter.call(document.querySelectorAll('.viz-msg:not(.viz-error)'),vis).map(function(e){return e.innerText.replace(/\s+/g,' ').slice(0,80)});
out.art=document.querySelectorAll('svg,canvas,img').length;out.h1=document.querySelectorAll('h1').length;out.lang=de.lang||'';
return out})()"""


class Served:
    """The page on this machine, under the hub's policy."""

    def __init__(self, html: str, data: dict, caps: list[str]):
        pages = {}
        # What the hub's own check sees: hub.data that never answers. A page must stand up without its numbers.
        for path, shared, rows in (("/", False, data), ("/shared", True, data), ("/empty", False, {})):
            shim = (SHIM.replace("__CAPS__", json.dumps(caps)).replace("__SHARED__", json.dumps(shared))
                    .replace("__DATA__", json.dumps(rows).replace("<", "\\u003c")))
            doc = re.sub(r"<head\b[^>]*>", lambda m: m.group(0) + shim, html, count=1, flags=re.I) if re.search(r"<head\b", html, re.I) else shim + html
            pages[path] = doc.encode()

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                body = pages.get(self.path)
                self.send_response(200 if body else 404)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Security-Policy", CSP)
                self.send_header("Content-Length", str(len(body or b"")))
                self.end_headers()
                self.wfile.write(body or b"")

            def log_message(self, *_):
                pass

        self.http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.http.server_port}"
        threading.Thread(target=self.http.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.http.shutdown()
        self.http.server_close()


def look(html: str, data: dict, caps: list[str], out: Path, views: list[str], wait: float = 1.2,
         run: str | None = None, dark: bool = False, shared: bool = True) -> list[dict]:
    """Open the page in each view. Returns one report a view: {view, shot, errors, probe}."""
    out.mkdir(parents=True, exist_ok=True)
    served = Served(html, data, caps)
    try:
        browser = Browser()
    except BrowserError:
        served.close()
        raise
    reports = []
    try:
        page = browser.page()
        plan = [(v, "/", dark) for v in views] + ([("shared", "/shared", dark), ("empty", "/empty", dark)] if shared else [])
        for view, path, night in plan:
            w, h, scale, mobile = VIEWS[view if view in VIEWS else "phone"]
            page.call("Emulation.setDeviceMetricsOverride", width=w, height=h, deviceScaleFactor=scale, mobile=mobile)
            page.call("Emulation.setTouchEmulationEnabled", enabled=mobile)
            page.call("Emulation.setEmulatedMedia", features=[{"name": "prefers-color-scheme", "value": "dark" if night else "light"}])
            page.call("Page.navigate", url="about:blank")
            page.settle(0.1)
            page.events.clear()
            page.call("Page.navigate", url=served.url + path)
            page.wait_load()
            page.settle(wait)
            if run and view in VIEWS:
                page.eval(f"(async()=>{{{run}\n}})()")
                page.settle(0.6)
            report = {"view": view, "width": w, "errors": page.problems(), "probe": page.eval(PROBE)}
            if view in VIEWS:
                tall = min(max(int(report["probe"]["height"]), h), 9000)
                shot = page.call("Page.captureScreenshot", timeout=40, format="png", captureBeyondViewport=True,
                                 clip={"x": 0, "y": 0, "width": w, "height": tall, "scale": 1})
                file = out / f"{view}{'-dark' if night else ''}.png"
                file.write_bytes(base64.b64decode(shot["data"]))
                report["shot"] = str(file)
                report["cut_at"] = tall if tall < report["probe"]["height"] else None
            reports.append(report)
    finally:
        browser.close()
        served.close()
    return reports


if __name__ == "__main__":
    sys.exit("This is used by miracle.py: run `miracle.py check <folder>`.")
