// jin10 源适配：包装现有 createJin10 客户端，实现统一 Source 接口
// 额度错误带 code="quota"，管理器据此记录该源今日不可用
import { SourceBase, SourceError } from "./base.mjs";
import { createJin10, compactQuote, compactEvent, compactFlash, isQuotaError } from "../shared/jin10.mjs";

// 每日调用预算：额度是按工具计的，但具体数值上游不公开。
// 留足余量（日历 + 快讯一天约 49 次），行情类一旦超过就直接让位免费源。
const DAILY_BUDGET = { quote: 50, kline: 30, searchFlash: 30 };

export class Jin10Source extends SourceBase {
  name = "jin10";
  priority = 9;                        // 只在日历/快讯上无可替代；行情与分钟线让位给免费源
  capabilities = ["quote", "kline", "calendar", "flash", "searchFlash"];

  #client;
  #apiKey;
  #used = new Map();                   // capability → { day, n }

  constructor(apiKey) {
    super();
    this.#apiKey = apiKey ?? "";
    this.#client = createJin10({ apiKey: this.#apiKey, name: "jin10-market-ext" });
  }

  // 当日已用次数（北京时间换日归零）
  usage(cap) {
    const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    const hit = this.#used.get(cap);
    if (!hit || hit.day !== day) return { day, n: 0 };
    return hit;
  }
  // 预算是否已耗尽：耗尽后 manager 会跳过这个源，静默落到免费源
  get usageInfo() {
    return [...this.#used.entries()].map(([cap, v]) => ({ cap, day: v.day, n: v.n, budget: DAILY_BUDGET[cap] ?? null }));
  }
  #overBudget(cap) {
    const budget = DAILY_BUDGET[cap];
    if (budget == null) return false;
    return this.usage(cap).n >= budget;
  }
  #count(cap) {
    const u = this.usage(cap);
    this.#used.set(cap, { day: u.day, n: u.n + 1 });
  }

  #wrap(p, cap) {
    if (cap && this.#overBudget(cap)) {
      return Promise.reject(Object.assign(new SourceError(`jin10 ${cap} 今日调用已达插件预算，改用免费源`, "budget"), { silent: true }));
    }
    if (cap) this.#count(cap);
    return p.catch((e) => {
      if (isQuotaError(e.message)) throw Object.assign(new SourceError(e.message, "quota"), { cause: e });
      throw e;
    });
  }
  quote(code) { return this.#wrap(this.#client.quote(code).then(compactQuote), "quote"); }
  kline(code, count, time) { return this.#wrap(this.#client.kline(code, count, time), "kline"); }
  calendar() { return this.#wrap(this.#client.calendar().then((rows) => (rows ?? []).map(compactEvent))); }
  flash(cursor) {
    return this.#wrap(this.#client.flash(cursor).then((d) => ({ ...d, items: (d.items ?? []).map(compactFlash) })), "flash");
  }
  searchFlash(kw) {
    return this.#wrap(this.#client.searchFlash(kw).then((d) => {
      const rows = Array.isArray(d) ? d : (d.items ?? d.data ?? []);
      return { items: rows.map(compactFlash) };
    }), "searchFlash");
  }
  close() { return this.#client.close?.(); }
}
