// jin10 上游 MCP 客户端与数据整理（MCP server 与扩展进程共用）
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export const JIN10_URL = "https://mcp.jin10.com/mcp";
export const DEFAULT_WATCHLIST = ["XAUUSD", "XAGUSD", "USOIL", "USDJPY", "USDCNH", "HSI"];

// 常用品种（添加自选时的候选）
export const CODES = [
  { code: "XAUUSD", name: "现货黄金" }, { code: "XAGUSD", name: "现货白银" },
  { code: "XPTUSD", name: "现货铂金" }, { code: "XPDUSD", name: "现货钯金" },
  { code: "USOIL", name: "WTI原油" }, { code: "UKOIL", name: "布伦特原油" },
  { code: "NGAS", name: "天然气" }, { code: "COPPER", name: "现货铜" },
  { code: "EURUSD", name: "欧元/美元" }, { code: "USDJPY", name: "美元/日元" },
  { code: "GBPUSD", name: "英镑/美元" }, { code: "USDCNH", name: "美元/人民币" },
  { code: "USDCHF", name: "美元/瑞郎" }, { code: "AUDUSD", name: "澳元/美元" },
  { code: "USDCAD", name: "美元/加元" }, { code: "NZDUSD", name: "纽元/美元" },
  { code: "USDHKD", name: "美元/港元" },
  { code: "000001", name: "上证指数" }, { code: "000300", name: "沪深300" },
  { code: "399001", name: "深证成指" }, { code: "399006", name: "创业板指" },
  { code: "HSI", name: "恒生指数" }, { code: "N225", name: "日经225" },
  { code: "DJI", name: "道琼斯" }, { code: "SPX", name: "标普500" }, { code: "NDX", name: "纳斯达克100" },
  { code: "FTSE", name: "富时100" }, { code: "GDAXI", name: "德国DAX30" },
  { code: "FCHI", name: "法国CAC40" }, { code: "KS11", name: "韩国KOSPI" },
  { code: "AXJO", name: "澳洲ASX200" }, { code: "BVSP", name: "巴西Bovespa" },
];

// 状态位用的短名
export const SHORT = {
  XAUUSD: "金", XAGUSD: "银", XPTUSD: "铂", XPDUSD: "钯", USOIL: "油", UKOIL: "布油",
  NGAS: "气", COPPER: "铜", USDJPY: "美日", USDCNH: "美CN", EURUSD: "欧美", GBPUSD: "镑美",
  AUDUSD: "澳美", USDCAD: "美加", USDCHF: "美瑞", NZDUSD: "纽美", USDHKD: "美港",
  HSI: "恒指", N225: "日经", DJI: "道指", SPX: "标普", NDX: "纳指", FTSE: "富时", GDAXI: "DAX",
  "000001": "上证", "000300": "沪深300", "399001": "深成", "399006": "创业板",
};

export function nameOf(code) {
  return CODES.find((c) => c.code === code)?.name ?? SHORT[code] ?? code;
}

// 面向用户的错误：friendly 标记让上层不再二次包装
const fail = (message) => Object.assign(new Error(message), { friendly: true });

// jin10 每日调用额度用尽的报错特征
export const isQuotaError = (msg) => /上限|额度|调用次数/.test(String(msg));

