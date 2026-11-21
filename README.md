# 观市 · A股资金与情绪监控系统

基于 [PRD.md](PRD.md) 开发的源码部署版市场监控平台。采用 React + TypeScript + Vite + ECharts、FastAPI、SQLAlchemy 和 APScheduler，支持 PostgreSQL；本地开发可使用 SQLite。

当前版本为 **0.1：免费真实数据预览版**。完整需求及尚未完成的项目见 [实现清单](docs/IMPLEMENTATION.md)。未配置数据源、样本不足或接口失败时显示缺失状态，不生成演示行情。

## 环境要求

- Python 3.12 或以上。
- Node.js 22 或以上及 npm。
- PostgreSQL 15 或以上（正式使用推荐）；SQLite 无需额外安装。
- 能够访问新浪、腾讯和东方财富的公开数据接口；免费预览不需要注册或 Token。

部署直接使用源码、Python 虚拟环境及前端构建产物，无需容器环境。

## Windows 快速启动

在仓库根目录执行：

```powershell
./scripts/setup.ps1
```

如默认 `python` 不可用，显式指定 Python 路径：

```powershell
./scripts/setup.ps1 -Python 'D:\software\Anaconda\python.exe'
```

编辑根目录 `.env`。首次安装会从 `.env.example` 创建文件，已有文件不会覆盖。然后在两个终端分别启动：

```powershell
./scripts/start-backend.ps1
```

```powershell
./scripts/start-frontend.ps1
```

访问前端 `http://127.0.0.1:5173`，API 文档为 `http://127.0.0.1:8000/docs`。

## 环境变量

敏感值仅由后端读取，`.env` 已被 Git 忽略。修改后需要重启后端；修改 `APP_HOST` / `APP_PORT` 后也需要重启前端，开发代理会读取根目录配置。

| 变量 | 默认值 / 用途 |
| --- | --- |
| `DATABASE_URL` | `sqlite:///./data/market.db`，相对路径按仓库根目录解析 |
| `TUSHARE_ENABLED` | `false`；免费预览默认关闭付费权限接口 |
| `TUSHARE_TOKEN` | 免费预览可留空；启用可选增强时用于全市场历史补录、两融、ETF |
| `ETF_CODES` | 明确监控的境内股票 ETF 代码列表，逗号分隔 |
| `APP_USERNAME` / `APP_PASSWORD` | 可选 HTTP Basic 认证，启用时两项均需填写 |
| `AKSHARE_ENABLED` | `true`；公开接口无需 Token |
| `SCHEDULER_ENABLED` | `true`；启动单实例调度 |
| `COLLECT_INTERVAL_SECONDS` | `60`；最小 30 秒 |
| `PROVIDER_TIMEOUT_SECONDS` | `90`；AkShare 子进程硬超时 / HTTP 请求超时 |
| `PROVIDER_RETRIES` | `2`；失败指数退避重试 |
| `CORS_ORIGINS` | 默认允许 localhost 和 127.0.0.1 的 5173 端口 |
| `APP_HOST` / `APP_PORT` | `127.0.0.1` / `8000` |

PostgreSQL 连接格式：

```dotenv
DATABASE_URL=postgresql+psycopg://market:YOUR_PASSWORD@127.0.0.1:5432/market
```

请先创建数据库和专用用户。首次启动会创建当前版本的数据表，不会修改已有表结构；升级现有数据库前需备份并编写对应迁移。

## 首次采集

1. 无需填写 Token，默认启用免费公开数据，`TUSHARE_ENABLED=false`。
2. 打开“数据中心”，点击“一键采集免费数据”。任务逐步显示结果，单个公开接口失败不会抹掉已取到的行情。
3. 交易日历来自新浪，覆盖范围之外不会按周末规则推算。腾讯报价包含原始日期，休市时可采集最近交易日的股票与主要指数快照。
4. 东方财富的资金流、涨跌停池和龙虎榜按实际接口可用性采集；行业与概念板块仍限当前已确认交易日。
5. 免费版从每日快照逐渐积累历史；综合评分仍需要足够的同来源样本与因子覆盖，缺失时显示空值。
6. 全市场复权历史补录、两融与 ETF 暂保留为可选增强。确有需要时配置 `TUSHARE_ENABLED=true` 和具有相应接口权限的 Token；这些功能不影响免费预览。

