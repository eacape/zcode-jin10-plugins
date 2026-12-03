// 新浪行情字段解析测试：字段语义是这套代码最容易静默出错的地方，
// 错一个下标就会把「今天涨 2%」显示成「跌 0.01%」，而且不会报错。
import { parseHf, parseFx, parseRt } from "../src/sources/sina.mjs";

const pass = [], fail = [];
const ok = (name, cond, detail = "") => {
  (cond ? pass : fail).push(name);
  console.log(`${cond ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
};
const near = (a, b, eps = 0.02) => a != null && Math.abs(a - b) <= eps;

// hf_：真实抓包样本。昨收在 [7]，[3] 是今开（误用会把 +2.2% 显示成 -0.01%）
{
  const raw = "3739.70,3660.580,3739.70,3740.05,3740.23,3637.66,19:10:00,3660.58,3662.25,0,0,0,2026-12-03,伦敦金（现货黄金）";
  const q = parseHf(raw, { code: "XAUUSD", name: "现货黄金" });
  ok("hf_：现价取 [0]", near(q.price, 3739.7, 0.001), String(q.price));
  ok("hf_：昨收取 [7] 而非今开 [3]", near(q.change, 79.12, 0.05), `change=${q.change}`);
  ok("hf_：涨跌幅约 +2.16%", near(q.changePercent, 2.16, 0.05), `${q.changePercent}%`);
  ok("hf_：今开取 [3]", near(q.open, 3740.05, 0.001), String(q.open));
  ok("hf_：高低取 [4]/[5]", near(q.high, 3740.23, 0.001) && near(q.low, 3637.66, 0.001), `${q.high}/${q.low}`);
}
// hf_：下跌样本
{
  const raw = "85.620,,85.630,85.650,87.540,85.420,19:11:40,86.990,87.440,0,9,11,2026-12-03,纽约原油,0";
  const q = parseHf(raw, { code: "USOIL", name: "WTI原油" });
  ok("hf_ 下跌：涨跌为负", q.change < 0 && q.changePercent < 0, `${q.change} / ${q.changePercent}%`);
  ok("hf_ 下跌：幅度约 -1.6%", near(q.changePercent, -1.57, 0.05), `${q.changePercent}%`);
}
// fx_s：[5] 是昨收；[10] 是"点"（不可当价格差）；[11] 日元给百分数、其他给比率（不可通用）
{
  const cases = [
    ["19:15:42,1.298400,1.298700,1.301100,8300,1.301000,1.301800,1.294900,1.298400,英镑兑美元即期汇率,-0.210000,-0.002700,0.005304,,1.2,1.1,,2026-12-03", "GBPUSD", 1.2984, -0.2],
    ["19:15:42,160.400000,160.430000,160.820000,8300,160.840000,161.040000,160.210000,160.400000,美元兑日元即期汇率,-0.260000,-0.420000,0.00516,,163.9,152.1,,2026-12-03", "USDJPY", 160.4, -0.27],
    ["19:15:40,6.657300,6.657700,6.663200,103,6.663400,6.666400,6.656100,6.657300,离岸人民币（香港）,-0.090000,-0.005900,0.001546,,6.9,6.6,,2026-12-03", "USDCNH", 6.6573, -0.09],
  ];
  for (const [raw, code, price, pct] of cases) {
    const q = parseFx(raw, { code, name: code });
    ok(`fx_ ${code}：现价取 [8]`, near(q.price, price, 0.0001), String(q.price));
    ok(`fx_ ${code}：涨跌幅约 ${pct}%`, near(q.changePercent, pct, 0.03), `${q.changePercent}%`);
    ok(`fx_ ${code}：涨跌幅量级合理（|pct|<2）`, Math.abs(q.changePercent) < 2, `${q.changePercent}%`);
  }
}
// rt_（港股）：[3] 昨收、[7] 涨跌额、[8] 涨跌幅
{
  const raw = "HSI,恒生指数,22692.470,22663.350,22711.450,22432.690,22536.621,-126.730,-0.560,0.000,0.000,174247731.973,11007076035,0.000,0.000,28056.100,21915.880,2026/12/03,16:08:44";
  const q = parseRt(raw, { code: "HSI", name: "恒生指数" });
  ok("rt_ 恒指：现价取 [6]", near(q.price, 22536.621, 0.01), String(q.price));
  ok("rt_ 恒指：涨跌约 -126.73", near(q.change, -126.73, 0.01), String(q.change));
  ok("rt_ 恒指：涨跌幅约 -0.56%", near(q.changePercent, -0.56, 0.01), `${q.changePercent}%`);
}

// supportsCodes 必须按能力区分：外汇没有新浪分钟线，声明了 kline 会让
// 迷你走势/分时图回退到 jin10，每天偷偷烧掉 140+ 次额度
{
  const { SinaSource } = await import("../src/sources/sina.mjs");
  const s = new SinaSource();
  ok("sina：外汇行情声明支持", s.can("USDJPY", "quote"));
  ok("sina：外汇分钟线不声明支持", !s.can("USDJPY", "kline"));
  ok("sina：恒指分钟线不声明支持", !s.can("HSI", "kline"));
  ok("sina：贵金属分钟线声明支持", s.can("XAUUSD", "kline") && s.can("XAGUSD", "kline"));
  ok("sina：原油分钟线声明支持", s.can("USOIL", "kline") && s.can("UKOIL", "kline"));
}

// 腾讯源：A股/恒指/美指行情 + 分时/K线，让上证等指数不烧 jin10 额度
{
  const { TencentSource } = await import("../src/sources/tencent.mjs");
  const t = new TencentSource();
  ok("tencent：能力声明", t.can("000001", "quote") && t.can("000001", "kline") && !t.can("XAUUSD", "quote"));
  try {
    const q = await t.quote("000001");
    ok("tencent：上证行情", q.price > 2000 && Math.abs(q.changePercent) < 10, `${q.price} ${q.changePercent}%`);
    ok("tencent：上证涨跌幅量级合理", Math.abs(q.changePercent) < 3, `${q.changePercent}%`);
  } catch (e) { ok("tencent：上证行情", false, e.message); }
  try {
    const k = await t.kline("000001", 240);
    const bars = k.klines;
    const span = bars.length > 1 ? Math.round((bars[bars.length - 1].time - bars[0].time) / 60) : 0;
    ok("tencent：上证 5 分钟线 ≥240 根（可拼 4 时档）", bars.length >= 240, `${bars.length} 根 / 跨度 ${Math.round(span / 60 / 6.5)} 个交易日`);
  } catch (e) { ok("tencent：上证 5 分钟线", false, e.message); }
  try {
    const k = await t.kline("HSI", 60);
    // 测试传 count=60，腾讯按请求截取，返回 60 根即正确
    ok("tencent：恒指分时（当日，按请求条数返回）", k.klines.length > 0 && k.klines.length <= 60, `${k.klines.length} 根`);
  } catch (e) { ok("tencent：恒指分时", false, e.message); }
  try {
    await t.quote("XAUUSD");
    ok("tencent：不支持黄金（应抛错）", false, "竟然成功了");
  } catch { ok("tencent：不支持黄金（应抛错）", true); }
}

console.log(`\n${pass.length} passed, ${fail.length} failed`);
process.exit(fail.length ? 1 : 0);