// ---------------------------------------------------------------
// 离线 mock 客户端：开发/测试用，不消耗 jin10 每日额度。
// 触发：环境变量 JIN10_MOCK=1，或 api_key 用特殊前缀：
//   sk-mock-quota…  → 所有调用返回「额度用尽」（测熔断与提示）
//   sk-mock-badkey… → 所有调用返回「Key 无效」（测错误提示）
//   其他 sk-mock…   → 返回确定性的假数据（测界面与分页）
// ---------------------------------------------------------------
function createMockClient(apiKey) {
  const mode = /quota/i.test(apiKey) ? "quota" : /badkey/i.test(apiKey) ? "badkey" : "ok";
  const seed = (s) => { let h = 7; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
  const price = (code) => { const h = seed(code); const base = 10 + (h % 3000); return Number((base + (h % 100) / 100).toFixed(base > 500 ? 2 : 3)); };
  const QUOTA = "MCP error -32000: 今日该工具调用次数已达上限，请明日再试";
  // 统一返回 rejected promise（与真实客户端的异步失败行为一致，调用方的 .catch 才能接住）
  const rej = (msg) => Promise.reject(fail(msg));
  const guard = () => { if (mode === "quota") return rej(QUOTA); if (mode === "badkey") return rej("连接 jin10 失败：API Key 无效"); };
  const now = () => Math.floor(Date.now() / 1000);
  const bj = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
  return {
    quote: (code) => { const g = guard(); if (g) return g; const p = price(code); const pct = Number((((seed(code + Math.floor(Date.now() / 6e4)) % 240) - 120) / 100).toFixed(2)); return Promise.resolve({ code, name: code, open: p, high: Number((p * 1.008).toFixed(4)), low: Number((p * 0.992).toFixed(4)), close: p, ups_price: (p * pct / 100).toFixed(2), ups_percent: pct.toFixed(2), volume: String(1000 + (seed(code) % 90000)), time: bj() }); },
    // jin10 语义：time 是终点，往前取 count 根，降序
    // 用带均值回归的随机游走生成走势，避免锯齿噪声
    kline: (code, count = 100, time) => {
      const g = guard(); if (g) return g;
      const end = time ?? now(); const base = price(code); const klines = [];
      let acc = 0;
      for (let i = 0; i < count; i++) {
        const t = end - i * 60;
        const r = (seed(t) % 1001) / 1000 - 0.5;
        acc = acc * 0.96 + r * base * 0.0021;
        const o = base + acc - r * base * 0.0007;
        const c = base + acc;
        const w = Math.abs(r) * base * 0.0012 + (seed(t + 5) % 40) / 1e4 * base;
        const high = Math.max(o, c) + w;
        const low = Math.min(o, c) - w * 0.8;
        const f = (v) => v.toFixed(base > 500 ? 2 : 3);
        klines.push({ time: t, open: f(o), high: f(high), low: f(low), close: f(c), volume: String(100 + (seed(t * 3) % 900)) });
      }
      return Promise.resolve({ code, name: code, klines });
    },
    calendar: () => { const g = guard(); if (g) return g; const events = []; for (let d = -2; d <= 4; d++) { for (let h = 0; h < 13; h++) { const dayStr = new Date(Date.now() + d * 864e5).toISOString().slice(0, 10); const hr = (h * 2 + 7) % 24; const t = `${dayStr} ${String(hr).padStart(2, "0")}:30`; const past = new Date(t.replace(" ", "T") + ":00+08:00").getTime() < Date.now(); const star = (seed(dayStr + h) % 5) + 1; events.push({ pub_time: t, title: `模拟数据 ${dayStr.slice(5)} ${h} 时 · 星级${star}`, star, actual: past ? String((seed(t) % 900) / 10) : null, consensus: String((seed(t + 1) % 500) / 10), previous: String((seed(t + 2) % 500) / 10), affect_txt: past ? (seed(t + 3) % 2 ? "利多" : "利空") : "未公布" }); } } return Promise.resolve(events); },
    flash: (cursor) => { const g = guard(); if (g) return g; const page = Number(cursor ?? 0); const items = []; const TOPICS = ["美国至12月6日当周初请失业金人数", "美联储官员发表讲话", "现货黄金短线走高 5 美元", "欧洲央行公布货币政策会议纪要", "OPEC+ 重申减产节奏", "纳斯达克中国金龙指数收涨"]; for (let i = 0; i < 20; i++) { const n = page * 20 + i; const imp = (seed(n) % 3) === 0; const body = TOPICS[seed(n + 11) % TOPICS.length]; items.push({ time: new Date(Date.now() - n * 9e5).toISOString(), content: imp ? `【${body}】${body}，市场反应温和。` : `${body}，稍后公布。`, url: "" }); } return Promise.resolve({ items, next_cursor: page < 4 ? String(page + 1) : null, has_more: page < 4 }); },
    searchFlash: (keyword) => { const g = guard(); if (g) return g; const items = []; for (let i = 0; i < 30; i++) items.push({ time: new Date(Date.now() - i * 12e5).toISOString(), content: `【模拟搜索】关于「${keyword}」的第 ${i + 1} 条快讯。`, url: "" }); return Promise.resolve({ items }); },
    reset: () => {},
    close: async () => {},
  };
}

// 创建 jin10 客户端：懒连接，失败后重置以便下次重试
export function createJin10({ apiKey, name = "jin10-market" }) {
  if (process.env.JIN10_MOCK === "1" || /^sk-mock/.test(apiKey ?? "")) return createMockClient(apiKey ?? "");
  let client = null;
  let connecting = null;

  async function get() {
    if (!apiKey) throw fail("未配置 jin10 API Key");
    if (client) return client;
    if (!connecting) {
      connecting = (async () => {
        const c = new Client({ name, version: "0.2.0" });
        await c.connect(
          new StreamableHTTPClientTransport(new URL(JIN10_URL), {
            requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
          }),
        );
        client = c;
        return c;
      })().catch((e) => {
        client = null;
        const m = String(e?.message ?? e);
        const why = /invalid api key/i.test(m) ? "API Key 无效"
          : /HTTP 40[13]/i.test(m) ? "API Key 无效或无权限"
          : /fetch failed|ENOTFOUND|ECONNREFUSED|timeout/i.test(m) ? "网络不可达"
          : m.length > 80 ? `${m.slice(0, 80)}…` : m;
        throw fail(`连接 jin10 失败：${why}`);
      });
    }
    try { const c = await connecting; connecting = null; return c; }
    catch (e) { connecting = null; throw e; }
  }

  async function raw(tool, args) {
    let result;
    try {
      result = await (await get()).callTool({ name: tool, arguments: args });
    } catch (e) {
      client = null; // 连接可能已失效，下次重连
      if (e.friendly) throw e;
      throw fail(`jin10 ${tool} 调用失败: ${e.message}`);
    }
    const text = result.content?.find((c) => c.type === "text")?.text ?? "";
    let res;
    try { res = JSON.parse(text); } catch { throw fail(`jin10 ${tool} 返回异常: ${text.slice(0, 120)}`); }
    if (res.status !== 200) throw fail(`jin10 ${tool} 上游错误: ${res.message || res.status}`);
    return res.data;
  }

  return {
    quote: (code) => raw("get_quote", { code }),
    // count 1-100，time 为起始秒级时间戳（从该时刻往后取）
    kline: (code, count = 100, time) => raw("get_kline", time ? { code, count, time } : { code, count }),
    calendar: () => raw("list_calendar", {}),
    flash: (cursor) => raw("list_flash", cursor ? { cursor } : {}),
    searchFlash: (keyword) => raw("search_flash", { keyword }),
    reset: () => { client = null; connecting = null; },
    close: async () => { const c = client; client = null; connecting = null; await c?.close().catch(() => {}); },
  };
}

const num = (v) => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
// 由原始字符串推断小数位
const decimals = (v) => {
  const s = String(v ?? "");
  const i = s.indexOf(".");
  return i < 0 ? 0 : s.length - i - 1;
};

export function compactQuote(q) {
  return {
    code: q.code, name: q.name,
    price: num(q.close), open: num(q.open), high: num(q.high), low: num(q.low),
    change: num(q.ups_price), changePercent: num(q.ups_percent), volume: num(q.volume),
    decimals: decimals(q.close), time: q.time,
  };
}

export function compactEvent(e) {
  return {
    time: e.pub_time, title: e.title, star: e.star ?? 0,
    actual: e.actual ?? null, consensus: e.consensus ?? null, previous: e.previous ?? null,
    impact: e.affect_txt ?? "",
  };
}

export function compactFlash(f) {
  return { time: f.time, content: f.content, url: f.url ?? "", important: /^\s*【/.test(f.content ?? "") };
}

// 价格格式化；digits 省略时按数值大小自适应
export function fmtPrice(v, digits) {
  if (v == null) return "--";
  const d = digits ?? (Math.abs(v) >= 1000 ? 2 : Math.abs(v) >= 10 ? 2 : 4);
  return v.toFixed(d);
}
