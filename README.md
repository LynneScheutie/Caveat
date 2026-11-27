# 炒股模拟器 · StockSim

macOS 原生独立窗口的 A 股模拟交易器：Swift + WKWebView 外壳，界面与撮合逻辑全在前端，
行情走原生 `URLSession` 拉取腾讯公开行情接口（避免网页跨域与 GBK 编码问题），零第三方依赖、零运行时安装。

![界面](assets/screenshot.png)

## 功能

- **实时行情**：自选列表 6 只起步，代码/名称/拼音搜索（smartbox 联想），3 秒轮询刷新
- **图表**：分时（价格线 + 均价线 + 昨收基准）、日/周/月 K 线（前复权，MA5/10/20 + 成交量），
  滚轮缩放、拖动平移、十字光标读数
- **模拟交易**：买入/卖出，现价成交或限价挂单；委托每 3 秒撮合，可撤单
- **费用模型**：佣金万 2.5（最低 5 元）+ 过户费万 0.1（双向）+ 印花税千 0.5（仅卖出）
- **T+1**：当日买入次日才可卖，跨自然日自动解禁
- **账户**：总资产 / 可用资金 / 持仓市值 / 浮动盈亏 / 累计收益 / 收益率，持仓成本含费用
- **记录**：持仓、委托、成交三张表 + 资金曲线（每分钟或每次成交打点）
- **本地持久化**：`~/Library/Application Support/StockSim/account.json`，关掉重开接着玩
- **可重置**：任意初始资金（≥ 1 万元）重开一局
- **虚拟标的 QuotOS Aurora**：一家虚构的 AI 公司，走势按 Anthropic 真实融资估值轨迹折算，可在模拟盘里买卖（详见下文）

## 构建

```bash
./build.sh            # 只构建到 build/StockSim.app
./build.sh --run      # 构建 + 安装到 /Applications + 启动
./build.sh --install  # 构建 + 安装
node tests/core.test.js      # 交易逻辑单元测试（41 项）
node tests/virtual.test.js   # 虚拟标的行情自检（29 项）
```

要求：macOS 13+ / Apple Silicon、Xcode Command Line Tools（`swiftc`）、Pillow（仅用于生成图标，缺失会自动跳过）。

## 自检开关（无需截图权限）

```bash
# 行情链路自检（报价 / K线 / 分时 / 搜索 / 存储路径）
build/StockSim.app/Contents/MacOS/StockSim --fetch-test

# 离屏渲染截图，用来看界面真实样子
build/StockSim.app/Contents/MacOS/StockSim --snapshot /tmp/ui.png --snapshot-delay 8

# 注入 JS 做端到端动作，再截图
build/StockSim.app/Contents/MacOS/StockSim \
  --eval "document.getElementById('in-qty').value=200;document.getElementById('btn-submit').click()" \
  --snapshot /tmp/trade.png --snapshot-delay 10
```

运行日志：`~/Library/Logs/StockSim.log`（含 JS 报错回传）。

## 目录

```
StockSim/
├── build.sh                 # 编译 + 生成图标 + 组装 .app + ad-hoc 签名 + 可选安装
├── VERSION
├── src/
│   ├── main.swift           # AppKit 窗口、JS 桥、菜单、弹窗、自检入口
│   ├── Market.swift         # 行情抓取与解析（GBK / JSON）
│   ├── Info.plist.in
│   └── make_icon.py         # 4096px 超采样 → iconset → icns
├── web/
│   ├── index.html
│   ├── style.css            # 深色、表格数字对齐、红涨绿跌
│   ├── chart.js             # Canvas 自绘 K 线 / 分时 / 资金曲线
│   ├── virtual.js           # 虚拟标的 QuotOS Aurora 的合成行情
│   ├── core.js              # 纯函数交易核心（手续费、T+1、撮合、估值）
│   └── app.js               # 界面、轮询、下单、持久化
└── tests/
    ├── core.test.js
    └── virtual.test.js
```

## 虚拟标的：QuotOS Aurora

`vqAURORA`（自选第一条，带「虚拟」标签，搜索 `aurora` / `极光` 也能找到）是一家不存在的 AI 公司，
它的股价把 Anthropic 的真实融资估值轨迹按人民币折算后套了上去：

| 时间 | 轮次 | 估值 | 折算股价 |
| --- | --- | --- | --- |
| 2023-05 | C 轮 | 41 亿美元 | 9.84 元 |
| 2024-03 | D 轮 | 184 亿美元 | 33.10 元 |
| 2025-03 | E 轮 | 615 亿美元 | 80.50 元 |
| 2025-09 | F 轮 | 1830 亿美元 | 175.70 元 |
| 2026-02 | G 轮 | 3800 亿美元 | 273.60 元 |
| 2026-05 | H 轮 | 9650 亿美元 | 534.50 元 |
| 2026-11-19 | IPO | 1.5 万亿美元 | 发行价 600 / 开盘 800 / 收盘 700 |
| 2026-11-24 | — | — | 592 元，跌破发行价 |

做法：轮次之间用**对数空间布朗桥**插值（锚点当日收盘价精确落位，两端不漂移），
再叠加按日期播种的噪声生成 OHLC 与成交量；当日盘中由一条 241 点的确定性曲线驱动，
每 3 秒取一个 tick 做 ±0.09% 的抖动。因此**同一天任何人打开看到的 K 线完全一致**，只有当日分时在动。

它和真实股票享受同一套规则：100 股一手、佣金/过户费/印花税、T+1、限价委托与撮合。
虚构标的，纯属练习与玩梗，不对应任何真实公司或证券。

## 为什么没有直接套用现成开源项目

按「能用开源就用」的原则先评估了几个同类项目，结论是都要么引不进当前形态、要么代价大于收益：

| 项目 | 情况 | 不采用的原因 |
| --- | --- | --- |
| [ljy969/Stock-simulator](https://github.com/ljy969/Stock-simulator) | 纯前端单页，离线可跑 | 自带登录/注册与国际化的「纯娱乐」虚拟行情，不接真实 A 股报价；裁掉账号体系基本要重写 |
| [KLinePlayground](https://gitee.com/fatseven/KLinePlayground) | PyWebView + Flask + Lightweight Charts，A 股 K 线复盘 | 需要 Python 后端与 pip 依赖，打出来的包几十 MB，还要维护 Flask 进程 |
| [natlee/stock-trading-simulation](https://natlee.github.io/projects/stock-trading-simulation/) | 撮合引擎 + 机器人交易者，Next.js | 面向美股/虚拟标的，非 A 股规则（T+1、涨跌停、印花税），且需 Node 构建链 |

最终形态是「Swift 壳 + 原生行情层 + 自绘 Canvas 图表」：安装包 1 MB 级、无后台进程、
断网也能打开已有账户继续看历史，代价是图表交互比 TradingView 系库朴素一些。

## 已知限制

- 行情为腾讯公开接口（延迟约 3~5 秒，非逐笔 Level-2），接口变动会导致取不到数据，页头会显示「行情连接失败」
- 撮合是简化模型：限价单按委托价成交，不排队、不模拟滑点与部分成交
- 费用按 2023 年后的标准（印花税千 0.5 单边）；不含规费、最低 5 元佣金的券商差异
- 仅 A 股 / ETF / 指数，不支持融资融券、可转债、期权
- 纯本地单机，多设备不同步；**不构成任何投资建议**

## 许可

MIT
