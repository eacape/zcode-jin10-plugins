// 扩展核心：行情缓存、状态位文案与视图工具。与宿主解耦，便于测试
import {
  createJin10, compactQuote, compactEvent, compactFlash, fmtPrice,
  CODES, DEFAULT_WATCHLIST, SHORT, nameOf,
} from "../shared/jin10.mjs";

export const STATE_URI = "ui://jin10-market/state";
const CALENDAR_TTL = 5 * 60_000;
const FLASH_TTL = 60_000;
const CHART_TTL = 20_000;
const SPARK_TTL = 120_000;
const MAX_WATCH = 12;
export const RANGES = [60, 120, 240];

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
  let jin10 = createJin10({ apiKey: "" });
  const st = {
    quotes: new Map(), quotesAt: 0, error: "",
    calendar: [], calendarAt: 0,
    flash: [], flashAt: 0, flashCursor: null, hasMore: false,
    chart: new Map(), sparks: new Map(),
  };
  let active = false;        // 是否有打开的视图，决定要不要拉快讯与走势
  let timer = null, busy = false, stopped = false;
  let lastChip = "", lastNav = "", lastBadge = undefined;

  // 把当前状态投影成插槽补丁；每次刷新都通知监听者（视图据此重新拉数据）
  function emit() {
    const chipQ = st.quotes.get(settings.chip);
    let text, tooltip;
    if (!settings.api_key) {
      text = "行情 未配置 Key"; tooltip = "点击打开面板，填写 jin10 API Key";
    } else if (!chipQ) {
      const badKey = /api key|API Key/i.test(st.error);
      text = `行情 ${badKey ? "Key 无效" : "暂不可用"}`; tooltip = (st.error || "正在获取行情").slice(0, 200);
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
      jin10.reset(); jin10 = createJin10({ apiKey: key });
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
    if (!stopped) { timer = setTimeout(tick, settings.refresh_sec * 1000); timer.unref?.(); }
  }

  // 一次刷新：行情 → 芯片；日历 → 角标；视图打开时再拉走势与快讯
  async function tick() {
    if (busy || stopped) return schedule();
    busy = true;
    try {
      await refreshQuotes();
      if (settings.api_key) {
        if (Date.now() - st.calendarAt > CALENDAR_TTL) await refreshCalendar().catch(noop);
        if (active) {
          await ensureSparks().catch(noop);
          if (Date.now() - st.flashAt > FLASH_TTL) await refreshFlash().catch(noop);
        }
      }
    } catch (e) {
      st.error = e.message;
      emit();
    } finally { busy = false; }
    schedule();
  }

  async function refreshQuotes() {
    if (!settings.api_key) { st.error = "未配置 API Key"; emit(); return; }
    const list = settings.watchlist.includes(settings.chip) ? settings.watchlist : [...settings.watchlist, settings.chip];
    const rows = await Promise.all(list.map((code) =>
      jin10.quote(code).then(compactQuote).catch((e) => ({ code, error: e.message }))));
    let first = "";
    for (const r of rows) {
      if (r.error) { first ||= r.error; st.quotes.delete(r.code); } else st.quotes.set(r.code, r);
    }
    st.error = first; st.quotesAt = Date.now();
    emit();
  }

  async function refreshCalendar() {
    const rows = await jin10.calendar();
    st.calendar = (rows ?? []).map(compactEvent); st.calendarAt = Date.now();
    emit();
  }

  async function refreshFlash(more = false) {
    const cursor = more ? st.flashCursor : null;
    const data = await jin10.flash(cursor);
    const items = (data.items ?? []).map(compactFlash);
    const seen = new Set(st.flash.map((f) => f.time + f.content));
    if (!more) { st.flash = []; seen.clear(); }
    for (const f of items) if (!seen.has(f.time + f.content)) { st.flash.push(f); seen.add(f.time + f.content); }
    st.flash.sort((a, b) => new Date(b.time) - new Date(a.time));
    st.flashCursor = data.next_cursor ?? null;
    st.hasMore = !!data.has_more; st.flashAt = Date.now();
  }

  // 从当前时刻往回翻页（jin10 的 time 是终点，降序返回），合并去重后升序
  async function ensureChart(code, minutes) {
    const pages = Math.max(1, Math.ceil(minutes / 100));
    const hit = st.chart.get(code);
    if (hit && Date.now() - hit.at < CHART_TTL && hit.pages >= pages) return hit;
    const bars = new Map();
    let cursor = Math.floor(Date.now() / 1000);
    for (let p = 0; p < pages; p++) {
      const k = await jin10.kline(code, 100, cursor);
      const list = k.klines ?? [];
      for (const b of list) bars.set(b.time, { t: b.time, o: +b.open, h: +b.high, l: +b.low, c: +b.close, v: +b.volume });
      if (!list.length) break;
      const oldest = Math.min(...list.map((b) => b.time));
      if (oldest >= cursor) break; // 无进展
      cursor = oldest - 60;
    }
    const entry = { bars: [...bars.values()].sort((a, b) => a.t - b.t), pages, at: Date.now() };
    st.chart.set(code, entry);
    return entry;
  }

  async function ensureSparks() {
    await Promise.all(settings.watchlist.map(async (code) => {
      const hit = st.sparks.get(code);
      if (hit && Date.now() - hit.at < SPARK_TTL) return;
      const chart = st.chart.get(code);
      if (chart && Date.now() - chart.at < SPARK_TTL) { st.sparks.set(code, { closes: chart.bars.slice(-60).map((b) => b.c), at: chart.at }); return; }
      const k = await jin10.kline(code, 60).catch(() => null);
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
    snapshot: {
      description: "自选行情快照（含迷你走势）",
      inputSchema: { type: "object", properties: {} },
      async run() {
        const quotes = settings.watchlist.map((code) => ({
          ...(st.quotes.get(code) ?? { code, name: nameOf(code), pending: true }),
          spark: st.sparks.get(code)?.closes ?? null,
        }));
        return { at: st.quotesAt, error: st.error, hasKey: hasKey(), chip: settings.chip, refresh_sec: settings.refresh_sec, quotes };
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
        if (hasKey() && Date.now() - st.calendarAt > CALENDAR_TTL) await refreshCalendar();
        return { at: st.calendarAt, today: bjDay(), events: st.calendar };
      },
    },
    flash: {
      description: "快讯：keyword 搜索；more 加载下一页",
      inputSchema: { type: "object", properties: { keyword: { type: "string" }, more: { type: "boolean" } } },
      async run({ keyword, more } = {}) {
        if (!hasKey()) return { at: 0, items: [], hasMore: false, error: "未配置 API Key" };
        const kw = (keyword ?? "").trim();
        if (kw) {
          const rows = await jin10.searchFlash(kw);
          const items = (rows.items ?? rows.data ?? []).map(compactFlash).sort((a, b) => new Date(b.time) - new Date(a.time));
          return { at: Date.now(), items, hasMore: false };
        }
        if (more && st.flashCursor) await refreshFlash(true).catch(noop);
        else if (Date.now() - st.flashAt > FLASH_TTL) await refreshFlash().catch(noop);
        return { at: st.flashAt, items: st.flash.slice(), hasMore: st.hasMore };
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
    async stop() { stopped = true; clearTimeout(timer); await jin10.close().catch(noop); },
    // 测试辅助
    _paint: emit,
  };
}
