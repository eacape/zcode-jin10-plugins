// 腾讯行情源：覆盖 A 股指数、恒指与美股指数（新浪没有这些指数；腾讯分时/K线接口免费稳定）
// - 行情：qt.gtimg.cn（GBK，~ 分隔，字段序按实测）
// - 分时：web.ifzq.gtimg.cn/appstock/app/minute/query（"HHMM 价格 成交量 额"，当日全部）
// - K 线：ifzq.gtimg.cn/appstock/app/kline/mkline（5 分钟线，320 根 ≈ 11 个交易日）
//   注意：mkline 只对 A 股代码有效；恒指/美指只有当日分时，2/4 时档凑不齐也不回退 jin10
import { SourceBase, normalizeQuote, SourceError } from "./base.mjs";

// 插件代码 → 腾讯代码（分时/K线用）；行情部分另有 s_ 简版
const TENCENT = {
  "000001": "sh000001", "000300": "sh000300",
  "399001": "sz399001", "399006": "sz399006",
  HSI: "hkHSI", DJI: "usDJI", SPX: "usINX", NDX: "usNDX",
};

// qt.gtimg 字段序（实测，美股/港股/A股一致）：[1]名称 [3]现价 [4]昨收 [5]今开 [6]成交量 [30]时间 [31]涨跌额 [32]涨跌% [33]最高 [34]最低
function parseQt(raw, code) {
  const m = /="(.*)"/.exec(raw);
  if (!m) return null;
  const f = m[1].split("~");
  const price = Number(f[3]);
  if (!Number.isFinite(price) || price <= 0) return null;
  const prev = Number(f[4]);
  const name = f[1];
  return normalizeQuote({
    code, name,
    price,
    open: Number(f[5]) || price,
    high: Number(f[33]) || price,
    low: Number(f[34]) || price,
    change: Number(f[31]) || (Number.isFinite(prev) ? Number((price - prev).toFixed(4)) : null),
    changePercent: Number(f[32]) || (Number.isFinite(prev) && prev ? Number(((price - prev) / prev * 100).toFixed(2)) : null),
    volume: Number(f[6]) || null,
    decimals: price >= 1000 ? 2 : price >= 10 ? 2 : 4,
    time: f[30] ?? "",
  });
}

// 分时行 "0930 3657.99 3744124 6233609466.50" → { time, price, volume }
function parseMinRow(row, day) {
  const parts = row.trim().split(/\s+/);
  if (parts.length < 2) return null;
  const hhmm = parts[0], price = Number(parts[1]);
  if (!/^\d{4}$/.test(hhmm) || !Number.isFinite(price)) return null;
  const time = day ? Math.floor(new Date(`${day}T${hhmm.slice(0, 2)}:${hhmm.slice(2)}:00+08:00`).getTime() / 1000) : null;
  if (time == null || Number.isNaN(time)) return null;
  return { time, price, volume: Number(parts[2]) || 0 };
}

export class TencentSource extends SourceBase {
  name = "tencent";
  priority = 2;                       // 新浪(1)之后、jin10(9)之前：A股/恒指/美指的免费行情与分时
  capabilities = ["quote", "kline"];
  supportsCodes = (code) => code in TENCENT;
  // 只有 A 股有 5 分钟 K 线可以拼 2/4 时档；恒指/美指只有当日分时
  klineTimeCursor = false;

  async #qt(codes) {
    const res = await fetch(`https://qt.gtimg.cn/q=${codes.join(",")}`)
      .catch((e) => { throw new SourceError(`腾讯行情请求失败: ${e.message}`, "network"); });
    if (!res.ok) throw new SourceError(`腾讯行情 HTTP ${res.status}`, "http");
    const buf = await res.arrayBuffer();
    const text = new TextDecoder("gbk").decode(buf);
    const out = {};
    for (const line of text.split(";")) {
      const codeMatch = /v_(\w+)=/.exec(line);
      if (!codeMatch) continue;
      const raw = line.trim();
      if (raw.includes("none_match")) continue;
      const tencentCode = codeMatch[1];
      const pluginCode = Object.entries(TENCENT).find(([, t]) => t.toLowerCase() === tencentCode.toLowerCase())?.[0];
      if (pluginCode) {
        const q = parseQt(raw, pluginCode);
        if (q) out[pluginCode] = q;
      }
    }
    return out;
  }

  async quote(code) {
    const t = TENCENT[code];
    if (!t) throw new SourceError(`腾讯源不支持 ${code}`, "unsupported");
    const qs = await this.#qt([t]);
    if (!qs[code]) throw new SourceError(`腾讯无 ${code} 数据`, "empty");
    return qs[code];
  }

  async kline(code, count = 100) {
    const t = TENCENT[code];
    if (!t) throw new SourceError(`腾讯源不支持 ${code}`, "unsupported");
    // 当日分时：全部品种都有（美股盘中才有数据）
    const res = await fetch(`https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=${t}`)
      .catch((e) => { throw new SourceError(`腾讯分时请求失败: ${e.message}`, "network"); });
    if (!res.ok) throw new SourceError(`腾讯分时 HTTP ${res.status}`, "http");
    const body = await res.json().catch(() => { throw new SourceError(`腾讯分时 JSON 解析失败`, "parse"); });
    const node = body?.data?.[t];
    const rows = node?.data?.data ?? [];
    if (!rows.length) throw new SourceError(`腾讯无 ${code} 分时`, "empty");

    // date 字段是 YYYYMMDD（A股）或空（盘中美股）；兼容两种再兜底 qt[30]
    let day = node.data.date ?? "";
    if (/^\d{8}$/.test(day)) day = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`;
    else day = day.replaceAll("/", "-") || node.qt?.[t]?.[30]?.slice(0, 10).replaceAll("/", "-") || "";
    const bars = rows.map((r) => {
      const p = parseMinRow(r, day);
      return p ? { time: p.time, open: p.price, high: p.price, low: p.price, close: p.price, volume: p.volume } : null;
    }).filter(Boolean).sort((a, b) => a.time - b.time);

    // A 股：用 5 分钟 K 线补更早的数据（320 根 ≈ 11 个交易日，足够 4 时档）
    if (/^(sh|sz)/.test(t)) {
      const kres = await fetch(`https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=${t},m5,,320,1`)
        .catch(() => null);
      if (kres?.ok) {
        const kbody = await kres.json().catch(() => null);
        const m5 = kbody?.data?.[t]?.m5 ?? [];
        for (const k of m5) {
          const ts = Math.floor(new Date(`${String(k[0]).replace(/(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/, "$1-$2-$3T$4:$5:00+08:00")}`).getTime() / 1000);
          if (Number.isFinite(ts)) bars.push({ time: ts, open: +k[1], close: +k[2], high: +k[3], low: +k[4], volume: +k[5] || 0 });
        }
        bars.sort((a, b) => a.time - b.time);
        // 5 分钟线与当日分时重叠时段去重（保留分时精度）
        const seen = new Set();
        for (const b of bars) if (seen.has(b.time)) b.dup = true;
        const deduped = bars.filter((b) => !b.dup);
        return { code, name: node.qt?.[t]?.[1] ?? code, klines: deduped.slice(-count) };
      }
    }
    return { code, name: node.qt?.[t]?.[1] ?? code, klines: bars.slice(-count) };
  }
}
