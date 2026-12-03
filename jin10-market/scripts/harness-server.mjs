// 可视化测试台：真实 core + 真实 jin10 驱动视图，模拟宿主的 window.zcode 桥接
// 用法：JIN10_KEY=... node scripts/harness-server.mjs [port]
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCore } from "../src/ext/core.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.argv[2] || 7381);

const REAL_KEY = process.env.JIN10_KEY || "";
const store = { values: { api_key: REAL_KEY, watchlist: "XAUUSD,XAGUSD,USOIL,USDJPY,USDCNH,HSI", chip: "XAUUSD", refresh_sec: 30 } };
const log = [];
const core = createCore({
  settingsGet: async () => ({ values: { ...store.values } }),
  settingsSet: async (patch) => { Object.assign(store.values, patch.values); },
  log: (...a) => log.push(a.map(String).join(" ")),
});
core.onChange((patch) => { if (patch.chip) log.unshift(`chip: ${patch.chip.text}`); });
await core.start();
core.setActive(true);   // 模拟视图已打开：拉迷你走势与快讯

// 场景切换：ok / nokey / badkey
async function setMode(mode) {
  const key = mode === "nokey" ? "" : mode === "badkey" ? "sk-invalid" : REAL_KEY;
  if (store.values.api_key !== key) { store.values.api_key = key; await core.reload(); }
}

// 注入到视图里的模拟桥接
const mock = (theme, state) => `<script>
window.zcode = {
  _subs: [], _res: [],
  hostContext: { theme: ${JSON.stringify(theme)}, locale: "zh-CN" },
  widgetState: ${JSON.stringify(state)},
  ready: () => Promise.resolve(),
  subscribe(cb) { this._subs.push(cb); return () => {}; },
  callTool(name, args) {
    return fetch("/tool", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, args }) })
      .then((r) => r.json()).then((j) => { if (j.error) throw new Error(j.error); return j.result; });
  },
  onResourceUpdated(cb) { this._res.push(cb); return () => {}; },
  subscribeResource() { return Promise.resolve(); },
  setWidgetState(s) { this.widgetState = s; return Promise.resolve(); },
  // 真实宿主里视图没有 ui/message 通道，这里故意让 sendFollowUpMessage 失败，避免测试台掩盖问题
  sendFollowUpMessage() { return Promise.reject(new Error("ui/message not supported")); },
  openExternal({ href }) { parent.postMessage({ type: "open", href }, "*"); },
};
window.__theme = (t) => { window.zcode.hostContext.theme = t; window.zcode._subs.forEach((cb) => cb(window.zcode.hostContext)); };
window.__notify = (uri) => window.zcode._res.forEach((cb) => cb(uri || "ui://jin10-market/state"));
// 视图里的报错上报到顶栏
addEventListener("error", (e) => parent.postMessage({ type: "view-error", message: (e.message || "") + " @" + (e.lineno || "?") }, "*"));
addEventListener("unhandledrejection", (e) => parent.postMessage({ type: "view-error", message: "unhandled: " + (e.reason && e.reason.message || e.reason) }, "*"));
</script>`;

