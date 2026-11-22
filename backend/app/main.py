import asyncio
import base64
import csv
import hashlib
import io
import json
import secrets
from contextlib import asynccontextmanager
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Literal

from apscheduler.schedulers.background import BackgroundScheduler
from fastapi import BackgroundTasks, Depends, FastAPI, HTTPException, Query, Request, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.requests import HTTPConnection
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select

from .config import ROOT, config
from .db import Base, Dataset, Session, Setting, SignalEvent, SignalRule, TaskLog, engine
from .service import (DEFAULTS, LOCK, TASKS, backfill, calendar_day, disclosure_date, envelope, latest, now_cn,
                      recalculate, records, run_task, settings, structure_data, free_preview, task_enabled)
from .signals import seed


def authorized(header):
    if not config.username and not config.password:
        return True
    if not config.username or not config.password:
        return False
    try:
        scheme, token = header.split(' ', 1)
        user, password = base64.b64decode(token).decode().split(':', 1)
        return scheme.lower() == 'basic' and secrets.compare_digest(user, config.username) and secrets.compare_digest(password, config.password)
    except (ValueError, UnicodeError):
        return False


def auth(request: HTTPConnection):
    if not authorized(request.headers.get('authorization', '')):
        raise HTTPException(401, '需要登录', headers={'WWW-Authenticate': 'Basic realm="Market Intelligence"'})


def scheduled_tick():
    day = calendar_day()
    if day is None:
        run_task('calendar')
        day = calendar_day()
    if not day or not day['open']:
        return
    clock = now_cn().strftime('%H:%M')
    if '08:30' <= clock < '09:15':
        previous = disclosure_date()
        for task in ('margin', 'etf'):
            if not task_enabled(task):
                continue
            if latest(task, previous) is None:
                run_task(task, previous)
    elif '09:30' <= clock <= '11:30' or '13:00' <= clock <= '15:00':
        for task in ('stocks', 'indices', 'limit_up', 'limit_down', 'broken', 'main', 'sectors', 'concepts'):
            run_task(task)
    elif '16:00' <= clock < '19:00':
        for task in TASKS:
            if task == 'calendar' or not task_enabled(task):
                continue
            with Session() as db:
                done = db.scalar(select(TaskLog).where(TaskLog.task == task, TaskLog.status == 'ok').order_by(TaskLog.id.desc()).limit(1))
                if done and done.created_at.date() == datetime.now().date():
                    row = latest(task)
                    if row and row.is_final and row.trade_date == day['date']:
                        continue
            run_task(task)


@asynccontextmanager
async def lifespan(app):
    Base.metadata.create_all(engine)
    seed()
    scheduler = BackgroundScheduler(timezone='Asia/Shanghai')
    if config.scheduler:
        scheduler.add_job(scheduled_tick, 'interval', seconds=config.interval, max_instances=1, coalesce=True)
        from .history_backfill import backfill_recent
        scheduler.add_job(backfill_recent, 'cron', hour=18, minute=30, max_instances=1, coalesce=True)
        scheduler.start()
    yield
    if scheduler.running:
        scheduler.shutdown(wait=False)


app = FastAPI(title='A股资金与情绪监控系统', version='0.1.0', lifespan=lifespan,
              dependencies=[Depends(auth)])
app.add_middleware(CORSMiddleware, allow_origins=config.origins, allow_credentials=True,
                   allow_methods=['GET', 'POST', 'PUT'], allow_headers=['Content-Type', 'Authorization'])


@app.get('/api/v1/health')
def health():
    with Session() as db:
        db.execute(select(1))
    return {'status': 'ok', 'time': now_cn().isoformat(), 'calendar': calendar_day()}


@app.get('/api/v1/market/overview')
@app.get('/api/v1/funds/overview')
@app.get('/api/v1/sentiment/overview')
@app.get('/api/v1/structure/breadth')
def overview():
    row = latest('summary')
    result = envelope(row)
    reference = latest('reference_summary')
    if row and reference:
        reference_data = dict(reference.payload)
        funded = next((r for r in reversed(records('reference_summary', final=True))
                       if r.payload['funds']['value'] is not None), None)
        reference_data['funds_available'] = {'trade_date': funded.trade_date, 'score': funded.payload['funds']} if funded else None
        result['data'] = {**row.payload, 'history_reference': reference_data}
    return result


@app.get('/api/v1/market/history/reference')
def reference_history(limit: int = Query(120, ge=1, le=250)):
    rows = records('reference_summary', final=True)[-limit:]
    return envelope(rows[-1] if rows else None, {'rows': [r.payload for r in rows]})