命令行也可在 `backend` 目录执行 `../.venv/Scripts/python.exe -m app.cli preview`。

腾讯全市场快照会校验分页总数、重复代码、报价时间和成交额单位（万元转元）。过期报价会剔除，最近交易日覆盖不足 95% 时拒绝入库。公开数据接口可能限流或变更，免费不代表可用性保证。

Tushare 权限取决于账户和接口。Token 有效不等于拥有全部接口权限；错误会显示在采集日志中。实时接口在休市日拒绝将上次交易日行情重新标记为今天。

情绪温度默认需至少 60 个同来源、同公式、可比历史样本；覆盖率不足 80% 时暂停输出。盘中与历史同分钟快照对比，不以历史全天成交额替代盘中样本。历史补录不会生成追溯告警，也不代表历史时刻已能获取补录数据。

## 源码部署

Windows 上完成安装及 `.env` 配置后：

```powershell
./scripts/build.ps1
./scripts/start-backend.ps1
```

后端同时提供构建后的前端和 API，访问 `http://127.0.0.1:8000`。构建完成后再启动后端，才能加载前端静态文件。

Linux / macOS 可使用等价命令：

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
cp -n .env.example .env
cd frontend
npm ci
npm run build
cd ../backend
../.venv/bin/python -m app.cli serve
```

服务使用一个进程运行，避免多实例重复调度。公网部署时配置 `APP_USERNAME` 和 `APP_PASSWORD`，由 Nginx / Caddy 提供 HTTPS；反向代理需转发 `Authorization` 并支持 `/ws/market` 的 WebSocket Upgrade。同源访问时无需增加 CORS 来源。

使用系统服务管理器保持进程运行；SQLite 备份应在停服后复制 `data/market.db`，PostgreSQL 使用 `pg_dump`。`data/` 和 `.env` 均不提交 Git。

## 命令行与验证

以下命令在 `backend` 目录运行，Windows 使用 `../.venv/Scripts/python.exe`，其他系统使用 `../.venv/bin/python`：

```powershell
../.venv/Scripts/python.exe -m app.cli init-db
../.venv/Scripts/python.exe -m app.cli collect calendar
../.venv/Scripts/python.exe -m app.cli collect stocks
../.venv/Scripts/python.exe -m app.cli backfill 2026-01-01 2026-11-19
../.venv/Scripts/python.exe -m pytest
```

前端验证：在 `frontend` 目录运行 `npm run build`，同时执行 TypeScript 检查与生产构建。自动化测试使用隔离数据库和固定测试样本，不访问真实数据源，也不向业务数据库插入测试行情。

## 工程结构

```text
backend/app/
  config.py          环境变量与运行配置
  db.py              数据集、任务日志、设置、公式版本和信号存储
  providers/         AkShare 隔离调用、Tushare HTTP 适配
  service.py         采集、补录、数据质量与计算编排
  indicators.py      纯函数指标计算
  signals.py         预设与自定义阈值规则、冷却与去重
  main.py            REST API、WebSocket、调度与静态文件服务
  cli.py             源码运行入口
backend/tests/       计算边界与 API 集成测试
frontend/src/        看板、图表、数据中心、规则和设置交互
scripts/             Windows 安装、开发启动与构建脚本
docs/                当前实现范围和数据口径
PRD.md               完整产品需求
.env.example         可提交的环境变量模板
.env                 本地配置，等待填写，不提交
```

接口参考：[AkShare 行情](https://akshare.akfamily.xyz/data/stock/stock_quote.html)、[Tushare 交易日历](https://tushare.pro/document/2?doc_id=26)、[两融](https://tushare.pro/document/2?doc_id=58)、[ETF 份额规模](https://tushare.pro/document/2?doc_id=408)。本版本锁定 AkShare 1.20.65，并已适配指数与资金流接口的新名称。
