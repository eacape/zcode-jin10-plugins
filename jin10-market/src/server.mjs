// jin10 行情插件 MCP server：面向模型的工具（面板由扩展视图提供）
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createJin10, compactQuote, compactEvent, compactFlash, DEFAULT_WATCHLIST, CODES } from "./shared/jin10.mjs";

const jin10 = createJin10({ apiKey: process.env.JIN10_API_KEY || "" });

// 统一返回 JSON 文本；上游错误转成可读提示
async function out(fn) {
  try {
    return { content: [{ type: "text", text: JSON.stringify(await fn()) }] };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: `行情查询失败：${e.message}` }] };
  }
}

const server = new McpServer({ name: "jin10-market", version: "0.2.0" }, { capabilities: {} });

server.registerTool(
  "market_overview",
  {
    description:
      "获取自选行情看板：一次返回多个品种的实时报价（价格、涨跌幅、日内高低）。默认自选：现货黄金/现货白银/WTI原油/美元日元/美元人民币/恒生指数，也可传入自定义品种列表。品种代码可用 list_codes 查询。",
    inputSchema: { codes: z.array(z.string()).optional().describe("品种代码数组，如 [\"XAUUSD\",\"USOIL\"]，不传用默认自选") },
  },
  ({ codes }) => out(async () => {
    const list = codes?.length ? codes : DEFAULT_WATCHLIST;
    const rows = await Promise.all(list.map((code) =>
      jin10.quote(code).then(compactQuote).catch((e) => ({ code, error: e.message }))));
    return { updated: new Date().toISOString(), items: rows };
  }),
);

server.registerTool(
  "quote",
  {
    description: "获取单个品种的实时行情报价（价格、涨跌幅、日内高低、成交量）。",
    inputSchema: { code: z.string().describe("品种代码，如 XAUUSD") },
  },
  ({ code }) => out(() => jin10.quote(code).then(compactQuote)),
);

server.registerTool(
  "kline",
  {
    description: "获取品种最近的 1 分钟 K 线（开高低收+成交量），按时间倒序，最新在前。用于看日内短线走势。",
    inputSchema: {
      code: z.string().describe("品种代码，如 XAUUSD"),
      count: z.number().int().min(1).max(100).optional().describe("K线数量，默认 60"),
    },
  },
  ({ code, count }) => out(async () => {
    const k = await jin10.kline(code, count ?? 60);
    const klines = (k.klines ?? []).map((b) => ({ time: b.time, open: +b.open, high: +b.high, low: +b.low, close: +b.close, volume: +b.volume }));
    return { code, name: k.name, klines };
  }),
);

server.registerTool(
  "calendar",
  {
    description:
      "获取本周财经日历（周一至周日）：宏观数据的公布值/预期/前值、利多利空影响标记与重要性星级(1-5)。回答「今晚有什么数据」「非农什么时候公布」等。pub_time 为北京时间。",
    inputSchema: {
      minStar: z.number().int().min(1).max(5).optional().describe("只返回星级 >= 该值的数据（1-5），不传返回全部"),
      keyword: z.string().optional().describe("按标题关键词过滤，如 非农、CPI、PMI"),
    },
  },
  ({ minStar, keyword }) => out(async () => {
    let list = (await jin10.calendar()).map(compactEvent);
    if (minStar) list = list.filter((r) => r.star >= minStar);
    if (keyword) list = list.filter((r) => r.title.includes(keyword));
    return { count: list.length, events: list };
  }),
);

server.registerTool(
  "flash",
  {
    description: "获取金十最新财经快讯流（分页，每页约 20 条，时间倒序）。回答「现在市场在发生什么」「最新快讯」。",
    inputSchema: { cursor: z.string().optional().describe("分页游标，首次不传") },
  },
  ({ cursor }) => out(async () => {
    const data = await jin10.flash(cursor);
    return { items: (data.items ?? []).map(compactFlash), next_cursor: data.next_cursor, has_more: data.has_more };
  }),
);

server.registerTool(
  "search_flash",
  {
    description: "按关键词搜索财经快讯（最多 150 条，不分页，时间倒序）。回答「市场对 XX 的最新报道」。",
    inputSchema: { keyword: z.string().describe("搜索关键词，如 黄金、美联储") },
  },
  ({ keyword }) => out(async () => {
    const data = await jin10.searchFlash(keyword);
    const rows = Array.isArray(data) ? data : (data.items ?? data.data ?? []);
    const items = rows.map(compactFlash).sort((a, b) => new Date(b.time) - new Date(a.time));
    return { count: items.length, items };
  }),
);

server.registerTool(
  "list_codes",
  {
    description: "列出 jin10 支持的常用行情品种代码（贵金属/能源/外汇/全球股指）。",
    inputSchema: { keyword: z.string().optional().describe("按代码或名称过滤，如 黄金、油、指数") },
  },
  ({ keyword }) => out(() => {
    const kw = (keyword ?? "").toLowerCase();
    const list = kw ? CODES.filter((c) => c.code.toLowerCase().includes(kw) || c.name.includes(keyword)) : CODES;
    return { count: list.length, codes: list };
  }),
);

const transport = new StdioServerTransport();
await server.connect(transport);