@app.get('/api/v1/market/indices')
def indices():
    row = latest('indices')
    codes = {'000001', '399001', '399006', '000688', '899050', '000016', '000300', '000905', '000852', '932000'}
    return envelope(row, {'rows': [r for r in row.payload['rows'] if r['code'] in codes]} if row else None)


@app.get('/api/v1/market/history')
@app.get('/api/v1/sentiment/history')
def history(start: date | None = None, end: date | None = None, limit: int = Query(250, ge=1, le=1000), source: Literal['auto', 'akshare', 'tencent', 'tushare'] = 'auto'):
    rows = records('summary', start.isoformat() if start else None, end.isoformat() if end else None, final=True)
    selected = next((s for s in ('tencent', 'akshare', 'tushare') if any(s in r.source for r in rows)), 'akshare') if source == 'auto' else source
    rows = [r for r in rows if selected in r.source][-limit:]
    return {'data': [{'trade_date': r.trade_date, **r.payload} for r in rows], 'status': 'ok' if rows else 'missing',
            'source': 'indicator-engine/v1', 'data_time': rows[-1].data_time if rows else None, 'error': None}


@app.get('/api/v1/market/history/export')
def export(start: date | None = None, end: date | None = None):
    rows = history(start, end, 1000)['data']
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(['trade_date', 'emotion', 'funds', 'formula_version', 'turnover', 'advancing', 'declining', 'limit_up', 'limit_down'])
    for r in rows:
        writer.writerow([r['trade_date'], r['emotion']['value'], r['funds']['value'], r['formula_version'],
                         *[r['metrics'].get(k) for k in ('turnover', 'advancing', 'declining', 'limit_up', 'limit_down')]])
    return Response('\ufeff' + output.getvalue(), media_type='text/csv; charset=utf-8',
                    headers={'Content-Disposition': 'attachment; filename="market-history.csv"'})


@app.get('/api/v1/funds/main')
def main_funds():
    rows = records('main')[-250:]
    return envelope(rows[-1] if rows else None, {'rows': [{'trade_date': r.trade_date, **r.payload} for r in rows]})


@app.get('/api/v1/funds/margin')
def margin():
    return envelope(latest('margin'))


@app.get('/api/v1/funds/etf')
def etf():
    return envelope(latest('etf'))


@app.get('/api/v1/funds/northbound')
def northbound():
    return {'data': None, 'status': 'unavailable', 'error': '北向成交活跃度适配器尚未实现；不输出实时净买入估计', 'source': None, 'data_time': None}


@app.get('/api/v1/sentiment/limit-up')
def limit_up():
    return envelope(latest('limit_up'))


@app.get('/api/v1/sentiment/limit-down')
def limit_down():
    return envelope(latest('limit_down'))


@app.get('/api/v1/sentiment/broken')
def broken():
    return envelope(latest('broken'))


@app.get('/api/v1/sentiment/ladder')
def ladder():
    row = latest('limit_up')
    return envelope(row, {'rows': [{'boards': n, 'stocks': [s for s in row.payload['rows'] if s.get('boards') is not None and min(s['boards'], 6) == n]} for n in range(1, 7)]} if row else None)


@app.get('/api/v1/sectors/ranking')
def sector_ranking(classification: Literal['industry', 'concept'] = 'industry',
                   sort: Literal['main_net', 'change_pct', 'main_ratio'] = 'main_net', descending: bool = True):
    row = latest('sectors' if classification == 'industry' else 'concepts')
    if not row:
        return envelope(None)
    valid = sorted([r for r in row.payload['rows'] if r.get(sort) is not None], key=lambda r: r[sort], reverse=descending)
    missing = [r for r in row.payload['rows'] if r.get(sort) is None]
    return envelope(row, {**row.payload, 'rows': valid + missing})


@app.get('/api/v1/sectors/rotation')
def rotation(classification: Literal['industry', 'concept'] = 'industry', limit: int = Query(20, ge=1, le=250)):
    rows = records('sectors' if classification == 'industry' else 'concepts', final=True)[-limit:]
    return envelope(rows[-1] if rows else None, {'rows': [{'trade_date': r.trade_date, **r.payload} for r in rows]})


@app.get('/api/v1/sectors/{sector_id}')
def sector_detail(sector_id: str):
    row = latest('sectors')
    item = next((r for r in row.payload['rows'] if r['code'] == sector_id), None) if row else None
    if item is None:
        raise HTTPException(404, '板块暂无数据')
    return envelope(row, item)


