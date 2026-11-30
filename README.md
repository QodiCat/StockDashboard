# 股票数据看板

## 前端一键更新（本地服务）

在项目根目录启动服务，无需安装依赖（Node.js 22 或更新版本）：

```powershell
node scripts/serve-dashboard.mjs
```

打开 `http://127.0.0.1:5173`，点击页面顶部的 **一键更新全部数据**。已有服务需要重启以加载新接口。

一键更新现已包含第五步“成交额与ETF净值计算”：

- 融资买入占A股成交额：按两融实际日期请求沪、深、京交易所历史日度成交额，沪市取主板A＋科创板，深市取主板A股＋创业板A股，北交所取股票日报成交金额；统一为元后计算各市场及合计比例。融资买入额沿用来源汇总，含可融资ETF等；分母为A股成交额，页面明确展示该口径，不称作融资标的内部成交占比。交易所暂不可用时只接受同日、完整市场行情缓存。
- ETF估算净流入：上交所11个交易日份额与天天基金历史单位净值逐基金、逐日匹配，按每日份额变化×10000×当日单位净值估算；5/10日逐日相加。净值缺失、基期缺失、已识别分红/折算及净值跳变的记录留空；合计只覆盖完整匹配基金，明确展示覆盖数量和“部分合计”，不把缺失记成0。
- ETF表格展示最新单位净值、区间估算净流入和缺失原因，支持1/5/10日切换及金额排序。`financing-ratios.csv`、`etf-flows.csv`提供计算明细。金额是估算，非实际申赎现金流；未识别的公司行动仍可能影响估算。
- 原始成交额和净值响应保存在 `data/derived/`（或任务目录内的同名目录）；净值使用有期限的本地缓存，不完整日期下次更新会重新请求。新增输入批次未匹配时不沿用旧指标。
- 如只需为当前快照补算，可执行 `node scripts/fetch-derived-metrics.mjs`，随后点击“重新加载快照”。

- 依次采集板块资金（行业/概念/地域 × 今日/5日/10日）、四市场两融、ETF份额和市场情绪。页面显示各模块进度，可能需要数分钟；每个模块最多运行15分钟。
- 后端通过 `POST /api/update` 启动任务，通过 `GET /api/update/status` 返回状态。同一服务进程只运行一个任务，重复点击返回已有任务；刷新页面会恢复进度。关闭页面不取消采集，关闭服务会中断任务。
- 在 `data/update-runs/<任务ID>/` 中采集及校验，成功后更新前端快照和CSV。部分来源失败时，发布成功模块并保留失败模块的上次数据；全部失败或校验失败时保留原快照。各模块仍显示源站实际披露日期，不会用采集日期冒充交易日期。
- 更新成功后自动刷新图表与两融明细；网络查询暂时失败时继续查询状态。“重新加载快照”仍仅重新读取已保存的数据。
- 服务只监听本机，更新接口拒绝跨站请求。采集子进程继承启动服务时的网络及代理环境；如需代理，请在启动服务前按下文配置。
- 当前实现适用于本地服务。已托管的静态页面缺少在线更新后端，不能执行本机采集脚本；本次没有重新发布托管站点。

一键更新的原始批次保存在 `data/update-runs/` 内；原有命令行 `sync-dashboard-data.mjs` 仍只扫描手动采集的 `data/eastmoney/`、`data/sse-etf/`、`data/sentiment/`，请勿用旧批次覆盖刚更新的快照。

验证：`node --test tests/*.test.mjs`。更新任务、HTTP接口、失败保留和前端状态交互采用离线模拟来源验证；真实源站可用性取决于运行时网络。当前浏览器预览通道不可用，未完成实际视觉核验。

## 两大前端板块

托管看板：https://stock-dashboard-margin-qodi.qodicat.chatgpt.site（保持私人访问）。

- **资金流向**：行业、概念、地域主力资金的今日/5日/10日榜单，支持搜索、排序、分页、排名图和CSV下载；保留四市场两融的1/3/5/10日图表与明细；ETF模块展示938只基金的1/5/10日份额净变化、基期缺失状态及历史CSV。
- **市场情绪**：涨跌停家数、封板率、炸板率、连续涨停高度、涨跌家数比和一年新高/新低家数；展示封板与炸板分布、上涨/下跌/平盘分布、连板梯队、可搜索分页股票名单和CSV下载。
- 融资买入占比和ETF估算净流入现已接入同日成交额与基金单位净值；缺失记录单独显示原因与覆盖数量。未用融资余额占市值比替代买入占比，也未直接把份额数量作为金额。
- 每个模块显示各自披露/更新日期：板块和情绪目前为2026-11-27，两融及ETF为2026-11-26。板块日期取上游 `f124`，不把抓取日期当作交易日期；顶部主力资金卡是行业榜首，不是全市场合计。

