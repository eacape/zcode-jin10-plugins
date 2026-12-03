// 数据源管理器：借鉴 daily_stock_analysis 的 DataFetcherManager
// - 源按 priority 升序尝试，失败自动回退到下一源
// - 按 capabilities 路由：新浪只有 quote，东财只有 flash，jin10 全能
// - 额度熔断联动：jin10 报 quota 错误时通知 onQuota，并把 jin10 标记为今日不可用
import { SourceError } from "./base.mjs";
import { Jin10Source } from "./jin10.mjs";
import { SinaSource } from "./sina.mjs";
import { TencentSource } from "./tencent.mjs";
import { EastmoneySource } from "./eastmoney.mjs";

export class SourceManager {
  // 每源每能力独立熔断：jin10 的额度是按工具计的，quote 用尽不代表 calendar 也用尽
  #sources = [];          // { src, disabled: Map<capability, until> }
  #onQuota = null;        // (sourceName, capability, message) => void

  constructor({ apiKey, onQuota } = {}) {
    this.#onQuota = onQuota ?? null;
    const mock = process.env.JIN10_MOCK === "1";
    // mock 环境下即使没有 Key 也注册 jin10（测试用）
    if (apiKey || mock) {
      this.#sources.push({ src: new Jin10Source(apiKey || "sk-mock"), disabled: new Map() });
    }
    // mock 模式只留 jin10 的假数据，不挂免费源：否则免费源优先级更高，测试会打真实网络
    if (!mock) {
      this.#sources.push({ src: new SinaSource(), disabled: new Map() });
      this.#sources.push({ src: new TencentSource(), disabled: new Map() });
      this.#sources.push({ src: new EastmoneySource(), disabled: new Map() });
    }
    this.#sort();
  }

  #sort() { this.#sources.sort((a, b) => a.src.priority - b.src.priority); }
  #isOff(entry, cap) { const u = entry.disabled.get(cap); return u != null && u > Date.now(); }
  #offUntil(entry) {
    let max = 0;
    for (const u of entry.disabled.values()) if (u > Date.now() && u > max) max = u;
    return max || null;
  }

  get sourcesInfo() {
    return this.#sources.map((s) => ({
      name: s.src.name, priority: s.src.priority, capabilities: [...s.src.capabilities],
      disabledUntil: this.#offUntil(s),
      disabledCaps: [...s.disabled.entries()].filter(([, u]) => u > Date.now()).map(([c]) => c),
      // jin10 暴露当日实际用量，设置页据此显示额度消耗
      usage: s.src.usageInfo ?? null,
    }));
  }

  // 按能力取源链（按优先级，跳过该能力被熔断的源）
  #chain(method, code) {
    return this.#sources
      .filter((s) => !this.#isOff(s, method) && s.src.can(code, method))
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
        return { result, source: src.name, timeCursor: src.klineTimeCursor !== false };
      } catch (e) {
        lastErr = e;
        if (e.code === "quota") {
          // 该源该能力今日额度耗尽：只熔断这一项，其余能力继续可用
          const entry = this.#sources.find((s) => s.src === src);
          if (entry) entry.disabled.set(method, nextBjMidnight());
          this.#onQuota?.(src.name, method, e.message);
          continue;   // 免费源接手
        }
        // 预算耗尽（silent）：静默落到下一源，不当成错误上报
        if (e.code === "budget") continue;
        // 其它错误（网络/解析）：记录后继续回退
      }
    }
    throw lastErr ?? new SourceError(`${method} 所有数据源都失败`, "all_failed");
  }

  // 某品种的 K 线是否有「非 jin10」的源可提供（新浪只覆盖金银油气）。
  // 迷你走势这类装饰性数据，没有免费源就不该去烧 jin10 的额度。
  hasFreeKline(code) {
    return this.#sources.some((s) => s.src.name !== "jin10" && s.src.can(code, "kline"));
  }
  quote(code) { return this.#withFallback("quote", { code }); }
  kline(code, count, time) { return this.#withFallback("kline", { code, count, time }); }
  // 测试辅助：手动禁用一个源（模拟熔断）
  disable(name, cap = "quote") {
    const entry = this.#sources.find((s) => s.src.name === name);
    if (entry) entry.disabled.set(cap, Date.now() + 86400e3);
  }
  // 日历只有 jin10 提供；额度耗尽时给出明确错误（上层走缓存降级）
  // 用 async 让失败走 rejected promise，调用方的 .catch 才接得住
  async calendar() {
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