@app.get('/api/v1/structure/moving-average')
@app.get('/api/v1/structure/high-low')
def market_structure():
    return envelope(latest('stock_daily'), {'rows': structure_data(), 'adjustment': '收盘价 × 复权因子'})


@app.get('/api/v1/stocks')
def stocks(q: str = '', page: int = Query(1, ge=1), page_size: int = Query(50, ge=1, le=200)):
    row = latest('stocks')
    items = [r for r in row.payload['rows'] if q.lower() in (r['code'] + r['name']).lower()] if row else []
    return envelope(row, {'rows': items[(page-1)*page_size:page*page_size], 'total': len(items), 'page': page})


@app.get('/api/v1/stocks/{code}/kline')
def kline(code: str):
    rows = [{'trade_date': r.trade_date, **s} for r in records('stock_daily')[-250:] for s in r.payload['rows'] if s['code'].split('.')[0] == code]
    return envelope(latest('stock_daily'), {'rows': rows})


@app.get('/api/v1/stocks/{code}')
def stock_detail(code: str):
    row = latest('stocks')
    item = next((r for r in row.payload['rows'] if r['code'] == code), None) if row else None
    if item is None:
        raise HTTPException(404, '股票暂无数据')
    return envelope(row, item)


class RuleInput(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    metric: Literal['emotion', 'funds', 'seal_rate', 'ladder_height', 'advance_ratio', 'main_5d', 'limit_up', 'limit_down']
    operator: Literal['gt', 'lt', 'gte', 'lte', 'eq']
    threshold: float = Field(allow_inf_nan=False)
    cooldown_seconds: int = Field(3600, ge=60, le=604800)
    enabled: bool = True
    level: Literal['info', 'warning', 'critical'] = 'info'


@app.get('/api/v1/signals/rules')
def rules():
    with Session() as db:
        return {'data': [{'id': r.id, **r.payload} for r in db.scalars(select(SignalRule)).all()], 'status': 'ok'}


@app.post('/api/v1/signals/rules')
def create_rule(body: RuleInput):
    with Session.begin() as db:
        row = SignalRule(payload=body.model_dump())
        db.add(row)
        db.flush()
        return {'data': {'id': row.id, **row.payload}, 'status': 'ok'}


@app.put('/api/v1/signals/rules/{rule_id}')
def update_rule(rule_id: int, body: RuleInput):
    with Session.begin() as db:
        row = db.get(SignalRule, rule_id)
        if not row:
            raise HTTPException(404, '规则不存在')
        row.payload = body.model_dump()
    return {'status': 'ok'}


@app.get('/api/v1/signals')
def events(limit: int = Query(100, ge=1, le=1000)):
    with Session() as db:
        return {'data': [{'id': r.id, **r.payload} for r in db.scalars(select(SignalEvent).order_by(SignalEvent.id.desc()).limit(limit)).all()], 'status': 'ok'}


@app.get('/api/v1/data/sources')
def sources():
    with Session() as db:
        logs = db.scalars(select(TaskLog).order_by(TaskLog.id.desc()).limit(200)).all()
    return {'data': [
        {'name': '免费公开数据 / 新浪 · 腾讯 · 东方财富', 'enabled': config.akshare, 'configured': config.akshare,
         'note': '无需注册或 Token；新浪交易日历、腾讯行情、东方财富资金与涨跌停池；可在休市时预览最近交易日快照'},
        {'name': 'Tushare Pro（可选增强）', 'enabled': config.tushare_enabled and bool(config.token),
         'configured': config.tushare_enabled and bool(config.token), 'optional': True,
         'note': '免费预览无需启用；全市场历史补录、两融、ETF 需 TUSHARE_ENABLED=true 及有接口权限的 Token'}],
        'logs': [{'task': r.task, 'status': r.status, 'message': r.message, 'records': r.records, 'time': r.created_at.replace(tzinfo=timezone.utc).isoformat()} for r in logs], 'status': 'ok'}


@app.get('/api/v1/data/tasks')
def tasks():
    result = []
    with Session() as db:
        for key, name in TASKS.items():
            log = db.scalar(select(TaskLog).where(TaskLog.task == key).order_by(TaskLog.id.desc()).limit(1))
            result.append({'id': key, 'name': name, 'status': log.status if log else 'waiting',
                           'enabled': task_enabled(key), 'optional': key in ('margin', 'etf'),
                           'message': (log.message if log else '') if task_enabled(key) else '可选增强功能，免费预览无需采集',
                           'last_run': log.created_at.replace(tzinfo=timezone.utc).isoformat() if log else None})
    return {'data': result, 'status': 'ok', 'busy': LOCK.locked()}


@app.post('/api/v1/data/tasks/{task_id}/retry', status_code=202)
def retry(task_id: str, background: BackgroundTasks):
    if task_id not in TASKS:
        raise HTTPException(404, '任务不存在')
    if not task_enabled(task_id):
        raise HTTPException(400, '此任务属于可选增强，免费预览无需采集')
    if LOCK.locked():
        raise HTTPException(409, '已有采集任务运行中，请等待完成后重试')
    background.add_task(run_task, task_id)
    return {'status': 'queued', 'message': '已加入后台任务，结果见采集日志'}


@app.post('/api/v1/data/preview', status_code=202)
def preview(background: BackgroundTasks):
    if LOCK.locked():
        raise HTTPException(409, '已有采集任务运行中，请稍后重试')
    background.add_task(free_preview)
    return {'status': 'queued', 'message': '已开始采集免费数据，完成后可查看最近交易日行情'}


@app.post('/api/v1/data/history/free', status_code=202)
def free_history(background: BackgroundTasks):
    if LOCK.locked():
        raise HTTPException(409, '已有采集任务运行中，请稍后重试')
    from .history_backfill import backfill_recent
    background.add_task(backfill_recent)
    return {'status': 'queued', 'message': '已开始补录最近120个交易日免费历史；已保存日期可断点续采'}


class BackfillInput(BaseModel):
    start: date
    end: date

    @model_validator(mode='after')
    def validate_range(self):
        if self.start > self.end or (self.end-self.start).days > 366:
            raise ValueError('日期范围应按先后排列，单次最长366天')
        return self


@app.post('/api/v1/data/backfill', status_code=202)
def history_backfill(body: BackfillInput, background: BackgroundTasks):
    if not config.tushare_enabled or not config.token:
        raise HTTPException(400, '全市场历史补录属于可选增强；免费版可采集并积累每日快照')
    if LOCK.locked():
        raise HTTPException(409, '已有采集任务运行中，请等待完成后重试')
    background.add_task(backfill, body.start.isoformat(), body.end.isoformat())
    return {'status': 'queued'}


class SettingsInput(BaseModel):
    window: Literal[20, 60, 120, 250] = 250
    minimum_samples: int = Field(60, ge=20, le=250)
    coverage_threshold: float = Field(.8, ge=.8, le=1)
    emotion_weights: dict[str, float] = Field(default_factory=lambda: dict(DEFAULTS['emotion_weights']))
    fund_weights: dict[str, float] = Field(default_factory=lambda: dict(DEFAULTS['fund_weights']))
    exclude_st: bool = False

    @model_validator(mode='after')
    def valid_weights(self):
        if self.minimum_samples > self.window:
            raise ValueError('最低样本数不能超过窗口')
        import math
        for kind in ('emotion_weights', 'fund_weights'):
            values = getattr(self, kind)
            if set(values) != set(DEFAULTS[kind]) or any(not math.isfinite(v) or v < 0 for v in values.values()) or abs(sum(values.values())-1) > 1e-6:
                raise ValueError('权重字段须完整、非负且合计为1')
        return self


@app.get('/api/v1/settings')
def get_settings():
    return {'data': settings(), 'status': 'ok'}


@app.put('/api/v1/settings')
def save_settings(body: SettingsInput):
    payload = body.model_dump()
    payload['formula_version'] = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()[:12]
    with Session.begin() as db:
        db.merge(Setting(key='indicators', payload=payload))
    recalculate()
    return {'data': payload, 'status': 'ok'}


@app.post('/api/v1/backtests')
def backtests():
    raise HTTPException(501, 'P1回测功能尚未实现')


@app.websocket('/ws/market')
async def websocket(ws: WebSocket):
    if not authorized(ws.headers.get('authorization', '')):
        await ws.close(code=1008)
        return
    await ws.accept()
    from starlette.websockets import WebSocketDisconnect
    try:
        previous = None
        while True:
            result = await asyncio.to_thread(overview)
            stamp = result.get('collected_at')
            if stamp != previous or previous is None:
                await ws.send_json(result)
                previous = stamp
            try:
                await asyncio.wait_for(ws.receive_text(), timeout=2)
            except asyncio.TimeoutError:
                pass
    except WebSocketDisconnect:
        pass


dist = ROOT / 'frontend' / 'dist'
if dist.is_dir():
    app.mount('/assets', StaticFiles(directory=dist / 'assets'), name='assets')

    @app.get('/{path:path}')
    def spa(path: str):
        if path.startswith(('api/', 'ws/')):
            raise HTTPException(404)
        return FileResponse(dist / 'index.html')
