// 扩展核心：行情缓存、状态位文案与视图工具。与宿主解耦，便于测试
import {
  compactEvent, compactFlash, fmtPrice,
  CODES, DEFAULT_WATCHLIST, SHORT, nameOf, isQuotaError,
} from "../shared/jin10.mjs";
import { SourceManager } from "../sources/manager.mjs";

export const STATE_URI = "ui://jin10-market/state";
// 频率策略（省额度）：行情走免费源高频；日历一天一次；快讯半小时一次
const CALENDAR_TTL = 12 * 3600_000;   // 日历每天更新一次（到期后下次 tick 拉取）
const FLASH_TTL = 30 * 60_000;        // 快讯每半小时一次
const CHART_TTL = 30_000;             // 分时图 30 秒
const SPARK_TTL = 10 * 60_000;        // 迷你走势 10 分钟（本地由行情拼，不额外请求）
const CHIPS_TTL = 60_000;             // 免费源无额度压力，1 分钟
const MAX_WATCH = 12;
export const RANGES = [60, 120, 240];

// 北京时间 0 点的毫秒数（jin10 的每日额度按它重置）
export function nextBjMidnight(now = Date.now()) {
  return Math.floor((now + 8 * 3600e3) / 86400e3) * 86400e3 - 8 * 3600e3 + 86400e3;
}

export function parseCodes(s) {
  const list = Array.isArray(s) ? s : String(s ?? "").split(/[\s,，]+/);
  return [...new Set(list.map((c) => String(c).trim().toUpperCase()).filter(Boolean))].slice(0, MAX_WATCH);
}
export function clampRefresh(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 10 && n <= 600 ? Math.round(n) : 30;
}

