// jin10 源适配：包装现有 createJin10 客户端，实现统一 Source 接口
// 额度错误带 code="quota"，管理器据此记录该源今日不可用
import { SourceBase, SourceError } from "./base.mjs";
import { createJin10, compactQuote, compactEvent, compactFlash, isQuotaError } from "../shared/jin10.mjs";

export class Jin10Source extends SourceBase {
  name = "jin10";
  priority = 1;                        // 有 Key 就是最优先的主源
  capabilities = ["quote", "kline", "calendar", "flash", "searchFlash"];

  #client;
  #apiKey;

  constructor(apiKey) {
    super();
    this.#apiKey = apiKey ?? "";
    this.#client = createJin10({ apiKey: this.#apiKey, name: "jin10-market-ext" });
  }

  #wrap(p) {
    return p.catch((e) => {
      if (isQuotaError(e.message)) throw Object.assign(new SourceError(e.message, "quota"), { cause: e });
      throw e;
    });
  }
  quote(code) { return this.#wrap(this.#client.quote(code).then(compactQuote)); }
  kline(code, count, time) { return this.#wrap(this.#client.kline(code, count, time)); }
  calendar() { return this.#wrap(this.#client.calendar().then((rows) => (rows ?? []).map(compactEvent))); }
  flash(cursor) {
    return this.#wrap(this.#client.flash(cursor).then((d) => ({ ...d, items: (d.items ?? []).map(compactFlash) })));
  }
  searchFlash(kw) {
    return this.#wrap(this.#client.searchFlash(kw).then((d) => {
      const rows = Array.isArray(d) ? d : (d.items ?? d.data ?? []);
      return { items: rows.map(compactFlash) };
    }));
  }
  close() { return this.#client.close?.(); }
}
