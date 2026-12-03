// 东方财富免费快讯源：无需 Key，作为 jin10 快讯的备源（priority 5）
// 接口：np-listapi.eastmoney.com/comm/web/getFastNewsList（分页用 sortEnd 游标）
import { SourceBase } from "./base.mjs";
import { compactFlash } from "../shared/jin10.mjs";

export class EastmoneySource extends SourceBase {
  name = "eastmoney";
  priority = 10;                      // 快讯优先用 jin10（有重磅标记与外链，一天仅 48 次），东财兜底
  capabilities = ["flash"];

  async flash(cursor) {
    const page = Number(cursor ?? 0);
    // 东财用 sortEnd 游标翻页；这里用页号近似（首屏拿最新，往后翻用上页最后一条的 sortEnd）
    const url = `https://np-listapi.eastmoney.com/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=102&sortEnd=${encodeURIComponent(cursor ?? "")}&pageSize=20&req_trace=${Date.now()}`;
    const res = await fetch(url).catch((e) => { throw new Error(`东财快讯请求失败: ${e.message}`); });
    if (!res.ok) throw new Error(`东财快讯 HTTP ${res.status}`);
    const body = await res.json();
    if (body.code !== "1" || !body.data?.fastNewsList) throw new Error(`东财快讯返回异常: ${body.message ?? body.code}`);
    const items = body.data.fastNewsList.map((x) => compactFlash({
      time: (x.showTime ?? "").replace(" ", "T") + "+08:00",
      content: x.summary ?? x.title ?? "",
      url: "",
    }));
    return { items, next_cursor: body.data.sortEnd ?? null, has_more: items.length >= 20 };
  }

  // 东财无关键词搜索接口，保持能力诚实
  async searchFlash() { return { items: [], has_more: false }; }
}
