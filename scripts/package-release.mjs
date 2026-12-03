// 打出社区发布包：dist/jin10-market-v<版本>.zip
// 结构对齐官方插件的 packageLayout：LICENSE + marketplace.json + plugins/<name>/...
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN = "jin10-market";
const OUT_DIR = join(ROOT, "dist");

const manifest = JSON.parse(readFileSync(join(ROOT, PLUGIN, ".zcode-plugin", "plugin.json"), "utf8"));
const version = manifest.version;

// 打包时排除的东西：依赖、版本控制、缓存、日志
// 注意：插件自己的 dist/ 是运行时产物（server.mjs、extension-main.cjs），必须打进包里
const EXCLUDE_DIRS = new Set(["node_modules", ".git", ".pnpm-store", "__pycache__"]);
const EXCLUDE_FILES = new Set([".DS_Store", ".env", ".env.local"]);

function collect(dir, base = "") {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (EXCLUDE_DIRS.has(name) || EXCLUDE_FILES.has(name)) continue;
    const full = join(dir, name);
    const rel = base ? `${base}/${name}` : name;
    if (statSync(full).isDirectory()) out.push(...collect(full, rel));
    else out.push(rel);
  }
  return out;
}

// ---------------------------------------------------------------- 暂存
const STAGE = join(OUT_DIR, ".stage");
rmSync(STAGE, { recursive: true, force: true });
mkdirSync(join(STAGE, "plugins", PLUGIN), { recursive: true });

// 插件本体
const files = collect(join(ROOT, PLUGIN));
for (const rel of files) {
  const dest = join(STAGE, "plugins", PLUGIN, rel);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, readFileSync(join(ROOT, PLUGIN, rel)));
}

// 外层 README（两份 README 的图片都指向 docs/images/，包内根目录放一份）
writeFileSync(join(STAGE, "README.md"), readFileSync(join(ROOT, "README.md"), "utf8"));

// README 配图：根目录一份（外层 README 用），插件目录一份（插件 README 用）
const images = join(ROOT, "docs", "images");
if (existsSync(images)) {
  mkdirSync(join(STAGE, "docs", "images"), { recursive: true });
  for (const f of readdirSync(images)) {
    writeFileSync(join(STAGE, "docs", "images", f), readFileSync(join(images, f)));
  }
}

// LICENSE
const license = readFileSync(join(ROOT, "LICENSE"), "utf8");
writeFileSync(join(STAGE, "LICENSE"), license);

// ---------------------------------------------------------------- 市场清单（社区条目格式）
const marketplace = {
  name: "jin10-market-marketplace",
  description: "金十行情：ZCode 输入框常驻实时行情芯片，附分时图、财经日历与快讯面板。",
  description_i18n: {
    en: "Jin10 market ticker for ZCode: a live chip in the composer plus intraday chart, economic calendar and flash news.",
    "zh-CN": "金十行情：ZCode 输入框常驻实时行情芯片，附分时图、财经日历与快讯面板。",
  },
  owner: { name: manifest.author?.name ?? "yong" },
  plugins: [
    {
      name: PLUGIN,
      componentTypes: ["skill", "mcp", "ui"],
      displayName: "金十行情",
      displayName_i18n: { en: "Jin10 Market", "zh-CN": "金十行情" },
      version,
      source: { source: "directory", path: `./plugins/${PLUGIN}` },
      description: manifest.description,
      description_i18n: manifest.description_i18n,
      category: "finance",
      author: manifest.author,
      publisherType: "community",
      keywords: ["金十", "行情", "黄金", "财经日历", "快讯", "market", "gold", "finance", "jin10"],
    },
  ],
};
writeFileSync(join(STAGE, "marketplace.json"), JSON.stringify(marketplace, null, 2) + "\n");

// ---------------------------------------------------------------- 打包
mkdirSync(OUT_DIR, { recursive: true });
const zipName = `${PLUGIN}-v${version}.zip`;
const zipPath = join(OUT_DIR, zipName);
rmSync(zipPath, { force: true });
execFileSync("zip", ["-r", "-X", "-q", zipPath, "LICENSE", "marketplace.json", "README.md", "docs", "plugins"], { cwd: STAGE });
rmSync(STAGE, { recursive: true, force: true });

// ---------------------------------------------------------------- 校验
const listed = execFileSync("unzip", ["-Z1", zipPath], { encoding: "utf8" }).trim().split("\n");
const required = ["LICENSE", "marketplace.json", "README.md", "docs/images/quotes.png", `plugins/${PLUGIN}/.zcode-plugin/plugin.json`, `plugins/${PLUGIN}/dist/server.mjs`, `plugins/${PLUGIN}/dist/extension-main.cjs`, `plugins/${PLUGIN}/view/market.html`, `plugins/${PLUGIN}/docs/images/quotes.png`];
const missing = required.filter((f) => !listed.includes(f));
if (missing.length) throw new Error(`发布包缺少文件: ${missing.join(", ")}`);
if (listed.some((f) => f.includes("node_modules") || f.includes("/dist/.stage"))) throw new Error("发布包混入了依赖或临时文件");

const size = (statSync(zipPath).size / 1024).toFixed(0);
console.log(`✓ 发布包 ${zipPath}  (${size}KB, ${listed.length} 个文件)`);
console.log(`  版本 ${version} · 结构 LICENSE + marketplace.json + README.md + plugins/${PLUGIN}/`);
