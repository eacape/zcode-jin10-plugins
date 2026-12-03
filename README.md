# 金十行情 · jin10-market

在 ZCode 里常驻显示实时行情的插件。

对话输入框下方常驻一枚行情芯片（`金 3671.97 ▲0.31%`），点开是一块完整仪表盘：分时图、财经日历、财经快讯。同时向 AI 提供 7 个行情工具，问「现在金价多少」「今晚有什么重磅数据」时它会自己去查。

数据来自 [金十数据](https://www.jin10.com) 的 MCP 接口。

| | |
|---|---|
| 插件 ID | `jin10-market` |
| 版本 | 0.6.0 |
| 许可 | MIT |
| 申请 Token | <https://mcp.jin10.com/app/> |

---

## 一、它长什么样

**① 输入框工具栏 —— 行情芯片**

![输入框工具栏的行情芯片](docs/images/composer-chip.png)

- 每 30 秒自动刷新，价格变动时数字会闪一下
- 鼠标悬停 → 弹出全部自选品种的行情摘要和当日高低点
- 点击 → 打开行情面板

**② 左侧导航栏 —— 行情入口**

图标右上角的角标 = 今日还剩几项 ★★★★ 以上的重要数据。

**③ 右侧边栏 —— 可停靠的行情面板**

点导航里的图标，或把面板拖到对话旁边，边聊边看。

![在 ZCode 中打开行情面板](docs/images/in-zcode.png)

面板在 ZCode 里就是一个标签页，可以和对话并排开着。

---

## 二、安装

### 第 1 步：到金十开放平台申请 MCP Token

**打开 <https://mcp.jin10.com/app/>** → 弹出「管理Token」窗口 → 登录金十账号 → 登录后即可创建和管理 Token。

![管理 Token](docs/images/get-token.png)

复制你的 Token（形如 `sk-...`），下一步要填。

> 平台地址：<https://mcp.jin10.com/app/>
> 接入指南与 MCP 配置示例：<https://mcp.jin10.com/doc.html>

### 第 2 步：添加插件市场

**插件市场 → 添加 → 添加插件市场**，粘贴本目录：

```
/Users/yong/Desktop/workspace/zcode-jin10-plugins
```

> 从社区市场安装的话，直接在「个人 → 插件市场」里搜索「金十行情」安装即可，跳过这一步。

### 第 3 步：安装插件，填入 Token

**个人 → 金十行情 → 安装**，然后在插件详情页的「配置」里把第 1 步复制的 Token 填进 `api_key`，点「保存配置」。

![插件配置里的 api_key](docs/images/plugin-settings.png)

> 也可以先跳过这步：打开面板 → 右上角齿轮 → 在「数据源」里粘贴并保存，保存时会立即验证是否可用。

### 第 4 步：让扩展生效

命令面板（⌘K）执行 **「重新加载扩展」**，或完全退出重开 ZCode。

> 为什么必须这一步：ZCode 对扩展的激活失败记录是**粘性**的——失败一次之后，即使更新了插件也不会自动重试，必须重启扩展宿主进程。首次安装、或更新过版本后，都要执行这一步。

---

## 三、数据源

插件按能力路由到不同数据源，价格优先走**免费源**，几乎不消耗 jin10 额度：

| 能力 | 主源 | 备源 | 更新频率 |
|---|---|---|---|
| 行情报价 | **新浪财经**（免费，无需 Key） | jin10 | 按刷新间隔（默认 30 秒） |
| 分时走势 | 新浪（免费）/ jin10 | — | 30 秒 |
| 财经日历 | jin10 | 无（免费源无稳定接口） | **每天一次** |
| 财经快讯 | jin10 | 东方财富（免费） | **每 30 分钟** |

jin10 的额度是**按工具分别计算**的：`get_quote` 用尽时 `list_calendar`、`list_flash` 往往还能用。所以熔断也按能力隔离——只停掉真正用尽的那一项，交给免费源接手，其余功能照常。

这意味着：

- **不填 Key 也能用**——行情、走势、状态位芯片、快讯全部正常，只有财经日历需要 Token
- **jin10 额度绰绰有余**——日历 1 次/天 + 快讯 48 次/天，一天约 **49 次调用**，远低于之前 30 秒轮询 6 品种的约 17000 次
- **额度按工具熔断**——jin10 报「调用次数已达上限」时只停用那一项到北京时间 0 点，行情切新浪、快讯切东财，其余功能不受影响

支持的品种（新浪源）：`XAUUSD` 现货黄金、`XAGUSD` 现货白银、`USOIL` WTI原油、`UKOIL` 布伦特原油、`USDJPY`、`USDCNH`、`EURUSD`、`GBPUSD`、`AUDUSD`、`USDCAD`、`USDCHF`、`NZDUSD`、`USDHKD`、`HSI` 恒生指数。

## 四、日常使用

### 看行情

- **芯片**：一眼看到状态位品种的价格和涨跌
- **悬停芯片**：全部自选品种 + 当日高低点
- **面板「行情」页**：

  ![时间轴面板](docs/images/timeline.png)

  - 顶部自选条，每个品种带迷你走势图，点击切换主图
  - 主图是 1 分钟分时线，可切 **1 时 / 2 时 / 4 时**（跨页拼接，跨数据空洞会自动断开）
  - 鼠标移到图上出现**十字光标**，显示该时刻的开高低收和成交量
  - 右上角价格标签随最新价移动，图中标注区间最高/最低点
  - 主图下方是**最新快讯**，边看走势边对消息，点「全部快讯」进完整快讯页
  - 右栏「下一重磅」是倒计时，「今日重磅」列出当天 ★★★ 以上的数据

### 查财经日历

面板「日历」页，或直接问 AI。

![财经日历页](docs/images/calendar.png)

- 范围：今天 / 明天 / 本周
- 星级筛选：全部 / ★★★+ / ★★★★+ / ★★★★★
- 每条显示公布值、预期、前值，以及利多/利空标签；临近公布的数据会高亮
- 右上角常驻「下一重磅」的倒计时

### 看快讯

面板「快讯」页。

![快讯页](docs/images/flash.png)

- 搜索框支持关键词（如「黄金」「美联储」）
- 「仅重磅」只看带【】的重要快讯
- 新到的快讯会短暂高亮；底部可加载更多

### 让 AI 解读

在行情页点 **「让 AI 解读」**，会把当前品种的现价、涨跌幅、区间高低发到当前对话，并附带提示词让 AI 结合快讯和未来 24 小时的重磅数据一起分析。

### 调整设置

面板右上角齿轮：

| 项目 | 说明 |
|---|---|
| 数据源 | 填 / 换 API Key，保存即验证；附申请入口链接 |
| 输入框状态位 | 选芯片显示哪个品种 |
| 自选品种 | 增删自选（最多 12 个，30+ 可选品种） |
| 刷新间隔 | 15 / 30 / 60 / 120 秒 |

> **关于 jin10 每日额度**：jin10 MCP 按 Token 计每日调用次数。插件做了分层省额度：输入框芯片的品种每次刷新都拉，其余自选 5 分钟一次，日历 10 分钟一次，迷你走势 10 分钟一次——默认设置下一整天约 4000 次以内。额度用尽时芯片显示「今日额度已用完」，停止一切请求，北京时间 0 点自动恢复；缓存的数据仍可在面板查看，「升级额度」按钮直达开放平台。开发/测试时可用 `JIN10_MOCK=1`（或 api_key 填 `sk-mock-normal` 等特殊前缀）走离线模拟数据，完全不消耗额度。

---

## 五、问 AI

插件向模型暴露了 7 个工具，对话里直接问即可：

| 问法 | 背后调用 |
|---|---|
| 现在金价多少 | `quote` / `market_overview` |
| 今晚有什么重磅数据 | `calendar`（星级 ≥4） |
| 非农什么时候公布 | `calendar` + 关键词过滤 |
| 黄金最近有什么消息 | `search_flash` |
| 市场在发生什么 | `flash`（最新快讯流） |
| 给我看看原油和白银 | `market_overview`（批量） |

可用品种代码：`XAUUSD` 现货黄金、`XAGUSD` 现货白银、`USOIL` WTI原油、`USDJPY`、`USDCNH`、`HSI` 恒生指数、`000001` 上证指数、`SPX` 标普500 等 30 余个，完整清单问 `list_codes`。

---

## 六、常见问题

**插件显示「激活失败」**
宿主记录了失败就不会自动重试。执行命令面板的「重新加载扩展」，或完全退出重开 ZCode。

**芯片显示「行情 未配置 Key」**
没填 API Key。齿轮 → 数据源 → 粘贴保存；Token 在 <https://mcp.jin10.com/app/> 申请（需登录金十账号）。

**芯片显示「行情 Key 无效」**
Key 错了或过期（jin10 上游会返回 `invalid api key`）。回 <https://mcp.jin10.com/app/> 重新获取一个，或在设置里换掉。

**芯片显示「行情 暂不可用」**
刚启动还没拿到数据，或上游暂时不可达。稍等一个刷新周期；持续如此说明网络或上游有问题，齿轮里能看到具体错误。

**面板打不开 / 空白**
视图由宿主以沙箱页面加载。若 ZCode 刚更新过插件，重启一次应用。

**怎么确认插件是活的**
面板「设置」页的「数据源」卡片会显示已配置的 Key（脱敏）和连接状态（绿点/红点）。

---

## 七、配置项

插件设置页对应清单里的 `userConfig`：

| 键 | 默认 | 说明 |
|---|---|---|
| `api_key` | 空 | 金十 MCP 的 Bearer Token，**必填**。到 <https://mcp.jin10.com/app/> 申请 |
| `watchlist` | `XAUUSD,XAGUSD,USOIL,USDJPY,USDCNH,HSI` | 自选品种，逗号分隔，最多 12 个 |
| `chip` | `XAUUSD` | 状态位显示的品种 |
| `refresh_sec` | `30` | 行情刷新间隔（秒，10–600） |

---

## 八、开发者

源码在 [`jin10-market/`](jin10-market/)，开发依赖装在市场根目录（插件目录只留运行所需文件，2.2MB）：

```bash
pnpm install          # 装依赖
pnpm test             # build + validate + smoke + 扩展测试 + 激活复刻（全套）
pnpm build            # 只构建
pnpm validate         # 只校验清单
pnpm smoke            # 只跑 MCP server 冒烟测试
pnpm test:ext         # 只跑扩展测试
pnpm test:activate    # 只跑激活流程复刻
pnpm harness          # 可视化测试台 http://127.0.0.1:7381
pnpm package          # 打出社区发布包 dist/jin10-market-v<版本>.zip
```

测试需要一个可用的金十 API Key：`JIN10_KEY=sk-xxx pnpm test`

**两条硬约束**（改动时务必遵守）：

1. **`activate()` 上限 10 秒**——宿主超时即判失败。激活期禁止任何网络 I/O：只读设置、注册视图与插槽后立刻返回，行情拉取放后台（芯片先显示「暂不可用」，拿到数据后自动更新）。
2. **宿主调用必须包 try/catch**——`ctx.slots.update` 在未声明时会**同步抛错**（不是 rejected promise），`.catch()` 接不住，会直接掀翻整个激活。

**目录结构**：

```
zcode-jin10-plugins/
├── marketplace.json          市场清单（社区条目格式）
├── LICENSE
├── package.json              开发依赖与脚本
└── jin10-market/             插件源码
    ├── .zcode-plugin/plugin.json   清单：extension 段 + slots + userConfig
    ├── src/
    │   ├── shared/jin10.mjs        金十上游客户端与数据整理（两条通道共用）
    │   ├── server.mjs              模型工具 → dist/server.mjs
    │   ├── ext/core.mjs            缓存、刷新、芯片文案、视图工具
    │   └── extension-main.mjs      接宿主 → dist/extension-main.cjs
    ├── view/market.html            面板视图（宿主按纯文本读为沙箱页面）
    ├── docs/images/                README 配图
    ├── scripts/                    构建与自检脚本
    ├── skills/jin10-market/        教模型何时用这些工具
    └── dist/                       构建产物（不提交版本库）
```

**版本号要同步改两处**：插件清单 `jin10-market/.zcode-plugin/plugin.json` 的 `version`，和市场清单 `marketplace.json` 的 `plugins[].version`。`pnpm validate` 会检查这一点，也会按 ZCode 宿主真实的 schema 校验 extension/slots/userConfig 声明。

**打社区发布包**：`pnpm package` 产出 `dist/jin10-market-v<版本>.zip`，结构与官方插件一致：

```
LICENSE
README.md
marketplace.json
plugins/jin10-market/…
```

包内的 `marketplace.json` 是社区条目格式（`displayName_i18n` / `componentTypes` / `category` / `publisherType: community` / `keywords`），README 里的图片路径会在打包时自动改写成包内层级。

**修改源码后让 ZCode 生效**：刷新市场 → 更新插件 → **执行命令面板的「重新加载扩展」**（宿主对扩展的激活失败记录是粘性的，不重启扩展宿主进程就不会重新激活）。

---

## 许可

MIT。行情数据版权归金十数据所有。