抓取数据后执行一次同步，将本地完整数据接入前端：

```powershell
node scripts/sync-dashboard-data.mjs
node scripts/serve-dashboard.mjs
```

同步程序自动选择最新完整数据批次，生成 `frontend/dist/data/dashboard.json` 及网页下载文件。页面“重新加载快照”重新读取该文件，不代表重新抓取全部源站；两融保留“更新当前市场”实时请求。公开托管内容更新需要将最新前端同步至 `frontend/.sites-checkout/` 并使用同一Site项目重新发布。

本次通过数据模型、周期字段、上游日期、未知值、完整性、下载链接和HTTP服务检查；浏览器访问通道不可用，原生Edge状态捕获也未成功，尚未完成实际视觉及交互核验。

```powershell
node --test tests/dashboard.test.mjs tests/fetch-margin.test.mjs tests/fetch-sentiment.test.mjs
```

## 当天市场情绪指标

```powershell
node scripts/fetch-sentiment.mjs
```

默认使用北京时间当天日期；`--date YYYY-MM-DD` 指定核验日期，`--out data/sentiment` 指定本地目录。涨跌行情和一年新高新低榜只提供源站当前快照，脚本要求所有来源日期与请求日期一致，不会把前一交易日冒充当天。

结果保存至 `data/sentiment/<日期>_<UTC抓取时间>/`：`summary.csv/json` 为指标汇总，`raw.json` 为实际接口响应和新高新低原始网页；`limit_up_pool.csv`、`lower_limit_pool.csv`、`open_limit_pool.csv` 分别为涨停、跌停、炸板名单，`ladder.csv` 为连续涨停梯队，`breadth.csv` 为完整涨跌行情，`year_high.csv`、`year_low.csv` 为一年新高新低明细。数据目录已加入 `.gitignore`。