// 北京时间的 "YYYY-MM-DD HH:mm" / "YYYY-MM-DD"
export function bjStamp(ms = Date.now()) {
  return new Date(ms + 8 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
}
const bjDay = (ms = Date.now()) => bjStamp(ms).slice(0, 10);

const arrow = (v) => (v > 0 ? "▲" : v < 0 ? "▼" : "•");
export const fmtPct = (v) => (v == null ? "--" : `${Math.abs(v).toFixed(2)}%`);
const CAP_NAMES = { quote: "行情", kline: "分时", calendar: "日历", flash: "快讯", searchFlash: "快讯搜索" };
const capName = (c) => CAP_NAMES[c] ?? c;

export function chipText(q) {
  return `${SHORT[q.code] ?? q.code} ${fmtPrice(q.price, q.decimals)} ${arrow(q.changePercent)}${fmtPct(q.changePercent)}`;
}

// 悬停摘要：状态位品种在前并带日内高低，其余自选一行
export function summaryTooltip(quotes, chipCode) {
  const chip = quotes.get(chipCode);
  const head = chip
    ? `${chip.name} ${fmtPrice(chip.price, chip.decimals)} ${arrow(chip.changePercent)}${fmtPct(chip.changePercent)} 高${fmtPrice(chip.high, chip.decimals)} 低${fmtPrice(chip.low, chip.decimals)}`
    : "";
  const rest = [...quotes.values()].filter((q) => q.code !== chipCode)
    .map((q) => `${SHORT[q.code] ?? q.code} ${fmtPrice(q.price, Math.min(q.decimals, 4))} ${arrow(q.changePercent)}${fmtPct(q.changePercent)}`);
  return [head, ...rest].filter(Boolean).join(" · ").slice(0, 200);
}

// 今日剩余的高星数据条数，用作导航角标
export function bigEventsLeft(events, star = 4, now = Date.now()) {
  const stamp = bjStamp(now);
  const day = stamp.slice(0, 10);
  return events.filter((e) => (e.star || 0) >= star && e.time > stamp && e.time.slice(0, 10) === day).length;
}

const noop = () => {};

export function createCore(deps) {
  const settingsGet = deps.settingsGet;
  const settingsSet = deps.settingsSet ?? (async () => { throw new Error("当前宿主不支持写入设置"); });
  const log = deps.log ?? noop;
  const listeners = new Set();
  const settings = { api_key: "", watchlist: [...DEFAULT_WATCHLIST], chip: "XAUUSD", refresh_sec: 30 };
  let sources = new SourceManager({ apiKey: "" });
  const st = {
    quotes: new Map(), quotesAt: 0, error: "",
    calendar: [], calendarAt: 0,
    flash: [], flashAt: 0, flashCursor: null, hasMore: false,
    chart: new Map(), sparks: new Map(),
  };
  let active = false;        // 是否有打开的视图，决定要不要拉快讯与走势
  let timer = null, busy = false, stopped = false;
  let lastChip = "", lastNav = "", lastBadge = undefined;
  // 额度熔断按能力记：jin10 的额度按工具计，quote 用尽时 calendar/flash 往往还能用
  let quota = { hit: false, until: 0, caps: [] };
  const quotaActive = () => quota.hit && Date.now() < quota.until;
  const quotaBlocked = (cap) => quotaActive() && quota.caps.includes(cap);

  function markQuota(msg, cap = "quote") {
    const caps = [...new Set([...quota.caps, cap])];
    quota = { hit: true, until: nextBjMidnight(), caps };
    st.error = String(msg).startsWith("MCP error")
      ? `今日 jin10 的 ${caps.map(capName).join(" / ")} 额度已用尽，明天 0 点（北京时间）自动恢复；也可在金十开放平台升级额度`
      : String(msg);
    log("quota exhausted:", caps.join(","), "until", new Date(quota.until).toISOString());
    emit();
  }

  // 把当前状态投影成插槽补丁；每次刷新都通知监听者（视图据此重新拉数据）
  function emit() {
    const chipQ = st.quotes.get(settings.chip);
    let text, tooltip;
    if (quotaActive() && !chipQ) {
      text = "行情 今日额度已用完"; tooltip = (st.error || "明日 0 点自动恢复").slice(0, 200);
    } else if (!chipQ) {
      text = "行情 暂不可用"; tooltip = (st.error || "正在获取行情").slice(0, 200);
    } else {
      text = chipText(chipQ); tooltip = summaryTooltip(st.quotes, settings.chip);
    }
    const patch = {};
    if (text !== lastChip) { lastChip = text; patch.chip = { text, tooltip }; }
    const badge = bigEventsLeft(st.calendar) || null;
    const navTooltip = chipQ ? summaryTooltip(st.quotes, settings.chip) : "金十行情";
    if (navTooltip !== lastNav || badge !== lastBadge) {
      lastNav = navTooltip; lastBadge = badge; patch.nav = { tooltip: navTooltip, badge };
    }
    for (const fn of listeners) fn(patch);
  }

  function applyValues(v = {}) {
    const key = typeof v.api_key === "string" ? v.api_key.trim() : "";
    const next = {
      api_key: key,
      watchlist: parseCodes(v.watchlist).length ? parseCodes(v.watchlist) : [...DEFAULT_WATCHLIST],
      chip: typeof v.chip === "string" && v.chip.trim() ? v.chip.trim().toUpperCase() : "XAUUSD",
      refresh_sec: clampRefresh(v.refresh_sec),
    };
    if (key !== settings.api_key) {
      sources = new SourceManager({ apiKey: key, onQuota: (name, cap, msg) => markQuota(msg, cap) });
      quota = { hit: false, until: 0, caps: [] };   // 换 Key 后熔断重置（mock key 不受额度限制）
      st.quotes.clear(); st.quotesAt = 0; st.error = ""; st.calendar = []; st.calendarAt = 0;
      st.flash = []; st.flashAt = 0; st.chart.clear(); st.sparks.clear();
    } else if (next.watchlist.join() !== settings.watchlist.join()) {
      st.sparks.clear();
    }
    Object.assign(settings, next);
  }

  async function loadSettings() {
    try { applyValues((await settingsGet())?.values); }
    catch (e) { log("settings.get failed", e); }
  }

  function schedule() {
    clearTimeout(timer);
    if (stopped) return;
    // 熔断只作用于 jin10（由 SourceManager 内部禁用），免费源照常刷新
    timer = setTimeout(tick, settings.refresh_sec * 1000); timer.unref?.();
  }

  // 一次刷新：芯片品种高频；其余自选 5 分钟一次；日历/快讯/走势按各自 TTL
  async function tick() {
    if (busy || stopped) return schedule();
    busy = true;
    try {
      await refreshQuotes();
      if (active) {
        if (Date.now() - st.flashAt > FLASH_TTL) await refreshFlash().catch(noop);
      }
      if (Date.now() - st.calendarAt > CALENDAR_TTL) await refreshCalendar().catch(noop);
      if (active) await ensureSparks().catch(noop);
    } catch (e) {
      if (isQuotaError(e.message)) markQuota(e.message, "quote");
      else { st.error = e.message; emit(); }
    } finally { busy = false; }
    schedule();
  }

  // 芯片品种：每次 tick 都刷新（用户眼睛盯着的价格）
  // 其余自选：距上次成功超过 CHIPS_TTL 才刷新（省额度）
  async function refreshQuotes() {
    const all = settings.watchlist.includes(settings.chip) ? settings.watchlist : [...settings.watchlist, settings.chip];
    const stale = all.filter((code) => {
      if (code === settings.chip) return true;
      const q = st.quotes.get(code);
      return !q || Date.now() - q.at > CHIPS_TTL;
    });
    if (!stale.length) { emit(); return; }
    // jin10 熔断时 SourceManager 会自动跳过它，新浪接手，因此这里不做整体短路
    const rows = await Promise.all(stale.map((code) =>
      sources.quote(code).then(({ result, source }) => ({ ...result, at: Date.now(), source }))
        .catch((e) => ({ code, error: e.message }))));
    let first = "";
    for (const r of rows) {
      if (r.error) {
        first ||= r.error;
        if (isQuotaError(r.error)) markQuota(r.error, "quote");
        st.quotes.delete(r.code);
      } else { st.quotes.set(r.code, r); st.quoteSource = r.source; }
    }
    // 熔断期间保留额度提示，别被「本轮无错误」覆盖掉
    st.error = quotaActive() ? st.error : first;
    st.quotesAt = Date.now();
    emit();
  }

  async function refreshCalendar() {
    // 日历只有 jin10 提供：该能力额度用尽时直接留空（视图显示额度提示），不再发请求
    if (quotaBlocked("calendar")) { st.calendarAt = Date.now(); return; }
    const { result: rows } = await sources.calendar().catch((e) => {
      if (e.code === "quota") markQuota(e.message, "calendar");
      else noteError("calendar", e);
      return { result: [] };
    });
    st.calendar = rows ?? []; st.calendarAt = Date.now();
    emit();
  }

  // 把上游错误翻译成熔断标记（额度类）或普通日志
  // 非额度错误不写进 st.error：单品种缺数据（如恒指没有免费分钟线）不该污染整块面板
  function noteError(where, e) {
    if (isQuotaError(e.message)) { markQuota(e.message, where); return; }
    log(`${where}: ${e.message}`);
  }

  async function refreshFlash(more = false) {
    const cursor = more ? st.flashCursor : null;
    let data, src;
    try { ({ result: data, source: src } = await sources.flash(cursor)); }
    catch (e) { noteError("flash", e); return; }
    st.flashSource = src;
    const items = data.items ?? [];
    const seen = new Set(st.flash.map((f) => f.time + f.content));
    if (!more) { st.flash = []; seen.clear(); }
    for (const f of items) if (!seen.has(f.time + f.content)) { st.flash.push(f); seen.add(f.time + f.content); }
    st.flash.sort((a, b) => new Date(b.time) - new Date(a.time));
    st.flashCursor = data.next_cursor ?? null;
    st.hasMore = !!data.has_more; st.flashAt = Date.now();
  }

  // 取分时数据。两种源：
  //  - jin10：time 是终点，按 100 根翻页往前拼
  //  - 新浪：接口不吃游标，一次给当日最近 N 根，必须一次要够（翻页只会拿到重复数据）
  async function ensureChart(code, minutes) {
    const hit = st.chart.get(code);
    // 缓存的条数够用就复用，不因为切换 1时/2时/4时 重新请求
    if (hit && Date.now() - hit.at < CHART_TTL && (hit.bars?.length ?? 0) >= minutes) return hit;

    const bars = new Map();
    let timeCursor = true;
    const take = (list) => {
      for (const b of list) bars.set(b.time, { t: b.time, o: +b.open, h: +b.high, l: +b.low, c: +b.close, v: +b.volume });
    };

    // 先尝试一次要够 minutes 根；源不支持游标时这就是全部
    let cursor = Math.floor(Date.now() / 1000);
    let first;
    try { first = await sources.kline(code, minutes, cursor); }
    catch (e) { noteError("chart", e); }
    if (first) {
      timeCursor = first.timeCursor !== false;
      take(first.result.klines ?? []);
    }

    // 支持游标的源：继续按 100 根往前翻，直到够数或没有更早数据
    if (timeCursor && bars.size < minutes) {
      for (let p = 1; p <= Math.ceil(minutes / 100); p++) {
        const oldest = Math.min(...[...bars.keys()]);
        cursor = oldest - 60;
        let k;
        try { k = (await sources.kline(code, 100, cursor)).result; }
        catch (e) { noteError("chart", e); break; }
        const list = k.klines ?? [];
        if (!list.length) break;
        const before = bars.size;
        take(list);
        const newOldest = Math.min(...list.map((b) => b.time));
        if (bars.size === before || newOldest >= cursor) break;   // 没有更早数据了
      }
    }

    if (!bars.size) return st.chart.get(code) ?? { bars: [], pages: 0, at: 0 };
    const entry = { bars: [...bars.values()].sort((a, b) => a.t - b.t), at: Date.now() };
    st.chart.set(code, entry);
    return entry;
  }

  async function ensureSparks() {
    await Promise.all(settings.watchlist.map(async (code) => {
      // 没有免费 K 线源的品种（如美元/日元）直接跳过：迷你走势是装饰，不值得烧 jin10 额度
      if (!sources.hasFreeKline(code)) return;
      const hit = st.sparks.get(code);
      if (hit && Date.now() - hit.at < SPARK_TTL) return;
      const chart = st.chart.get(code);
      if (chart && Date.now() - chart.at < SPARK_TTL) { st.sparks.set(code, { closes: chart.bars.slice(-60).map((b) => b.c), at: chart.at }); return; }
      const k = await sources.kline(code, 60).then((r) => r.result).catch((e) => { noteError("spark", e); return null; });
      if (k) st.sparks.set(code, { closes: (k.klines ?? []).map((b) => +b.close).filter(Number.isFinite).reverse(), at: Date.now() });
    }));
  }

  const hasKey = () => !!settings.api_key;
  // 与 userConfig 同形的完整值
  const fullValues = () => ({ api_key: settings.api_key, watchlist: settings.watchlist.join(","), chip: settings.chip, refresh_sec: settings.refresh_sec });
  const publicSettings = () => {
    const k = settings.api_key;
    return {
      has_key: !!k, key_hint: k ? (k.length > 8 ? `${k.slice(0, 5)}…${k.slice(-4)}` : "••••") : "",
      watchlist: settings.watchlist, chip: settings.chip, refresh_sec: settings.refresh_sec, codes: CODES,
    };
  };

  // 视图通过 window.zcode.callTool 调用的工具
  const tools = {
    // A 形态专用：一次返回时间轴所需的全部数据（价格 + 今日数据 + 快讯）
    timeline: {
      description: "时间轴聚合数据：当前品种报价曲线、今日财经数据、最近快讯",
      inputSchema: { type: "object", properties: { code: { type: "string" } } },
      async run(input = {}) {
        const code = input.code && settings.watchlist.includes(input.code) ? input.code : settings.chip;
        // 日历：一天一次，过期则拉
        if (Date.now() - st.calendarAt > CALENDAR_TTL) await refreshCalendar().catch(noop);
        // 快讯：半小时一次
        if (Date.now() - st.flashAt > FLASH_TTL) await refreshFlash().catch(noop);
        const q = st.quotes.get(code) ?? null;
        // 分时：优先用已缓存的分时数据当走势线
        let spark = st.sparks.get(code)?.closes ?? null;
        if ((!spark || !spark.length) && q) {
          await ensureChart(code, 60).catch(noop);
          spark = st.chart.get(code)?.bars.slice(-60).map((b) => b.c) ?? null;
        }
        const today = bjStamp().slice(0, 10);
        const events = st.calendar
          .filter((e) => e && e.time && e.star >= 3)
          .filter((e) => e.time.slice(0, 10) >= today)
          .slice(0, 14);
        return {
          code, quote: q ? { ...q, spark } : { code, name: nameOf(code), pending: true },
          watchlist: settings.watchlist.map((c) => st.quotes.get(c) ?? { code: c, name: nameOf(c), pending: true }),
          events,
          flashes: st.flash.slice(0, 24),
          today,
          at: st.quotesAt,
          quoteSource: st.quoteSource ?? null,
          error: st.error,
          hasJin10: sources.sourcesInfo.some((x) => x.name === "jin10"),
          sources: sources.sourcesInfo,
          quota: quotaActive() ? { until: quota.until, caps: quota.caps, message: st.error } : null,
        };
      },
    },
    snapshot: {
      description: "自选行情快照（含迷你走势）",
      inputSchema: { type: "object", properties: {} },
      async run() {
        const quotes = settings.watchlist.map((code) => ({
          ...(st.quotes.get(code) ?? { code, name: nameOf(code), pending: true }),
          spark: st.sparks.get(code)?.closes ?? null,
        }));
        return {
          at: st.quotesAt, error: st.error, hasKey: hasKey(), chip: settings.chip,
          hasJin10: sources.sourcesInfo.some((x) => x.name === "jin10"),
          refresh_sec: settings.refresh_sec, quotes,
          quoteSource: st.quoteSource ?? null,
          sources: sources.sourcesInfo,
          quota: quotaActive() ? { until: quota.until, caps: quota.caps, message: st.error } : null,
        };
      },
    },
    chart: {
      description: "品种分时图数据（1 分钟线，升序）",
      inputSchema: { type: "object", properties: { code: { type: "string" }, minutes: { type: "number" } }, required: ["code"] },
      async run({ code, minutes }) {
        const m = RANGES.includes(minutes) ? minutes : RANGES[0];
        const entry = await ensureChart(code, m);
        return { code, name: st.quotes.get(code)?.name ?? nameOf(code), minutes: m, bars: entry.bars.slice(-m) };
      },
    },
    calendar: {
      description: "本周财经日历",
      inputSchema: { type: "object", properties: {} },
      async run() {
        if (Date.now() - st.calendarAt > CALENDAR_TTL) await refreshCalendar();
        return { at: st.calendarAt, today: bjDay(), events: st.calendar };
      },
    },
    flash: {
      description: "快讯：keyword 搜索；more 加载下一页",
      inputSchema: { type: "object", properties: { keyword: { type: "string" }, more: { type: "boolean" } } },
      async run({ keyword, more } = {}) {
        const kw = (keyword ?? "").trim();
        if (kw) {
          const rows = (await sources.searchFlash(kw)).result;
          const items = (rows.items ?? rows.data ?? []).map(compactFlash).sort((a, b) => new Date(b.time) - new Date(a.time));
          return { at: Date.now(), items, hasMore: false };
        }
        if (more && st.flashCursor) await refreshFlash(true).catch(noop);
        else if (Date.now() - st.flashAt > FLASH_TTL) await refreshFlash().catch(noop);
        return { at: st.flashAt, items: st.flash.slice(), hasMore: st.hasMore, source: st.flashSource };
      },
    },
    refresh: {
      description: "立即刷新行情（手动刷新，绕过各缓存 TTL）",
      inputSchema: { type: "object", properties: { chart: { type: "boolean" }, flash: { type: "boolean" } } },
      async run({ chart = true, flash = true } = {}) {
        // 清掉 TTL 让下一次取数真的走网络，而不是读缓存
        st.quotesAt = 0;
        if (chart) st.chart.clear();
        if (flash) st.flashAt = 0;
        await tick();
        const code = settings.chip;
        return {
          ok: true, at: st.quotesAt,
          quotes: settings.watchlist.map((c) => st.quotes.get(c)).filter(Boolean).length,
          chip: st.quotes.has(code) ? chipText(st.quotes.get(code)) : "",
          chartAt: st.chart.get(code)?.at ?? null,
          error: st.error || null,
        };
      },
    },
    settings_get: {
      description: "读取插件设置",
      inputSchema: { type: "object", properties: {} },
      async run() { return publicSettings(); },
    },
    settings_set: {
      description: "写入插件设置（api_key / watchlist / chip / refresh_sec）",
      inputSchema: { type: "object", properties: { api_key: { type: "string" }, watchlist: { type: "array", items: { type: "string" } }, chip: { type: "string" }, refresh_sec: { type: "number" } } },
      async run(input = {}) {
        const values = {};
        if (typeof input.api_key === "string") values.api_key = input.api_key.trim();
        if (Array.isArray(input.watchlist)) { const list = parseCodes(input.watchlist); if (!list.length) return { ok: false, error: "自选列表不能为空" }; values.watchlist = list.join(","); }
        if (typeof input.chip === "string") values.chip = input.chip.trim().toUpperCase();
        if (input.refresh_sec != null) values.refresh_sec = clampRefresh(input.refresh_sec);
        if (!Object.keys(values).length) return { ok: false, error: "没有要保存的内容" };
        // 部分更新：与当前设置合并后再应用
        const merged = { ...fullValues(), ...values };
        try {
          await settingsSet({ values }); applyValues(merged); clearTimeout(timer); await tick();
          // 改了 Key 就带上连接结果，视图据此提示
          return { ok: true, settings: publicSettings(), error: "api_key" in values ? st.error : undefined };
        } catch (e) { return { ok: false, error: e.message }; }
      },
    },
  };

  return {
    state: st, settings, tools, RANGES,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    setActive(v) { if (active !== !!v) { active = !!v; if (active) void tick(); } },
    // 启动只做本地设置读取；网络拉取放到后台，避免占用宿主的激活时限
    async start() {
      await loadSettings();
      emit();
      setTimeout(() => { void tick(); }, 0);
    },
    refresh: () => tick(),
    // 插件设置页改动后重新读取
    async reload() {
      await loadSettings();
      clearTimeout(timer);
      void tick();
    },
    async stop() { stopped = true; clearTimeout(timer); },
    // 测试辅助
    _paint: emit,
  };
}
