// 扩展测试：假 ctx 驱动真实 extension-main.cjs，连真实 jin10
import { activate, deactivate } from "../dist/extension-main.cjs";

const KEY = process.env.JIN10_KEY;
const pass = [], fail = [];
function ok(name, cond, detail = "") {
  (cond ? pass : fail).push(name);
  console.log(`${cond ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 后台刷新：等待芯片拿到真实报价（激活本身不再联网）
async function waitForChip(rec, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const t = lastChip(rec)?.patch?.text ?? "";
    if (/\d/.test(t)) return t;
    await sleep(200);
  }
  return lastChip(rec)?.patch?.text ?? "";
}

// 假宿主 ctx
function makeCtx(values) {
  const store = { values: { ...values } };
  const rec = { slots: [], opened: [], commands: {}, views: {}, notified: 0 };
  const ctx = {
    settings: {
      get: async () => ({ values: { ...store.values } }),
      update: async (patch) => { Object.assign(store.values, patch.values); },
      onDidChange: () => ({ dispose() {} }),
    },
    slots: { update: async (id, patch, scope) => { rec.slots.push({ id, patch, scope }); } },
    views: {
      register: (id, def) => { rec.views[id] = def; return { dispose() {} }; },
      open: async (id, scope) => { rec.opened.push([id, scope]); },
    },
    commands: { register: (id, fn) => { rec.commands[id] = fn; return { dispose() {} }; } },
    // 视图「让 AI 解读」走这里（视图没有 ui/message 通道）
    workbench: { startDraft: async ({ text }) => { rec.drafts = rec.drafts || []; rec.drafts.push(text); } },
  };
  // 模拟一个打开的视图
  ctx.openView = (id) => {
    const view = { id: "v1", notify: (uri) => { rec.notified++; rec.lastNotify = uri; }, onDidClose: (cb) => { view._close = cb; } };
    rec.views[id].onDidOpen(view);
    return view;
  };
  return { ctx, rec, store };
}
const lastChip = (rec) => rec.slots.filter((s) => s.id === "chip").at(-1);
const lastNav = (rec) => rec.slots.filter((s) => s.id === "nav").at(-1);

// ---------- 场景 1：正常配置 ----------
{
  const { ctx, rec } = makeCtx({ api_key: "sk-mock-normal", watchlist: "XAUUSD,XAGUSD,USOIL", chip: "XAUUSD", refresh_sec: 30 });
  await activate(ctx);
  await waitForChip(rec);
  const chip = lastChip(rec), nav = lastNav(rec);
  ok("芯片：显示金价与涨跌", /^金 [\d.]+ [▲▼•]\d+\.\d+%$/.test(chip?.patch.text ?? ""), chip?.patch.text);
  ok("芯片：文案长度 ≤ 40", chip.patch.text.length <= 40, `${chip.patch.text.length} 字`);
  ok("芯片：tooltip 含高低与其余自选 ≤ 200", /高[\d.]+ 低[\d.]+/.test(chip.patch.tooltip) && chip.patch.tooltip.includes("银") && chip.patch.tooltip.length <= 200, chip.patch.tooltip);
  ok("插槽作用域为 app", chip.scope === "app" && nav.scope === "app");
  ok("导航：tooltip 为摘要、badge 为数字或 null", (nav.patch.tooltip.includes("黄金") || nav.patch.tooltip.includes("XAUUSD") || nav.patch.tooltip === "金十行情") && (nav.patch.badge === null || typeof nav.patch.badge === "number"), `badge=${nav.patch.badge}`);
  ok("注册两个视图 + 一个命令", Object.keys(rec.views).sort().join() === "market,market-side" && typeof rec.commands["open-market"] === "function");
  ok("视图入口与工具", rec.views.market.entry === "./view/market.html" && Object.keys(rec.views.market.tools).sort().join() === "ask_ai,calendar,chart,flash,refresh,settings_get,settings_set,snapshot,timeline");
  ok("视图资源可读", typeof await rec.views.market.resources["ui://jin10-market/state"].read() === "string");
  {
    const a = await rec.views.market.tools.ask_ai.run({ prompt: "解读一下当前走势" });
    ok("ask_ai：提示词填入对话输入框", a.ok === true && (rec.drafts || []).includes("解读一下当前走势"), (rec.drafts || []).length + " 条");
    const b = await rec.views.market.tools.ask_ai.run({ prompt: "   " });
    ok("ask_ai：空内容被拒", b.ok === false && !!b.error);
  }

  const t = rec.views["market-side"].tools;
  const view = ctx.openView("market-side");
  await sleep(2500); // 等 tick 拉迷你走势
  const snap = await t.snapshot.run({});
  ok("snapshot：自选报价齐全", snap.quotes.length === 3 && snap.quotes.every((q) => q.price > 0), snap.quotes.map((q) => `${q.code}:${q.price}`).join(" "));
  ok("snapshot：迷你走势已就绪", snap.quotes.some((q) => Array.isArray(q.spark) && q.spark.length > 30));
  ok("视图打开后收到刷新通知", rec.notified > 0 && rec.lastNotify === "ui://jin10-market/state");

  const c60 = await t.chart.run({ code: "XAUUSD", minutes: 60 });
  ok("chart：60 分钟升序无重复", c60.bars.length >= 50 && c60.bars.every((b, i) => i === 0 || b.t > c60.bars[i - 1].t), `${c60.bars.length} 根`);
  const c240 = await t.chart.run({ code: "XAUUSD", minutes: 240 });
  ok("chart：240 分钟跨页拼接", c240.bars.length > c60.bars.length, `${c240.bars.length} 根`);
  ok("chart：非法 minutes 回退 60", (await t.chart.run({ code: "XAUUSD", minutes: 9999 })).minutes === 60);

  const cal = await t.calendar.run({});
  ok("calendar：有事件且带今天", cal.events.length > 50 && /^\d{4}-\d{2}-\d{2}$/.test(cal.today), `${cal.events.length} 条`);

  const tl = await t.timeline.run({});
  ok("timeline：返回价格+事件+快讯", !!tl.quote && Array.isArray(tl.events) && Array.isArray(tl.flashes) && tl.events.length > 0,
    `价格 ${tl.quote?.price} · 事件 ${tl.events?.length} · 快讯 ${tl.flashes?.length} · 源 ${tl.quoteSource}`);

  const fl = await t.flash.run({});
  const n1 = fl.items.length;
  ok("flash：首屏", n1 > 0 && fl.hasMore === true, `${n1} 条`);
  const fl2 = await t.flash.run({ more: true });
  ok("flash：加载更多后条数增加且无重复", fl2.items.length > n1 && new Set(fl2.items.map((f) => f.time + f.content)).size === fl2.items.length, `${n1} → ${fl2.items.length}`);
  {
    const before = await t.snapshot.run({});
    const r = await t.refresh.run({ chart: true, flash: false });
    ok("refresh：手动刷新返回 ok 且带时间戳", r.ok === true && typeof r.at === "number" && r.quotes > 0, `${r.quotes} 个品种 · ${r.chip}`);
    ok("refresh：刷新后快照时间前进", (await t.snapshot.run({})).at >= before.at);
  }
  // 1时/2时/4时 必须真的给出对应跨度的数据（回归：曾因源不吃游标只回 100 根）
  for (const m of [60, 120, 240]) {
    const c = await t.chart.run({ code: "XAUUSD", minutes: m });
    const bars = c.bars ?? [];
    const span = bars.length > 1 ? Math.round((bars[bars.length - 1].t - bars[0].t) / 60) : 0;
    ok(`chart ${m} 分钟：根数与跨度都对`, bars.length >= m && span >= m - 5, `${bars.length} 根 / 跨度 ${span} 分钟`);
  }
  const fs = await t.flash.run({ keyword: "黄金" });
  ok("flash：关键词搜索", fs.items.length > 0 && fs.items.every((f) => typeof f.content === "string"), `${fs.items.length} 条`);

  const g = await t.settings_get.run({});
  ok("settings_get：Key 脱敏", g.has_key === true && g.key_hint.includes("…") && !JSON.stringify(g).includes(KEY), g.key_hint);
  const s1 = await t.settings_set.run({ chip: "XAGUSD" });
  await sleep(4000);
  ok("settings_set：切换状态位品种 → 芯片显示白银", s1.ok && /^银 [\d.]+/.test(lastChip(rec).patch.text), lastChip(rec).patch.text);
  const s2 = await t.settings_set.run({ watchlist: [] });
  ok("settings_set：空自选被拒", s2.ok === false, s2.error);

  await rec.commands["open-market"]();
  ok("命令：打开 market 视图（app）", rec.opened.at(-1)?.[0] === "market" && rec.opened.at(-1)?.[1] === "app");
  await deactivate();
}

// ---------- 场景 2：未配置 Key ----------
{
  const { ctx, rec } = makeCtx({ api_key: "", watchlist: "", chip: "", refresh_sec: 30 });
  await activate(ctx);
  await sleep(1200);
  const chip = lastChip(rec);
  ok("未配置 Key：行情由免费源接管（有价格）", /\d/.test(chip?.patch.text ?? ""), chip?.patch.text);
  const snap = await rec.views.market.tools.snapshot.run({});
  ok("未配置 Key：snapshot 标记 hasKey=false 但行情可用", snap.hasKey === false && snap.quotes.some((q) => q.price > 0), "来源 " + snap.quoteSource);
  ok("未配置 Key：默认自选兜底", snap.quotes.map((q) => q.code).join() === "XAUUSD,XAGUSD,USOIL,USDJPY,USDCNH,HSI");
  const noKeyFlash = await rec.views.market.tools.flash.run({});
  ok("未配置 Key：快讯仍有免费源兜底", (noKeyFlash.items ?? []).length > 0, `${noKeyFlash.items?.length} 条 · 源 ${noKeyFlash.source ?? "-"}`);
  ok("未配置 Key：日历无免费源，返回空列表", await rec.views.market.tools.calendar.run({}).then((r) => (r.events ?? []).length === 0), "-");
  await deactivate();
}

// ---------- 场景 3：无效 Key ----------
{
  const { ctx, rec } = makeCtx({ api_key: "sk-mock-badkey", chip: "XAUUSD", refresh_sec: 30 });
  await activate(ctx);
  await sleep(1200);
  const chip = lastChip(rec);
  ok("无效 Key：行情回退免费源（仍有价格）", /\d/.test(chip?.patch.text ?? ""), chip?.patch.text);

  // ---------- 场景 4：额度熔断 ----------
  {
    const { ctx, rec } = makeCtx({ api_key: "sk-mock-quota", chip: "XAUUSD", refresh_sec: 30 });
    await activate(ctx);
    await sleep(1200);
    const chip = lastChip(rec);
    ok("额度用尽：行情仍由免费源提供", /\d/.test(chip?.patch.text ?? ""), chip?.patch.text);
    const t4 = rec.views["market-side"].tools;
    const snap = await t4.snapshot.run({});
    ok("额度用尽：snapshot 记录 jin10 熔断状态", snap.sources.some((x) => x.name === "jin10" && x.disabledUntil),
      (snap.sources || []).map((x) => x.name + (x.disabledUntil ? "⛔" : "")).join(" "));
    const before = rec.slots.length;
    await sleep(1500);
    ok("熔断期间不再发请求", rec.slots.length - before < 5, `slots 变化 ${rec.slots.length - before} 次`);
    await deactivate();
  }
  await deactivate();
}

console.log(`\n${pass.length} passed, ${fail.length} failed`);
process.exit(fail.length ? 1 : 0);
