// 构建：server.mjs（ESM，模型工具）与 extension-main.cjs（CJS，扩展入口），全部打包进 dist
import { build } from "esbuild";
import { rmSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

mkdirSync("dist", { recursive: true });

// 视图是纯 HTML，不经打包；抽出内联脚本做语法检查
const html = readFileSync("view/market.html", "utf8");
const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
if (!script) throw new Error("view/market.html 缺少内联脚本");
writeFileSync("dist/.view-check.js", script);
const checked = spawnSync(process.execPath, ["--check", "dist/.view-check.js"], { encoding: "utf8" });
rmSync("dist/.view-check.js", { force: true });
if (checked.status !== 0) throw new Error(`视图脚本语法错误:\n${checked.stderr}`);

await build({
  entryPoints: ["src/server.mjs"],
  bundle: true, format: "esm", platform: "node", target: "node18",
  external: ["node:*"], outfile: "dist/server.mjs",
});

await build({
  entryPoints: ["src/extension-main.mjs"],
  bundle: true, format: "cjs", platform: "node", target: "node18",
  external: ["node:*"], outfile: "dist/extension-main.cjs",
});

// 旧版面板产物已废弃
for (const f of ["dist/ui.html", "dist/shell.html"]) rmSync(f, { force: true });
console.log("build ok");
