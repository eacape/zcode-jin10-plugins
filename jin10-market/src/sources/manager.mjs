// 数据源管理器：借鉴 daily_stock_analysis 的 DataFetcherManager
// - 源按 priority 升序尝试，失败自动回退到下一源
// - 按 capabilities 路由：新浪只有 quote，东财只有 flash，jin10 全能
// - 额度熔断联动：jin10 报 quota 错误时通知 onQuota，并把 jin10 标记为今日不可用
import { SourceError } from "./base.mjs";
import { Jin10Source } from "./jin10.mjs";
import { SinaSource } from "./sina.mjs";
import { EastmoneySource } from "./eastmoney.mjs";

export class SourceManager {
  #sources = [];          // { src, disabledUntil }
  #onQuota = null;        // (sourceName, message) => void

  constructor({ apiKey, onQuota } = {}) {
    this.#onQuota = onQuota ?? null;
    // mock 环境下即使没有 Key 也注册 jin10（测试用）
    if (apiKey || process.env.JIN10_MOCK === "1") {
      this.#sources.push({ src: new Jin10Source(apiKey || "sk-mock"), disabledUntil: 0 });
    }
    this.#sources.push({ src: new SinaSource(), disabledUntil: 0 });
    this.#sources.push({ src: new EastmoneySource(), disabledUntil: 0 });
    this.#sort();
  }

  #sort() { this.#sources.sort((a, b) => a.src.priority - b.src.priority); }
  #active() { const now = Date.now(); return this.#sources.filter((s) => s.disabledUntil <= now); }

  get sourcesInfo() {
    return this.#sources.map((s) => ({
      name: s.src.name, priority: s.src.priority, capabilities: [...s.src.capabilities],
      disabledUntil: s.disabledUntil > Date.now() ? s.disabledUntil : null,
    }));
  }

  // 按能力取源链（按优先级，跳过被熔断的源）
  #chain(method, code) {
    return this.#active()
      .filter((s) => s.src.can(code, method))
      .map((s) => s.src);
  }

  // 核心方法：按优先级尝试，失败回退。返回 { result, source }
  async #withFallback(method, args) {
    const chain = this.#chain(method, args.code);
    if (!chain.length) throw new SourceError(`没有可用的数据源提供 ${method}`, "no_source");
    let lastErr = null;
    for (const src of chain) {
      try {
        const result = await src[method](...(method === "kline" ? [args.code, args.count, args.time]
          : method === "flash" ? [args.cursor]
          : method === "searchFlash" ? [args.keyword]
          : [args.code]));
        return { result, source: src.name };
      } catch (e) {
        lastErr = e;
        if (e.code === "quota") {
          // jin10 今日额度耗尽：禁用它到北京时间 0 点，通知上层，继续尝试下一源
          const entry = this.#sources.find((s) => s.src === src);
          if (entry) entry.disabledUntil = nextBjMidnight();
          this.#onQuota?.(src.name, e.message);
          continue;   // 免费源接手
        }
        // 其它错误（网络/解析）：记录后继续回退
      }
    }
    throw lastErr ?? new SourceError(`${method} 所有数据源都失败`, "all_failed");
  }

  quote(code) { return this.#withFallback("quote", { code }); }
  kline(code, count, time) { return this.#withFallback("kline", { code, count, time }); }
  // 测试辅助：手动禁用一个源（模拟熔断）
  disable(name) {
    const entry = this.#sources.find((s) => s.src.name === name);
    if (entry) entry.disabledUntil = Date.now() + 86400e3;
  }
  calendar() {
    // 日历只有 jin10 提供；额度耗尽时给出明确错误（上层走缓存降级）
    const chain = this.#chain("calendar", null);
    if (!chain.length) throw new SourceError("日历数据仅 jin10 提供，且今日额度已用尽（缓存仍可查看）", "quota");
    return this.#withFallback("calendar", {});
  }
  flash(cursor) { return this.#withFallback("flash", { cursor }); }
  searchFlash(kw) { return this.#withFallback("searchFlash", { keyword: kw }); }
}

// 北京时间 0 点（与 core.mjs 中的实现一致；放这里避免循环依赖）
function nextBjMidnight(now = Date.now()) {
  return Math.floor((now + 8 * 3600e3) / 86400e3) * 86400e3 - 8 * 3600e3 + 86400e3;
}
