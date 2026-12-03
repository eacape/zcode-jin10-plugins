// 清单校验：与宿主对扩展清单的约束逐条对齐（见 ZCode 渲染进程里的 zod schema）
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, ".zcode-plugin", "plugin.json"), "utf8"));
const errors = [];
const check = (cond, msg) => { if (!cond) errors.push(msg); };

// 基本：目录名与 name 一致，版本号合法
check(manifest.name === root.split("/").pop(), `name(${manifest.name}) 与目录名不一致`);
check(/^\d+\.\d+\.\d+$/.test(manifest.version), `version 不合法: ${manifest.version}`);

// 声明的路径都存在，且不越出插件目录
for (const rel of [manifest.skills, manifest.extension?.main, ...(manifest.mcpServers ? Object.values(manifest.mcpServers).flatMap((s) => s.args ?? []) : [])]) {
  const p = rel?.replace("${ZCODE_PLUGIN_ROOT}/", "");
  if (!p || p.includes("${")) continue;
  check(!p.startsWith("/") && !p.includes(".."), `路径不合法: ${rel}`);
  check(existsSync(join(root, p)), `缺失文件: ${p}`);
}

// MCP server 占位符白名单；密钥只进 env，不进 args
const allowed = new Set(["ZCODE_PLUGIN_ROOT", "ZCODE_PROJECT_DIR", "ZCODE_PLUGIN_DATA", ...Object.keys(manifest.userConfig ?? {}).map((k) => `user_config.${k}`)]);
const raw = readFileSync(join(root, ".zcode-plugin", "plugin.json"), "utf8");
for (const [, ph] of raw.matchAll(/\$\{([^}]+)\}/g)) check(allowed.has(ph), `未知占位符: ${ph}`);
for (const [name, srv] of Object.entries(manifest.mcpServers ?? {})) {
  check(!JSON.stringify(srv.args ?? []).includes("user_config.api_key"), `${name}: 密钥不能放在 args`);
}

// userConfig：default 决定类型，settings.update 会按它校验
for (const [k, v] of Object.entries(manifest.userConfig ?? {})) {
  check(typeof v.default === v.type, `userConfig.${k}: default 类型应为 ${v.type}`);
  if (k === "api_key") check(v.sensitive !== true, "api_key 标记 sensitive 后扩展读不到");
}

// 扩展清单
const ext = manifest.extension;
if (ext) {
  check(/^\^?\d+\.\d+\.\d+$/.test(ext.engines?.zcode ?? ""), "engines.zcode 应形如 ^1.0.0");
  const commands = new Set((ext.contributes?.commands ?? []).map((c) => c.id));
  const views = new Map((ext.contributes?.views ?? []).map((v) => [v.id, v]));
  const ICONS = ["activity", "bell", "bot", "chart-bar", "chart-pie", "pie-chart", "clock", "cpu", "database", "eye", "file-text", "gauge", "git-branch", "git-merge", "git-pull-request", "globe", "info", "layers", "list", "log-in", "log-out", "message-square", "puzzle", "sparkles", "terminal", "timer", "zap"];
  // 插槽表：目标类型、作用域、每插件上限
  const SLOTS = {
    "composer.status": { targets: ["command"], max: 1 },
    "nav.primary": { targets: ["view", "surface"], max: 1 },
    "sidePane.launcher": { targets: ["view"], max: 5 },
    "file.viewer": { targets: ["view", "surface"], max: 5 },
    "composer.mention": { targets: ["command", "tool"], max: 3 },
  };
  const slotIds = new Set();
  for (const [slot, items] of Object.entries(manifest.slots ?? {})) {
    const def = SLOTS[slot];
    check(!!def, `未知插槽: ${slot}`);
    check(items.length <= (def?.max ?? 0), `${slot} 超过每插件上限 ${def?.max}`);
    for (const it of items) {
      check(!slotIds.has(it.id), `插槽 id 重复: ${it.id}`); slotIds.add(it.id);
      const [kind, id] = Object.entries(it.target ?? {})[0] ?? [];
      check(Object.keys(it.target ?? {}).length === 1, `${it.id}: target 必须且只能有一个`);
      check(def?.targets.includes(kind), `${it.id}: ${slot} 不接受 ${kind} 目标`);
      check(kind === "command" ? commands.has(id) : kind === "view" ? views.has(id) : true, `${it.id}: 目标未在 contributes 中声明: ${kind} ${id}`);
      check(!it.icon || ICONS.includes(it.icon), `${it.id}: 不支持的图标 ${it.icon}`);
      check((it.title?.["zh-CN"] ?? "") !== "" && (it.title?.["en-US"] ?? "") !== "", `${it.id}: title 需要中英文`);
    }
  }
  for (const v of views.values()) {
    check(!v.icon || ICONS.includes(v.icon), `视图 ${v.id}: 不支持的图标 ${v.icon}`);
    check((v.title?.["zh-CN"] ?? "") !== "" && (v.title?.["en-US"] ?? "") !== "", `视图 ${v.id}: title 需要中英文`);
  }
  // nav.primary 的目标视图应为 app 作用域
  for (const it of manifest.slots?.["nav.primary"] ?? []) check(views.get(it.target.view)?.scope === "app", `${it.id}: nav.primary 的目标视图应声明 scope: "app"`);

  // 代码里用到的 id 都要在清单里声明
  const srcFiles = [join(root, "src", "extension-main.mjs"), join(root, "src", "ext", "core.mjs")];
  const src = srcFiles.map((f) => readFileSync(f, "utf8")).join("\n");
  for (const [, id] of src.matchAll(/ctx\.slots\.update\("([^"]+)"/g)) check(slotIds.has(id), `代码更新了未声明的插槽: ${id}`);
  for (const [, id] of src.matchAll(/ctx\.commands\.register\("([^"]+)"/g)) check(commands.has(id), `代码注册了未声明的命令: ${id}`);
  for (const [, id] of src.matchAll(/ctx\.views\.register\("([^"]+)"/g)) check(views.has(id), `代码注册了未声明的视图: ${id}`);
  for (const [, id] of src.matchAll(/ctx\.views\.open\("([^"]+)"/g)) check(views.has(id), `代码打开了未声明的视图: ${id}`);
  const entry = /entry:\s*"([^"]+)"/.exec(src)?.[1];
  check(!!entry && existsSync(join(root, entry)), `视图入口不存在: ${entry}`);
}

// 安装目录不该带开发产物
const walk = (dir) => statSync(dir).isDirectory() ? readdirSync(dir).flatMap((f) => walk(join(dir, f))) : [dir];
for (const f of walk(root)) {
  check(!f.includes("/node_modules/"), `插件目录含 node_modules: ${f.replace(root, "")}`);
  check(!/dist\/(ui\.html|shell\.html)$/.test(f), `残留的旧版产物: ${f.replace(root, "")}`);
}

// 与市场清单一致
const market = JSON.parse(readFileSync(join(root, "..", "marketplace.json"), "utf8"));
const entry = market.plugins.find((p) => p.name === manifest.name);
check(entry?.version === manifest.version, `市场清单版本(${entry?.version}) 与插件版本(${manifest.version}) 不一致`);
check(resolve(join(root, "..", entry?.source ?? "")) === root, `市场清单 source 指向错误: ${entry?.source}`);

if (errors.length) { console.error("✗ 清单校验失败:\n" + errors.map((e) => "  - " + e).join("\n")); process.exit(1); }
console.log(`✓ 清单校验通过：${manifest.name}@${manifest.version}`);
