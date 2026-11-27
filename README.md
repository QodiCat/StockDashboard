# 东方财富板块资金流向抓取

抓取行业、概念、地域板块的**当日资金流向快照**，按主力净流入降序排列，自动翻页。

## 运行

需要 Node.js 22 或更新版本，无第三方依赖。在本项目目录打开终端：

```powershell
node scripts/fetch-eastmoney.mjs
```

仅抓取概念板块，或先取每类前 10 条：

```powershell
node scripts/fetch-eastmoney.mjs --type concept
node scripts/fetch-eastmoney.mjs --limit 10
```

`--type` 支持 `all`（默认）、`industry`、`concept`、`region`。
`--limit 0` 表示全部（默认）；`--out 目录` 指定输出目录。

## 输出

成功后写入 `data/eastmoney/<本次运行UTC时间>/`，每类生成一个 CSV 和一个 JSON。
CSV 使用 UTF-8 BOM，Excel 可直接打开；JSON 保留接口响应、分页地址和抓取时间。

字段包括板块代码、名称、今日涨跌幅、主力/超大单/大单/中单/小单净流入及占比、主力净流入最大股、数据更新时间和抓取时间。
金额单位为元；占比保留百分数数值（例如 5.2 表示 5.2%）；缺失值在 CSV 中留空，JSON 保留原值。
记录时间使用北京时间，文件夹名称使用 UTC；抓取时间不等同于数据所属交易日，休市期间可能返回最近交易日的数据。

## 数据来源与限制

- [行业板块](https://data.eastmoney.com/bkzj/hy.html)、[概念板块](https://data.eastmoney.com/bkzj/gn.html)、[地域板块](https://data.eastmoney.com/bkzj/dy.html)。
- 接口及参数依据[页面脚本](https://data.eastmoney.com/newstatic/js/bkzj/list.js)：行业 `m:90 s:4`，概念 `m:90 t:3`，地域 `m:90 t:1`。
- 请求间隔 1 秒，每页最多尝试 3 次。默认节点 `push2.eastmoney.com` 超时或响应异常时，自动切换至东方财富备用节点 `82.push2.eastmoney.com`；后续分页及其他类别优先复用成功节点。重试时输出节点及失败原因，JSON 记录实际响应节点的分页地址。
- 所有节点均失败时会提示检查网络、防火墙或代理设置。单类失败会报告错误并继续其他类别，程序以非零状态退出；失败类别不生成数据文件。
- 这是动态网页使用的接口，地址、字段或访问策略可能调整。2026-11-27 已完成真实数据端到端验证：默认节点连接超时后自动切换备用节点，完整抓取行业 128 条、概念 562 条、地域 31 条，并生成 CSV 和 JSON。数量会随上游调整而变化。
- 分页并非同一时刻的原子快照。交易时段排序可能变化；脚本检测到重复或总数变化时会报错，建议收盘后运行。
- 当前脚本抓取当日快照，不提供指定历史日期查询。

离线验证（使用模拟响应，不访问网站）：

```powershell
node --test tests/fetch-eastmoney.test.mjs
```
