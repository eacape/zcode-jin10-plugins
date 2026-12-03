---
name: jin10-market
description: 使用 jin10 行情插件查询实时行情、财经日历与快讯。当用户问「金价多少」「黄金/白银/原油现在什么价」「今晚有什么数据」「非农什么时候公布」「最新快讯」「市场在发生什么」或提及金十行情时使用。
---

# jin10 行情插件

数据来自金十（jin10）。用户在输入框工具栏能看到实时行情芯片，面板里还有分时图、财经日历和快讯。

## 模型工具

| 工具 | 用途 | 关键参数 |
|---|---|---|
| `market_overview` | 批量获取自选品种实时报价 | `codes?: string[]`（不传用默认自选） |
| `quote` | 单品种实时报价 | `code`（如 XAUUSD） |
| `kline` | 最近的 1 分钟 K 线，最新在前 | `code`, `count?`（1-100） |
| `calendar` | 本周财经日历（公布值/预期/前值 + 利多利空 + 星级） | `minStar?`, `keyword?` |
| `flash` | 最新快讯流（分页） | `cursor?` |
| `search_flash` | 关键词搜索快讯 | `keyword` |
| `list_codes` | 常用品种代码 | `keyword?` |

## 用法示例

- 「现在金价多少」→ `quote {code: "XAUUSD"}` 或 `market_overview`
- 「今晚有什么重磅数据」→ `calendar {minStar: 4}`（时间为北京时间）
- 「黄金最近有什么消息」→ `search_flash {keyword: "黄金"}`
- 面板里点「让 AI 解读」会发来某品种的现价与区间，按 `calendar {minStar: 4}` + `search_flash` 组合作答

常用代码：XAUUSD 现货黄金、XAGUSD 现货白银、USOIL WTI原油、USDJPY、USDCNH、HSI 恒生指数、000001 上证指数、SPX 标普500。
