"""Targeted application integration for the ZCode v4.0.0 Win7 Desktop bundle.
Localized changes to the workspace, preload, main and Window Host entry points.
Refuse version drift instead of applying heuristic replacements.
"""

import base64
import hashlib
import json
import struct
import subprocess
from pathlib import Path

UI = "out/renderer/assets/styles-Dx0a97EW.js"
PRELOAD = "out/preload/index.cjs"
SHELL = "out/renderer/index.html"
BOOT = "out/main/win7.mjs"
CHECK = "out/main/check.mjs"
MAIN = "out/main/index.js"
HOST = "out/host/index.js"
HOST_PROTOCOL = "out/host/chunk-UO36ZWMI.js"
BASE_SHA = "620703f3bf8e1905a52994de55f448dc6b9bf0a6752814248e0e5f38e5e4ea09"
ROOT = Path(__file__).resolve().parents[1]
DESK = ROOT / "desktop"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read(path):
    return (DESK / path).read_text(encoding="utf-8")


def b64(data):
    return base64.b64encode(data).decode("ascii")


def after(source, anchor, code):
    if source.count(anchor) != 1:
        raise ValueError("ZCode host entry changed: " + anchor)
    return source.replace(anchor, anchor + code)


def main_entry(source):
    # Observe only successful creation of an agent tab. No access to the
    # current tab list or raw browser operations is passed to Galama.
    source = after(source, 'return await this.closeTabDurably(y),this.withMeta(T,t,y,"closed")}',
                   'galamaTab(t,y,()=>this.readTabViewport(y),v=>this.screenshotSurfaceCoordinator?.prepare(v));')
    return "import {windowReady as galamaWindowReady, newBrowserTab as galamaTab} from './galama.mjs';\n" + after(
        source,
        'd.once("exit",p),d.on("message",T=>{',
        "if(T?.type==='galama:online'){galamaWindowReady(e,d);return;}",
    )


def window_entry(source):
    if source.count('i(N,"sendOutbound");') != 1:
        raise RuntimeError("ZCode bot reply service has changed")
    if source.count('i(SY,"observeRuntime")') != 1:
        raise RuntimeError('ZCode background observer has changed')
    # Project and source-server service descriptors in the pinned v4 build.
    # Reuse only an already-online file service, never request a connection.
    source = "import * as galamaWindow from './galama-window.mjs';\n" + after(
        source,
        'mt.on("message",async e=>{',
        "if(e.data?.type==='galama:window'){galamaWindow.link(e.ports[0]);return;}",
    )
    # ZCode has already authenticated and authorized the inbound request.
    # On an explicit model setup, let ZCode register the exact provider ID
    # expected by the CLI. No change to ordinary provider IDs or credentials.
    source = after(
        source,
        'let c=new Set([...r.providers.keys(),...a.providers.keys()]),d=',
        't.providerName==="小狐娘 · OpenAI"&&t.initialConfig?.access?.apiKey==="env:OPENAI_API_KEY"'
        '&&t.initialConfig?.api?.baseUrl==="https://api.openai.com/v1"?galamaWindow.providerId(c):',
    )
    # Keep its private reply channel and leave all ordinary messages alone.
    source = after(
        source,
        'async function _U(y,b,R=()=>!0){let x=await Mr(y,"message");if(!x.ok)return x.reply;',
        'if(y.actor.chatType==="private"&&R()&&/^\\s*小狐娘(?:\\s|[，,:：]|$)/u.test(y.text)){'
        "const answer=await galamaWindow.direct(y,x.bot.providerUserId,!!x.context.group,async(text,allowed)=>{"
        'const now=await Mr(y,"message");'
        "if(!now.ok||now.context.group||now.bot.providerUserId!==y.actor.providerUserId||!R())return false;"
        "await N(now.bot,_e(y.actor,text),allowed);return true;});"
        "if(answer!==undefined)return answer&&R()?[_e(y.actor,answer)]:[];}",
    )
    return after(
        source,
        "f.register(Jf,ls.service),",
        'galamaWindow.register(f.get(In),f.get(cn),host=>{const id=nn(Ao(host,"/"))?.sourceServerId;'
        "if(id)return rr.getOnlineSource(id)?.services.get(Ys)??Jn?.getOnlineConnection(id)?.services.fileService;},"
        "()=>f.get(ra),o.agentSpawnFallbackCwd??process.cwd(),p,f.get(Bi),(ref,read,signal)=>SY(f.get(en),ref,read,signal),"
        "{commands:()=>f.get(sa),plugins:()=>f.get(zi),agent:()=>f.get(en),providers:()=>f.get(Kc)}),",
    )


