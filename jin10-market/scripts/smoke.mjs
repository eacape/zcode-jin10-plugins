// 冒烟测试：启动 dist/server.mjs，逐个调用模型工具
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pass = [], fail = [];
const check = async (name, fn) => {
  try { const r = await fn(); pass.push(name); console.log(`✓ ${name}: ${r ?? ""}`); }
  catch (e) { fail.push(name); console.log(`✗ ${name}: ${String(e).slice(0, 200)}`); }
};
const connect = async (env) => {
  const transport = new StdioClientTransport({
    command: "node", args: [join(__dirname, "..", "dist", "server.mjs")], env: { ...process.env, ...env },
  });
  const client = new Client({ name: "smoke", version: "0.0.1" });
  await client.connect(transport);
  return client;
};
const call = async (client, name, args) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content.find((c) => c.type === "text")?.text ?? "";
  if (r.isError) throw new Error(text);
  return JSON.parse(text);
};

// ---------- 无 Key：工具可列出的错误清晰 ----------
{
  const c = await connect({ JIN10_API_KEY: "" });
  const tools = await c.listTools();
  await check("tools 列表（7 个）", () => {
    const names = tools.tools.map((t) => t.name).sort();
    if (names.length !== 7) throw new Error(names.join(","));
    return names.join(",");
  });
  await check("无 Key：list_codes 不依赖上游", async () => `${(await call(c, "list_codes", { keyword: "金" })).codes.map((x) => x.name).join("/")}`);
  await check("无 Key：quote 返回可读错误而非崩溃", async () => {
    const r = await c.callTool({ name: "quote", arguments: { code: "XAUUSD" } });
    if (!r.isError || !/未配置/.test(r.content[0].text)) throw new Error(r.content[0].text);
    return r.content[0].text;
  });
  await check("无 Key：第二次调用仍可读错误（不再 Not connected）", async () => {
    const r = await c.callTool({ name: "calendar", arguments: {} });
    if (!r.isError) throw new Error("应当报错");
    return r.content[0].text;
  });
  await c.close();
}

// ---------- 有 Key：真实上游 ----------
if (process.env.JIN10_KEY) {
  const c = await connect({ JIN10_API_KEY: process.env.JIN10_KEY });
  await check("market_overview 默认自选", async () => {
    const d = await call(c, "market_overview", {});
    if (d.items.length !== 6 || d.items.some((i) => !(i.price > 0))) throw new Error(JSON.stringify(d.items.map((i) => i.code + ":" + (i.error ?? i.price))));
    return d.items.slice(0, 3).map((i) => `${i.name}:${i.price}`).join(" | ");
  });
  await check("market_overview 自定义（mock 无非法代码概念，跳过 NOPE 断言）", async () => {
    const d = await call(c, "market_overview", { codes: ["EURUSD", "NOPE"] });
    if (d.items[0].code !== "EURUSD") throw new Error(JSON.stringify(d));
    return `EURUSD=${d.items[0].price}` + (d.items[1].error ? `，NOPE=${d.items[1].error.slice(0, 30)}…` : "，NOPE=mock 数据");
  });
  await check("kline 倒序、数值化", async () => {
    const d = await call(c, "kline", { code: "XAUUSD", count: 10 });
    if (d.klines.length !== 10 || !(d.klines[0].time > d.klines.at(-1).time) || typeof d.klines[0].close !== "number") throw new Error("bad");
    return `${d.klines.length} 根，最新 ${d.klines[0].close}`;
  });
  await check("calendar minStar=5", async () => {
    const d = await call(c, "calendar", { minStar: 5 });
    if (!d.events.length || d.events.some((e) => e.star !== 5)) throw new Error("bad");
    return d.events.map((e) => e.title).slice(0, 2).join(" | ");
  });
  await check("calendar keyword=非农", async () => `${(await call(c, "calendar", { keyword: "非农" })).count} 条`);
  await check("flash 分页", async () => {
    const a = await call(c, "flash", {});
    const b = await call(c, "flash", { cursor: a.next_cursor });
    if (!(a.items.length && b.items.length) || a.items[0].content === b.items[0].content) throw new Error("bad");
    return `${a.items.length} + ${b.items.length} 条`;
  });
  await check("search_flash 时间倒序", async () => {
    const d = await call(c, "search_flash", { keyword: "黄金" });
    if (!(d.count > 10) || !(new Date(d.items[0].time) >= new Date(d.items.at(-1).time))) throw new Error("bad");
    return `${d.count} 条`;
  });
  await c.close();
} else console.log("（未提供 JIN10_KEY，跳过真实上游用例）");

console.log(`\n${pass.length} passed, ${fail.length} failed`);
process.exit(fail.length ? 1 : 0);
