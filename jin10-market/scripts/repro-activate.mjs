// 复刻 ZCode 宿主的扩展激活流程并断言关键约束：
//  1. activate() 必须在宿主时限内完成（宿主常量 CA=10s）
//  2. activate() 期间不得发生网络 I/O（冷启动时最易超时）
//  3. 插槽/视图/命令的声明必须与清单一致
// 默认测本地构建产物；JIN10_INSTALL 可指向已安装副本
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TARGET = process.env.JIN10_INSTALL ?? ROOT;   // 被测的插件目录（默认当前源码树）
const PLUGIN_ID = "jin10-market@dev-plugin-workspace-212044c0";
const CA = 1e4; // 宿主超时

const cfg = JSON.parse(readFileSync("/Users/yong/.zcode/cli/config.json", "utf8"));
const options = cfg.plugins?.options?.[PLUGIN_ID] ?? {};
// 测试默认用 mock key（不消耗每日额度）；JIN10_REAL_KEY=1 时用真实配置
if (process.env.JIN10_REAL_KEY !== "1") {
  options.api_key = "sk-mock-normal";
  process.env.JIN10_MOCK = "1";   // 让 SourceManager 只挂 mock jin10，不挂免费源（否则会打真实网络）
}
const manifest = JSON.parse(readFileSync(join(TARGET, ".zcode-plugin", "plugin.json"), "utf8"));
const declared = {
  commands: new Set((manifest.extension?.contributes?.commands ?? []).map((c) => c.id)),
  views: new Set((manifest.extension?.contributes?.views ?? []).map((v) => v.id)),
  slotItems: new Set(Object.values(manifest.slots ?? {}).flat().map((s) => s.id)),
};

const pass = [], fail = [];
const ok = (name, cond, detail = "") => { (cond ? pass : fail).push(name); console.log(`${cond ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`); };

// MCP 走 fetch，拦它就能发现激活期的网络 I/O
let netCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (...a) => { netCalls++; return realFetch(...a); };

const calls = { slots: [], views: [], commands: [] };
const ctx = {
  extension: { pluginId: PLUGIN_ID, version: manifest.version, rootPath: TARGET, dataPath: "/tmp/jin10-repro" },
  settings: {
    get: async () => ({ values: { ...options } }),
    update: async (patch) => { Object.assign(options, patch.values); },
    onDidChange: () => ({ dispose() {} }),
  },
  slots: {
    update: async (id, patch, scope) => {
      if (!declared.slotItems.has(id)) throw new Error(`slot item is not declared in the manifest: ${id}`);
      if (typeof patch?.text === "string" && patch.text.length > 40) throw new Error("slot text too long");
      if (typeof patch?.tooltip === "string" && patch.tooltip.length > 200) throw new Error("slot tooltip too long");
      calls.slots.push({ id, patch, scope });
    },
  },
  views: {
    register: (id) => { calls.views.push(id); return { dispose() {} }; },
    open: async (id, scope) => { calls.views.push(`open:${id}:${scope}`); },
  },
  commands: { register: (id) => { calls.commands.push(id); return { dispose() {} }; } },
  env: { get: async () => ({ locale: "zh-CN" }), onDidChange: () => ({ dispose() {} }) },
  workbench: { visibleSessions: async () => [], onDidChange: () => ({ dispose() {} }) },
};

const mod = await import(pathToFileURL(join(TARGET, "dist", "extension-main.cjs")).href);
const activate = typeof mod.activate === "function" ? mod.activate : mod.default?.activate;
ok("入口导出 activate()", typeof activate === "function");

const t0 = Date.now();
let actErr = null;
try {
  await Promise.race([
    Promise.resolve(activate(ctx)),
    new Promise((_, rej) => setTimeout(() => rej(new Error(`activate() did not finish within ${CA / 1000}s`)), CA)),
  ]);
} catch (e) { actErr = e; }
const elapsed = Date.now() - t0;

ok("activate() 未抛错", !actErr, actErr ? String(actErr.message).slice(0, 140) : `${elapsed}ms`);
ok("activate() 在宿主时限内完成", elapsed < CA, `${elapsed}ms / 上限 ${CA}ms`);
ok("激活期无网络 I/O（冷启动最易超时）", netCalls === 0, `${netCalls} 次请求`);
ok("注册了 2 个视图 + 1 个命令", calls.views.join(",") === "market,market-side" && calls.commands.join(",") === "open-market", calls.views.join(",") + " | " + calls.commands.join(","));
ok("插槽在激活期已推送（状态位立即可见）", calls.slots.length > 0, calls.slots.map((c) => `${c.id}=${c.patch?.text ?? JSON.stringify(c.patch?.badge)}`).join(" | "));

// 后台刷新应在激活之后才发生网络请求
await new Promise((r) => setTimeout(r, 3000));
const chipUpdates = calls.slots.filter((c) => c.id === "chip").map((c) => c.patch?.text);
// 拿到真实数据，或正确触发了额度熔断（芯片显示额度提示），都算刷新链路工作正常
ok("后台刷新已取到数据（或正确熔断）",
  chipUpdates.some((t) => t && /\d/.test(t)) || chipUpdates.at(-1)?.includes("额度"),
  chipUpdates.join(" → "));
if (process.env.JIN10_REAL_KEY === "1") ok("网络请求发生在激活之后", netCalls > 0, `${netCalls} 次`);
else ok("mock 模式：无网络请求", netCalls === 0, `${netCalls} 次`);

console.log(`\n${pass.length} passed, ${fail.length} failed`);
process.exit(fail.length ? 1 : 0);