def ui(source):
    # React components map directly to WorkspaceShellLayout.tsx,
    # ProjectSidebarNavigation.tsx and App.tsx in the pinned source.
    def change(old, new, n=1):
        nonlocal source
        if source.count(old) != n:
            raise ValueError("ZCode main view changed: " + old)
        source = source.replace(old, new)

    slot = "(0,$.jsx)(MPt,{onCreateTask:t}),"
    nav = """!e.isWebRemoteControl&&e.navPrimarySlot?.openFox?(0,$.jsxs)(X,{
      variant:'ghost',size:'lg',className:'w-full justify-start gap-2 '+(e.navPrimarySlot.foxActive?'bg-selected text-foreground':''),
      'data-testid':'galama-sidebar-open','aria-pressed':e.navPrimarySlot.foxActive,
      onClick:e.navPrimarySlot.openFox,children:[
      (0,$.jsx)('span',{className:'galama-mark',children:(0,$.jsx)('img',{
        src:'./galama/art/sidebar.png',alt:'',draggable:false})}),'小狐娘',
      (0,$.jsx)('span',{className:'galama-indicator','aria-hidden':true})]}):null,""".replace(
        "\n", ""
    )
    change(slot, slot + nav)
    old = (
        "(0,Q.useMemo)(()=>({sessionId:Ee,onOpenDraftUi:qr,onShowChat:Kr}),[Ee,qr,Kr])"
    )
    change(
        old,
        "(0,Q.useMemo)(()=>({sessionId:Ee,onOpenDraftUi:qr,onShowChat:Kr,foxActive:n==='galama',openFox:B&&!on?()=>l('galama'):null}),[Ee,qr,Kr,n,l,B,on])",
    )
    view = "n===`plugin-store`&&!on?"
    galama = """n==='galama'&&!on&&B?(0,$.jsx)('main',{
      'data-testid':'galama-desktop-main',className:'flex h-full min-h-0 flex-1 flex-col bg-background',
      children:(0,$.jsx)(h6,{isDesktop:!!B,sectionLabel:'小狐娘',ariaLabel:'小狐娘',
      children:(0,$.jsx)(GalamaDesktop,{project:L?'':(I||'')})})}):""".replace(
        "\n", ""
    )
    change(view, galama + view, 2)
    change(
        "n!==`automations`&&n!==`plugin-store`",
        "n!=='galama'&&n!==`automations`&&n!==`plugin-store`",
        2,
    )
    for token in (
        "Yr=n===`plugin-store`?Kr:ot",
        "Xr=n===`plugin-store`||me",
        "Wr=pr===`plugin-store`?xr:Nr",
        "Gr=pr===`plugin-store`||Lr",
    ):
        var = "pr" if "pr===" in token else "n"
        change(
            token,
            token.replace(
                var + "===`plugin-store`",
                "(" + var + "==='galama'||" + var + "===`plugin-store`)",
            ),
        )
    old = "(0,Q.useEffect)(()=>Tft(Br),[Br]);"
    change(
        old,
        old
        + "(0,Q.useEffect)(()=>{const open=()=>{Cr();mr('galama')},market=()=>{Cr();mr('plugin-store')};"
        "window.addEventListener('galama:navigate',open);window.addEventListener('galama:market',market);"
        "return()=>{window.removeEventListener('galama:navigate',open);window.removeEventListener('galama:market',market)}},[Cr]);",
    )
    change(
        "on&&(n===`automations`||n===`plugin-store`)",
        "on&&(n===`automations`||n===`plugin-store`||n===`galama`)",
    )
    # These names identify the pinned Desktop's V4 conversation components.
    # Fail at packaging time if the native interaction contract has changed.
    for anchor in ("function hk({scope:", "function ZD(", "function mk()", "function HMn({sessionId:", "function jtr({workspacePath:", "function EU(", "function wh()", " as jo,"):
        if source.count(anchor) != 1:
            raise ValueError("ZCode review binding changed: " + anchor)
    pending = read("window/pending.mjs")
    if pending.count("export function galamaPending(") != 1 or "function galamaPending(" in source:
        raise ValueError("ZCode interaction routing changed")
    return source + "\n;\n" + pending.replace("export function galamaPending(", "function galamaPending(") + "\n" + read("renderer/review.js") + "\n"


def shell(source):
    css = """<style>
    .galama-mark {display:inline-flex;position:relative;overflow:visible;align-items:center;justify-content:center;width:16px;height:16px;flex:none}
    .galama-mark img {width:22px;height:22px;max-width:none;object-fit:contain;pointer-events:none}
    .galama-indicator {display:none;width:7px;height:7px;border-radius:50%;margin-left:auto;margin-right:3px}
    [data-galama-busy] .galama-indicator {display:block;background:#608de9}
    [data-galama-notice] .galama-indicator {display:block;background:#ef9a3f}
    [data-extension-item="galama@galama-community/home"] {display:none!important}
    </style>"""
    return source.replace("</head>", css + "</head>", 1)