const page = (q) => {
  const theme = q.get("theme") || "light", width = q.get("width") || "1120", mode = q.get("mode") || "ok";
  const bare = q.get("bare") === "1";   // 只留视图本身，用于截文档配图
  const state = {};
  if (q.get("tab")) state.tab = q.get("tab");
  if (q.get("minutes")) state.minutes = Number(q.get("minutes"));
  let view = readFileSync(join(root, "view", "market.html"), "utf8");   // 每次请求重读，改完刷新即可
  // 设置页在真实启动时会被跳过（不持久化），测试台允许直接进入
  if (q.get("tab") === "settings") view = view.replace('go(S.tab === "settings" ? "quotes" : S.tab)', "go(S.tab)");
  if (q.get("click")) {
    // 点击探针：等数据就绪后点第一个「让 AI 解读」，看 toast 与请求内容
    view = view.replace("</body>", `<pre id="probe" style="font:11px monospace;white-space:pre-wrap;padding:8px"></pre>
<script>
setTimeout(function () {
  var log = [];
  var origFetch = window.fetch;
  window.fetch = function (u, o) {
    try { log.push("tool=" + JSON.parse(o.body).name); } catch (e) {}
    return origFetch.apply(this, arguments);
  };
  var sel = new URLSearchParams(location.search).get("sel") || "#ask";
  if (sel === "#refresh") {
    var origFetch2 = window.fetch;
    window.fetch = function (u, o) {
      try { log.push("tool=" + JSON.parse(o.body).name); } catch (e) {}
      return origFetch2.apply(this, arguments);
    };
    document.querySelector("#refresh").click();
    setTimeout(function () {
      var t = document.querySelector("#toast");
      document.getElementById("probe").textContent = "CLICK " + (t ? t.textContent : "-") + " || " + log.join(",");
    }, 2200);
    return;
  }
  var btn = document.querySelector(sel);
  if (!btn) { document.getElementById("probe").textContent = "CLICK 找不到按钮"; return; }
  btn.click();
  setTimeout(function () {
    var toastEl = document.querySelector("#toast");
    document.getElementById("probe").textContent = "CLICK " + (toastEl ? toastEl.textContent : "-") + " || " + log.join(",");
  }, 1200);
}, 6000);
</script></body>`);
  }
  if (q.get("cycle") === "1") {
    // 反复切页签，验证每次回到某页时列表都被重新填充（回归：切几次后列表变空）
    view = view.replace("</body>", `<pre id="probe" style="font:11px monospace;white-space:pre-wrap;padding:8px"></pre>
<script>
(function () {
  var out = [], tabs = ["quotes", "calendar", "flash", "quotes", "calendar", "flash"];
  var i = 0;
  function report() { document.getElementById("probe").textContent = "CYCLE " + out.join(" | "); }
  function step() {
    if (i >= tabs.length) { report(); return; }
    var tab = tabs[i++];
    try { document.querySelector('#tabs button[data-tab="' + tab + '"]').click(); }
    catch (e) { out.push(tab + ": 点击失败 " + e.message); report(); return; }
    setTimeout(function () {
      try {
        var list = tab === "flash" ? document.querySelector("#flash-list")
          : tab === "calendar" ? document.querySelector("#cal-list") : null;
        out.push(tab + ": " + (list ? (list.childElementCount + " 子节点 | " + (list.textContent || "").trim().slice(0, 20)) : "无列表"));
      } catch (e) { out.push(tab + ": 读取失败 " + e.message); }
      report(); step();
    }, 1200);
  }
  setTimeout(step, 3500);
})();
</script></body>`);
  }
  if (q.get("probe") === "1") {
    // 探针注入到视图 DOM 里，结果直接写在 <title>，配合 headless --dump-dom 读取
    view = view.replace("</body>", `<pre id="probe" style="font:11px monospace;white-space:pre-wrap;padding:8px"></pre>
<script>
setTimeout(function () {
  var pick = [".wrap", "#main", ".qgrid", ".side", ".side .card", "#today", ".ev", ".ev .body", ".ev .title", "#ticker", "#notice"];
  var rows = pick.map(function (sel) {
    var el = document.querySelector(sel); if (!el) return sel + ": none";
    var r = el.getBoundingClientRect();
    return sel + " w=" + r.width.toFixed(1) + " x=" + r.x.toFixed(1) + " right=" + r.right.toFixed(1) + " scroll=" + el.scrollWidth + "/" + el.clientWidth;
  });
  rows.unshift("viewport=" + innerWidth + " doc=" + document.documentElement.scrollWidth + "/" + document.documentElement.clientWidth);
  document.getElementById("probe").textContent = "PROBE " + rows.join("\\n");
}, 5000);
</script></body>`);
  }
  const src = view.replace("<head>", "<head>" + mock(theme, state)).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const links = (label, qs) => `<a href="/?${new URLSearchParams({ theme, width, mode, ...qs })}">${label}</a>`;
  // raw=1：直接输出视图本身（不套 iframe），用于布局探针与 --dump-dom
  if (q.get("raw") === "1") return view.replace("<head>", "<head>" + mock(theme, state));
  if (bare) return `<!doctype html><html><head><meta charset="utf-8"><title>jin10-market</title>
<style>html,body{margin:0;background:#0c0d0f}iframe{display:block;width:${width}px;height:100vh;border:0}</style></head><body>
<iframe id="fr" srcdoc="${src}"></iframe></body></html>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>jin10-market view harness</title>
<style>
  body { margin: 0; padding: 12px; background: #dfe3e8; font: 12px -apple-system, sans-serif; color: #333; }
  .bar { display: flex; flex-wrap: wrap; gap: 8px; width: ${width}px; margin-bottom: 10px; }
  .bar a, .bar b { padding: 4px 10px; border-radius: 6px; background: #fff; color: #333; text-decoration: none; font-weight: 400; }
  iframe { display: block; width: ${width}px; height: 900px; border: 1px solid #b9c0c8; border-radius: 6px; background: #fff; }
</style></head><body>
<div class="bar">
  ${links("浅色", { theme: "light" })}${links("深色", { theme: "dark" })}
  ${links("窄屏 390", { width: 390 })}${links("中屏 760", { width: 760 })}${links("宽屏 1120", { width: 1120 })}
  ${links("日历", { tab: "calendar" })}${links("快讯", { tab: "flash" })}${links("设置", { tab: "settings" })}
  ${links("正常", { mode: "ok" })}${links("未配置 Key", { mode: "nokey" })}${links("Key 无效", { mode: "badkey" })}
  <b id="msg">消息：—</b>
</div>
<iframe id="fr" srcdoc="${src}"></iframe>
<script>
  addEventListener("message", (e) => {
    if (!e.data || !e.data.type) return;
    const el = document.getElementById("msg");
    if (e.data.type === "view-error") { el.style.background = "#ffd9d9"; el.style.color = "#a00"; el.textContent = "视图报错：" + e.data.message; }
    else { el.style.background = "#fff"; el.style.color = "#333"; el.textContent = "消息：" + JSON.stringify(e.data).slice(0, 220); }
  });
</script></body></html>`;
};

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (req.method === "POST" && url.pathname === "/tool") {
    let body = "";
    for await (const c of req) body += c;
    const { name, args } = JSON.parse(body);
    try {
      // ask_ai 由扩展侧实现（workbench.startDraft），这里模拟成「填入输入框」
      const result = name === "ask_ai"
        ? { ok: true, echoed: String(args?.prompt ?? "").slice(0, 40) }
        : await core.tools[name].run(args ?? {});
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ result }));
    } catch (e) { res.end(JSON.stringify({ error: e.message })); }
    return;
  }
  if (url.pathname === "/log") { res.end(log.slice(0, 5).join("\n")); return; }
  await setMode(url.searchParams.get("mode") || "ok");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(page(url.searchParams));
}).listen(port, "127.0.0.1", () => console.log(`harness: http://127.0.0.1:${port}`));
