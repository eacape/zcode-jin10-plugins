// 新浪财经免费行情源：无需 Key，覆盖贵金属/原油/外汇/港股指数。
// 只支持 quote（该源没有分钟 K 线与日历）；参考 daily_stock_analysis 的适配器模式，
// 每个源只声明自己真实具备的能力，管理器按能力路由。
import { SourceBase, normalizeQuote, SourceError } from "./base.mjs";

// jin10 品种代码 → 新浪代码（含返回字段类型）
const MAP = {
  XAUUSD: { code: "XAUUSD", sina: "hf_XAU", name: "现货黄金", kind: "hf" },
  XAGUSD: { code: "XAGUSD", sina: "hf_XAG", name: "现货白银", kind: "hf" },
  USOIL: { code: "USOIL", sina: "hf_CL", name: "WTI原油", kind: "hf" },
  UKOIL: { code: "UKOIL", sina: "hf_OIL", name: "布伦特原油", kind: "hf" },
  NGAS: { code: "NGAS", sina: "hf_NG", name: "天然气", kind: "hf" },
  XPTUSD: { code: "XPTUSD", sina: "hf_XPT", name: "现货铂金", kind: "hf" },
  USDJPY: { code: "USDJPY", sina: "fx_susdjpy", name: "美元/日元", kind: "fx" },
  USDCNH: { code: "USDCNH", sina: "fx_susdcnh", name: "美元/人民币", kind: "fx" },
  EURUSD: { code: "EURUSD", sina: "fx_seurusd", name: "欧元/美元", kind: "fx" },
  GBPUSD: { code: "GBPUSD", sina: "fx_sgbpusd", name: "英镑/美元", kind: "fx" },
  AUDUSD: { code: "AUDUSD", sina: "fx_saudusd", name: "澳元/美元", kind: "fx" },
  USDCAD: { code: "USDCAD", sina: "fx_susdcad", name: "美元/加元", kind: "fx" },
  USDCHF: { code: "USDCHF", sina: "fx_suschf", name: "美元/瑞郎", kind: "fx" },
  NZDUSD: { code: "NZDUSD", sina: "fx_snzdusd", name: "纽元/美元", kind: "fx" },
  USDHKD: { code: "USDHKD", sina: "fx_susdhkd", name: "美元/港元", kind: "fx" },
  HSI: { code: "HSI", sina: "rt_hkHSI", name: "恒生指数", kind: "rt" },
};

const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : null; };

// 分钟线用的期货/外汇代号（hq 代码去掉前缀）
const MIN_SYMBOL = {
  XAUUSD: "XAU", XAGUSD: "XAG", USOIL: "CL", UKOIL: "OIL",
  XPTUSD: "XPT", NGAS: "NG", HSI: null,           // 港股指数走另一接口，暂不支持
};
// 按量级给合理小数位：股指 2 位、贵金属 2-3 位、汇率 4 位
const decimalsFor = (p) => (p >= 1000 ? 2 : p >= 10 ? 2 : 4);

// 新浪 hf_ 字段序（实测多次核对）：
//   [0]现价 [1]昨收 [2]现价 [3]今开 [4]最高 [5]最低 [6]时间 [7]昨收 [8]昨结 [12]日期 [13]名称
// 注意：涨跌必须用 [7] 昨收算。[3] 是今日开盘价，误用它会把"今天涨了 2%"显示成"跌 0.01%"。
export function parseHf(raw, meta) {
  const f = raw.split(",");
  const price = n(f[0]), high = n(f[4]), low = n(f[5]);
  const open = n(f[3]), prev = n(f[7]) ?? n(f[1]);
  if (price == null) return null;
  return normalizeQuote({
    code: meta.code, name: meta.name, price,
    open: open ?? prev ?? price, high: high ?? price, low: low ?? price,
    change: prev != null ? Number((price - prev).toFixed(4)) : null,
    changePercent: prev != null && prev !== 0 ? Number(((price - prev) / prev * 100).toFixed(2)) : null,
    volume: null, decimals: decimalsFor(price), time: `${f[12] ?? ""} ${f[6] ?? ""}`.trim(),
  });
}

// fx_s 字段序（实测）：[0]时间 [5]昨收 [6]最高 [7]最低 [8]现价 [9]名称 [10]涨跌"点" [11]涨跌幅(小数) [17]日期
// 坑：[10] 的单位是"点"不是价格差（GBPUSD 给 -0.21 实际只跌 0.0026）；
// [11] 大多数品种是小数比率，但日元给的是百分数（-0.42）。
// 只有 [5] 昨收在所有品种上都稳定，涨跌一律用它算。
export function parseFx(raw, meta) {
  const f = raw.split(",");
  const price = n(f[8]), prev = n(f[5]);
  if (price == null) return null;
  return normalizeQuote({
    code: meta.code, name: meta.name, price,
    open: prev ?? price, high: n(f[6]) ?? price, low: n(f[7]) ?? price,
    change: prev != null ? Number((price - prev).toFixed(4)) : null,
    changePercent: prev != null && prev !== 0 ? Number(((price - prev) / prev * 100).toFixed(2)) : null,
    volume: null, decimals: 4, time: `${f[17] ?? ""} ${f[0] ?? ""}`.trim(),
  });
}

