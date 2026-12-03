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
// 按量级给合理小数位：股指 2 位、贵金属 2-3 位、汇率 4 位
const decimalsFor = (p) => (p >= 1000 ? 2 : p >= 10 ? 2 : 4);

// 新浪 hf_ 字段序（实测）：[0]现价,[3]昨结,[4]最高,[5]最低,[6]时间,[7]昨收,[12]日期,[13]名称
function parseHf(raw, meta) {
  const f = raw.split(",");
  const price = n(f[0]), high = n(f[4]), low = n(f[5]), prev = n(f[3]) ?? n(f[7]);
  if (price == null) return null;
  return normalizeQuote({
    code: meta.code, name: meta.name, price,
    open: prev ?? price, high: high ?? price, low: low ?? price,
    change: prev != null ? Number((price - prev).toFixed(4)) : null,
    changePercent: prev != null && prev !== 0 ? Number(((price - prev) / prev * 100).toFixed(2)) : null,
    volume: null, decimals: decimalsFor(price), time: `${f[12] ?? ""} ${f[6] ?? ""}`.trim(),
  });
}

// fx_s 字段序：时间,买价,卖价,昨收,?,中间价,最高,最低,现价,名称,...
function parseFx(raw, meta) {
  const f = raw.split(",");
  const price = n(f[8]), prev = n(f[3]);
  if (price == null) return null;
  return normalizeQuote({
    code: meta.code, name: meta.name, price,
    open: n(f[6]) ?? price, high: n(f[6]) ?? price, low: n(f[7]) ?? price,
    change: prev != null ? Number((price - prev).toFixed(4)) : null,
    changePercent: prev != null && prev !== 0 ? Number(((price - prev) / prev * 100).toFixed(2)) : null,
    volume: null, decimals: 4, time: `${f[17] ?? ""} ${f[0] ?? ""}`.trim(),
  });
}

// rt_ 字段序：代码,名称,今开,昨收,最高,最低,现价,涨跌额,涨跌%,...,日期,时间
function parseRt(raw, meta) {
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
  priority = 5;                       // 免费兜底，排在 jin10 之后
  capabilities = ["quote"];
  supportsCodes = (code) => code in MAP;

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
