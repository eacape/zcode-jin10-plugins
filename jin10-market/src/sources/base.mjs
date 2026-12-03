// 行情数据源抽象：借鉴 daily_stock_analysis 的 BaseFetcher 模式
// 统一接口 + priority 排序 + 失败回退，让 jin10 额度耗尽时能落到免费源
export class SourceError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

// 数据源能力声明：capabilities 里没有的方法，管理器不会调用（直接判 not_supported）
export class SourceBase {
  name = "base";
  priority = 99;            // 数字越小越优先
  capabilities = [];        // quote / kline / calendar / flash / searchFlash
  supportsCodes = null;     // (code) => bool；null 表示全支持
  // kline 是否接受时间游标（决定上层能否按 100 根翻页取更早数据）
  klineTimeCursor = true;

  can(code, method) {
    if (!this.capabilities.includes(method)) return false;
    return this.supportsCodes ? this.supportsCodes(code, method) : true;
  }
}

// 把各源返回的原始数据标准化成插件内部格式
export function normalizeQuote({ code, name, price, open, high, low, change, changePercent, volume, decimals, time, source }) {
  return { code, name, price, open, high, low, change, changePercent, volume, decimals: decimals ?? 2, time, source };
}