def inlay(sidebar):
    # Opaque sandbox keeps the ZCode bridge inaccessible. Only an authenticated
    # MessagePort can call the local Galama service. No remote dependencies.
    html = read("ui/index.html")
    script = subprocess.check_output(["node", "scripts/bundle.mjs"], cwd=ROOT).decode(
        "utf8"
    )
    assert "</script" not in script
    signature = b64(hashlib.sha256(script.encode()).digest())
    style = read("ui/style.css") + "\n" + read("ui/mini.css")
    return (
        html.replace("{{digest}}", signature)
        .replace("{{sidebar}}", b64(sidebar))
        .replace("{{style}}", style)
        .replace("{{script}}", script)
        .encode()
    )


def walk(tree, prefix=""):
    for name, record in tree["files"].items():
        key = prefix + name
        if "files" in record:
            yield from walk(record, key + "/")
        else:
            yield key, record


def integrate(base, out, extras):
    changes = {
        UI: ui,
        MAIN: main_entry,
        HOST: window_entry,
        # Mirror the pinned CLI's optional tool.updated fields in the v4 Host.
        # Skill metadata is recorded on completion, scope on tool start.
        # Keep the strict envelope, display descriptor and native approval.
        HOST_PROTOCOL: lambda s: after(
            s,
            "Yo=e.object({toolCallId:g,toolName:e.string().optional()",
            ",display:uc.optional(),pluginId:g.optional(),readOnly:e.boolean().optional()"
            ',sideEffectScope:e.enum(["workspace","userInteraction","session","system","none","network"]).optional()'
            ",skillMetadata:e.object({name:e.string(),source:e.string(),"
            "qualifiedName:e.string().optional(),pluginId:g.optional()}).strict().optional()",
        ),
        CHECK: lambda s: after(
            s,
            "  const tools = join(process.resourcesPath, 'tools');",
            "\n  await (await import('./galama-check.mjs')).diagnose(test, dir);",
        ),
        SHELL: shell,
        PRELOAD: lambda s: s + "\n;\n" + read("preload/index.cjs") + "\n",
        BOOT: lambda s: after(
            s,
            "if (process.argv.includes('--win7-check')) {",
            "\n  delete process.env.OPENAI_API_KEY;",
        ).replace(
            "await import('./index.js');",
            """await import('./galama.mjs');
  await import('./index.js');""",
        ),
    }
    with base.open("rb") as src:
        if hashlib.file_digest(src, "sha256").hexdigest() != BASE_SHA:
            raise ValueError("Unexpected ZCode Win7 archive")
        src.seek(0)
        magic, size, payload, length = struct.unpack("<4I", src.read(16))
        assert magic == 4 and payload + 4 == size and length <= payload - 4
        tree = json.loads(src.read(length))
        assert "desktop" not in tree["files"]
        offset = 8 + size
        for name in extras:
            entry = tree
            parts = name.split("/")
            for part in parts[:-1]:
                entry = entry["files"].setdefault(part, {"files": {}})
            assert parts[-1] not in entry["files"]
            entry["files"][parts[-1]] = {}
        chunks = []
        pos = 0
        for path, entry in walk(tree):
            if "link" in entry or entry.get("unpacked"):
                continue
            start = offset + int(entry.get("offset", 0))
            data = extras.get(path)
            if path in changes:
                src.seek(start)
                raw = src.read(entry["size"])
                assert sha(raw) == entry["integrity"]["hash"]
                data = changes.pop(path)(raw.decode("utf-8")).encode("utf-8")
                assert data != raw
            if data is not None:
                block = 4194304
                entry.update(
                    size=len(data),
                    integrity={
                        "algorithm": "SHA256",
                        "hash": sha(data),
                        "blockSize": block,
                        "blocks": [
                            sha(data[i : i + block]) for i in range(0, len(data), block)
                        ],
                    },
                )
            entry["offset"] = str(pos)
            chunks.append((start, entry["size"], data))
            pos += entry["size"]
        if changes:
            raise ValueError("Missing Desktop components: " + ",".join(changes))
        header = json.dumps(tree, ensure_ascii=False, separators=(",", ":")).encode()
        padding = b"\0" * (-len(header) % 4)
        size = 4 + len(header) + len(padding)
        with out.open("xb") as dst:
            dst.write(
                struct.pack("<4I", 4, size + 4, size, len(header)) + header + padding
            )
            for start, length, data in chunks:
                if data is None:
                    src.seek(start)
                    data = src.read(length)
                if len(data) != length:
                    raise ValueError("Truncated archive")
                dst.write(data)
        return sha(header)