// rt_ 字段序：代码,名称,今开,昨收,最高,最低,现价,涨跌额,涨跌%,...,日期,时间
export function parseRt(raw, meta) {
  const f = raw.split(",");
  const price = n(f[6]), prev = n(f[3]);
  if (price == null) return null;
  return normalizeQuote({
    code: meta.code, name: meta.name, price,
    open: n(f[2]) ?? price, high: n(f[4]) ?? price, low: n(f[5]) ?? price,
    change: n(f[7]), changePercent: n(f[8]),
    volume: null, decimals: 2, time: `${(f[17] ?? "").replace(/\//g, "-")} ${f[18] ?? ""}`.trim(),
  });
}

export class SinaSource extends SourceBase {
  name = "sina";
  priority = 1;                       // 免费源优先：行情与分钟线不消耗 jin10 额度
  capabilities = ["quote", "kline"];
  // 行情看 MAP；K 线还要看 MIN_SYMBOL（外汇/恒指没有新浪分钟线，不能声明支持）
  supportsCodes = (code, method) =>
    code in MAP && (method !== "kline" || !!MIN_SYMBOL[code]);
  // 新浪这个接口不吃时间游标，一次只给当日最近 count 根。
  // 标出来让上层一次要够，而不是按 100 根翻页（翻页会拿到重复数据）。
  klineTimeCursor = false;

  // 当日分钟线：新浪返回 [时间, 现价, 0, 0, 均价, 完整时间戳]
  // 没有 OHLC，统一用现价填开高低收（走势线够用，K 线级细节不可得）
  async kline(code, count = 100, _time) {
    const sym = MIN_SYMBOL[code];
    if (!sym) throw new SourceError(`新浪分钟线不支持 ${code}`, "unsupported");
    const url = `https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_${sym}=/GlobalFuturesService.getGlobalFuturesMinLine?symbol=${sym}`;
    const res = await fetch(url, { headers: { Referer: "https://finance.sina.com.cn" } })
      .catch((e) => { throw new SourceError(`新浪分钟线请求失败: ${e.message}`, "network"); });
    if (!res.ok) throw new SourceError(`新浪分钟线 HTTP ${res.status}`, "http");
    const text = await res.text();
    const m = text.match(/=\((\{[\s\S]*\})\)/);
    if (!m) throw new SourceError(`新浪 ${code} 分钟线格式异常`, "parse");
    let body;
    try { body = JSON.parse(m[1]); } catch { throw new SourceError(`新浪 ${code} 分钟线 JSON 解析失败`, "parse"); }
    const rows = body.minLine_1d ?? [];
    if (!rows.length) throw new SourceError(`新浪 ${code} 无分钟线`, "empty");
    // 跳过首行（表头格式），其余为 [HH:mm, price, ...]
    const bars = [];
    for (const r of rows) {
      if (!Array.isArray(r) || r.length < 2) continue;
      const stamp = r[r.length - 1];
      const ts = typeof stamp === "string" && stamp.length > 10 ? Math.floor(new Date(stamp.replace(" ", "T") + "+08:00").getTime() / 1000) : null;
      const price = n(r[1]);
      if (ts == null || price == null) continue;
      bars.push({ time: ts, open: price, high: price, low: price, close: price, volume: 0 });
    }
    // 升序（新浪给的是升序，稳妥起见再排一次）+ 取最近 count 根
    bars.sort((a, b) => a.time - b.time);
    return { code, name: MAP[code]?.name ?? code, klines: bars.slice(-count) };
  }

  async quote(code) {
    const meta = MAP[code];
    if (!meta) throw new SourceError(`新浪源不支持 ${code}`, "unsupported");
    const res = await fetch(`https://hq.sinajs.cn/list=${meta.sina}`, {
      headers: { Referer: "https://finance.sina.com.cn" },
    }).catch((e) => { throw new SourceError(`新浪请求失败: ${e.message}`, "network"); });
    if (!res.ok) throw new SourceError(`新浪 HTTP ${res.status}`, "http");
    const buf = await res.arrayBuffer();
    const text = new TextDecoder("gbk").decode(buf);   // 新浪返回 GBK
    const m = text.match(/="([^"]*)"/);
    if (!m || !m[1]) throw new SourceError(`新浪无 ${code} 数据`, "empty");
    const q = meta.kind === "hf" ? parseHf(m[1], meta) : meta.kind === "fx" ? parseFx(m[1], meta) : parseRt(m[1], meta);
    if (!q) throw new SourceError(`新浪 ${code} 数据解析失败`, "parse");
    return q;
  }
}