| 指标 | 数据及口径 |
| --- | --- |
| 涨停家数 / 跌停家数 | [同花顺涨停复盘](https://data.10jqka.com.cn/datacenterph/limitup/limtupInfo.html)默认 `HS,GEM2STAR` 股池，包含沪深主板、创业板、科创板；不含北交所，ST及新股采用供应商默认筛选。完整分页名单与源站汇总交叉核对。 |
| 封板率 | 涨停家数 ÷（涨停家数＋炸板家数）×100%。使用同源、同筛选股池；与源站当日汇总封板率核对。 |
| 炸板率 | 炸板家数 ÷（涨停家数＋炸板家数）×100%。炸板指当日触板但最终未封住；涨停与炸板名单不得重叠，回封后收盘涨停不算炸板股。不是把所有开板次数相加。 |
| 连板高度 | 同花顺连续涨停梯队的最大 `height`，并与每股 `continue_num` 核对；首板=1。`9天7板`不代表连续7板，不能代替连板高度。 |
| 涨跌家数比 | [东财条件选股](https://data.eastmoney.com/xuangu/)沪深京A股行情，含ST；剔除无成交、价格或涨跌幅缺失者。上涨家数÷下跌家数，平盘单独记录，分母为0时数值留空并注明原因。 |
| 新高 / 新低家数 | 同花顺[一年新高榜](https://data.10jqka.com.cn/rank/cxg/board/2/)及[一年新低榜](https://data.10jqka.com.cn/rank/cxd/board/2/)，请求参数 `board=2`，含ST；沿用原站样本和极值判定，不另行宣称为严格52周或252个交易日的复算。 |

这些指标的样本范围不同，范围在汇总文件逐项标注。比率不跨来源混用分子、分母；源站当前页没有完整披露的一年极值复权、等值判定细节也不自行补造。

2026-11-27 实测收盘结果：涨停413家、跌停0家、炸板41家，封板率90.97%、炸板率9.03%，最高连续6板（克来机电603960）。涨跌原始行情5581条，剔除5条无有效交易记录，上涨5382家、下跌181家、平盘13家，涨跌家数比29.7348；原站一年新高榜10家、一年新低榜5家。抓取时刻和原始响应随结果归档。

```powershell
node --test tests/fetch-sentiment.test.mjs
```

## 上交所 ETF 份额与流向指标（本地下载）

来源为[上交所 ETF 规模页面](https://www.sse.com.cn/market/funddata/volumn/etfvolumn/)，接口及字段依据其[页面脚本](https://www.sse.com.cn/xhtml/home/2021public/querySearch/search_fundData_2021.js)。该页提供清算后的 ETF 总份额（万份），不提供基金净值或金额净流入。

```powershell
node scripts/fetch-sse-etf.mjs
node scripts/fetch-sse-etf.mjs --date 2026-11-26
```

默认下载最新披露日起的11个有效交易日，保存到 `data/sse-etf/<UTC运行时间>/`，包含：

- `latest.csv`：最新 ETF 总份额、基金简称和扩位简称，以及 1/5/10 日基期日期、份额净变化和说明。
- `history.csv`：11个交易日的官方份额记录，单位保留万份。
- `indicators.json`：机器可读指标、来源、单位和计算口径。
- `raw.json`：保留实际查询地址、官方原始响应及扩位简称响应，包括无数据日期的查询记录。
- `metadata.json`：抓取时间、披露日期、每日条数和基期缺失计数。

份额净变化按“期末总份额－基期总份额”计算，使用有效交易日快照定位1/5/10日基期。未做份额折算等公司行动调整，不能直接认定为净申购，更不能作为金额净流入；金额估算需要另行匹配日期一致的基金净值。本脚本不生成未经验证的金额数据。新上市或基期缺失的基金留空，不能按基期0份计算。只覆盖此上交所页面，不包含深交所 ETF，交易型货币基金为原站另一页面。

若上交所查询节点直连超时，可在已配置代理的终端使用 Node 的环境代理支持（本机 Node 24.8.0 已验证），例如：

```powershell
$env:NODE_USE_ENV_PROXY = '1'
$env:HTTPS_PROXY = 'http://127.0.0.1:10808' # 改为实际可用的本地HTTP代理
node scripts/fetch-sse-etf.mjs
```

2026-11-27 已下载验证：最新披露日2026-11-26，共938只ETF；11个交易日覆盖2026-11-12至2026-11-26。数据目录已加入 `.gitignore`。

```powershell
node --test tests/fetch-sse-etf.test.mjs
```

## 融资融券前端

根据[东方财富融资融券页面](https://data.eastmoney.com/rzrq/sh.html)实现，数据接口和字段依据其[页面脚本](https://data.eastmoney.com/newstatic/js/rzrq/default.js)。支持全部、沪市、深市、京市，以及 1日、3日、5日、10日区间。界面采用市场标签、区间按钮、红涨绿跌柱图、紫色收盘线和可切换的融资融券指标，并提供日期缩放、分页明细和 CSV 导出。不同单位使用独立坐标轴。

在项目根目录执行：

```powershell
node scripts/fetch-margin.mjs
node scripts/serve-dashboard.mjs
```

浏览器打开 `http://127.0.0.1:5173`。前端源文件在 `frontend/dist/`，无需安装依赖。

托管看板：https://stock-dashboard-margin-qodi.qodicat.chatgpt.site（私人站点）。Sites 发布副本位于已忽略的 `frontend/.sites-checkout/`；更新发布前需将 `frontend/dist/` 的最新内容同步到该副本，并保留同一项目 ID。

- 抓取默认包含四个市场最近 240 个交易日的全部原始字段；`--days 0` 可抓取接口可用的全部历史，`--days 60` 可限定交易日数。
- 原始响应、分页地址、抓取时间和每个市场的 1/3/5/10 日 CSV 保存到 `data/eastmoney/rzrq/<UTC运行时间>/`，默认共 4 个 JSON、16 个 CSV。
- 只有四个市场均成功时才更新 `frontend/dist/data/latest.json`，避免部分失败覆盖完整快照。此快照随前端保存，页面打开即能展示真实数据。
- 默认显示沪市 3日区间、最近60个交易日，可切换60/120/240天。“导出 CSV”导出所选市场、区间和显示范围的所有记录，金额单位保留元，融券数量保留股。
- “更新当前市场”通过原站支持的 JSONP 读取最新240条数据。网络失败时保留当前数据；浏览器更新仅保留在当前会话，重新抓取脚本可持久更新本地快照，托管版本需重新发布快照。
- 1日包含融资余额、融资融券余额、融资净买入等日度值；3/5/10日直接使用接口的 `RZMRE{n}D`、`RZCHE{n}D`、`RZJME{n}D`、`RQMCL{n}D`、`RQCHL{n}D`、`RQJMG{n}D`、`ZDF{n}D`，不把余额相加。收盘指数为 `NEW`，分别对应沪深300、上证指数、深证成指、北证50。
- 两融数据按披露日期更新，不能保证交易日当天已披露；页面显示实际最新日期和抓取时间。2026-11-27 实测四个市场各取得240条，最新披露日2026-11-26。浏览器预览通道当前不可用，尚未完成实际浏览器视觉及交互核验。
- 图表库为原页面使用的 ECharts 4.8.0，保存于 `frontend/dist/assets/echarts.min.js`，随附官方 LICENSE 和 NOTICE。

验证命令：

```powershell
node --test tests/fetch-eastmoney.test.mjs tests/fetch-margin.test.mjs
```

## 板块资金流向抓取

抓取行业、概念、地域板块的**今日、5日、10日资金流向**，按各周期主力净流入降序排列，自动翻页。默认一次抓取全部 9 组数据。

## 运行

需要 Node.js 22 或更新版本，无第三方依赖。在本项目目录打开终端：

```powershell
node scripts/fetch-eastmoney.mjs
```

仅抓取概念板块的全部周期，或先取每类每个周期前 10 条：

```powershell
node scripts/fetch-eastmoney.mjs --type concept
node scripts/fetch-eastmoney.mjs --limit 10
```

也可只抓取某个周期：

```powershell
node scripts/fetch-eastmoney.mjs --period today
node scripts/fetch-eastmoney.mjs --period 5d
node scripts/fetch-eastmoney.mjs --type concept --period 10d
```

`--type` 支持 `all`（默认）、`industry`、`concept`、`region`。
`--period` 支持 `all`（默认，全部三个周期）、`today`、`5d`、`10d`。
`--limit 0` 表示全部（默认）；`--out 目录` 指定输出目录。

## 输出

成功后写入 `data/eastmoney/<本次运行UTC时间>/`，每类每个周期生成一个 CSV 和一个 JSON，默认共 18 个文件。
今日文件沿用 `industry.csv/json`、`concept.csv/json`、`region.csv/json`；5日文件为 `industry-5d.csv/json` 等，10日文件为 `industry-10d.csv/json` 等。
CSV 使用 UTF-8 BOM，Excel 可直接打开，包含“统计周期”列；JSON 的 `period` 标记周期，并保留接口响应、实际分页地址和抓取时间。

字段包括板块代码、名称、所选周期涨跌幅、主力/超大单/大单/中单/小单净流入及占比、所选周期主力净流入最大股、数据更新时间和抓取时间。
金额单位为元；占比保留百分数数值（例如 5.2 表示 5.2%）；缺失值在 CSV 中留空，JSON 保留原值。
记录时间使用北京时间，文件夹名称使用 UTC；抓取时间不等同于数据所属交易日，休市期间可能返回最近交易日的数据。

## 数据来源与限制

- [行业板块](https://data.eastmoney.com/bkzj/hy.html)、[概念板块](https://data.eastmoney.com/bkzj/gn.html)、[地域板块](https://data.eastmoney.com/bkzj/dy.html)。
- 接口及参数依据[页面脚本](https://data.eastmoney.com/newstatic/js/bkzj/list.js)：行业 `m:90 s:4`，概念 `m:90 t:3`，地域 `m:90 t:1`。
- 今日使用 `stat=1`、`f62` 排序；5日使用 `stat=5`、`f164` 排序；10日使用 `stat=10`、`f174` 排序。涨跌幅、各类资金流和最大股也使用对应周期字段，JSON 保留这些原始字段名。
- 请求间隔 1 秒，每页最多尝试 3 次。默认节点 `push2.eastmoney.com` 超时或响应异常时，自动切换至东方财富备用节点 `82.push2.eastmoney.com`；后续分页及其他类别优先复用成功节点。重试时输出节点及失败原因，JSON 记录实际响应节点的分页地址。
- 所有节点均失败时会提示检查网络、防火墙或代理设置。某一类别的某个周期失败时会报告错误并继续其他组合，程序以非零状态退出；失败组合不生成数据文件。
- 这是动态网页使用的接口，地址、字段或访问策略可能调整。2026-11-27 已完成三个周期的真实数据端到端验证：默认节点连接超时后自动切换备用节点，每个周期均完整抓取行业 128 条、概念 562 条、地域 31 条，共生成 18 个 CSV/JSON 文件，并核对周期字段和板块集合。数量会随上游调整而变化。
- 分页并非同一时刻的原子快照。交易时段排序可能变化；脚本检测到重复或总数变化时会报错，建议收盘后运行。
- 5日、10日与网页同名选项一致，是最近交易日窗口的累计指标，每个板块每个周期一条记录；不提供逐日明细或指定历史日期查询。

离线验证（使用模拟响应，不访问网站）：

```powershell
node --test tests/fetch-eastmoney.test.mjs
```
