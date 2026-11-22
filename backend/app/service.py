from collections import defaultdict
from datetime import datetime, timedelta
from threading import Lock
from zoneinfo import ZoneInfo

from sqlalchemy import select

from .config import config
from .db import Dataset, IndicatorRun, Session, Setting, TaskLog, utcnow
from .indicators import EMOTION_WEIGHTS, FUND_WEIGHTS, composite, emotion_label, market_summary, number, percentile, ratio, structure
from .providers.client import ProviderError, akcall, normalize_pool, tushare_all
from .providers.free import fetch_snapshot
from .providers.funds import fetch_main_history

TZ = ZoneInfo('Asia/Shanghai')
LOCK = Lock()
DEFAULTS = {'window': 250, 'minimum_samples': 60, 'coverage_threshold': .8,
            'emotion_weights': EMOTION_WEIGHTS, 'fund_weights': FUND_WEIGHTS,
            'exclude_st': False, 'formula_version': 'v1'}
TASKS = {'calendar': '交易日历', 'stocks': '全市场行情', 'indices': '主要指数',
         'limit_up': '涨停池', 'limit_down': '跌停池', 'broken': '炸板池',
         'main': '大盘资金流', 'sectors': '行业资金流', 'concepts': '概念资金流',
         'margin': '融资融券', 'etf': 'ETF 份额规模', 'dragon': '龙虎榜'}


def task_enabled(task):
    return (config.tushare_enabled and bool(config.token)) if task in ('margin', 'etf') else config.akshare


def now_cn():
    return datetime.now(TZ)


def settings():
    with Session() as db:
        row = db.get(Setting, 'indicators')
        return {**DEFAULTS, **(row.payload if row else {})}


def records(kind, start=None, end=None, final=None):
    with Session() as db:
        query = select(Dataset).where(Dataset.kind == kind)
        if start:
            query = query.where(Dataset.trade_date >= start)
        if end:
            query = query.where(Dataset.trade_date <= end)
        if final is not None:
            query = query.where(Dataset.is_final == final)
        return list(db.scalars(query.order_by(Dataset.trade_date, Dataset.data_time)).all())


def latest(kind, day=None, source=None):
    with Session() as db:
        q = select(Dataset).where(Dataset.kind == kind)
        if day:
            q = q.where(Dataset.trade_date == day)
        if source:
            q = q.where(Dataset.source == source)
        return db.scalar(q.order_by(Dataset.trade_date.desc(), Dataset.data_time.desc(), Dataset.collected_at.desc()).limit(1))


def store(kind, day, payload, source, final=False, data_time=None, slot='daily', quality='ok'):
    stamp = utcnow().isoformat()
    with Session.begin() as db:
        row = db.scalar(select(Dataset).where(Dataset.kind == kind, Dataset.trade_date == day,
                                              Dataset.slot == slot, Dataset.source == source))
        if row is None:
            row = Dataset(kind=kind, trade_date=day, source=source, slot=slot)
            db.add(row)
        row.payload = payload
        row.data_time = data_time or f'{day}T15:00:00+08:00'
        # Conservative: historical data first becomes usable when actually collected.
        row.available_at = stamp
        row.collected_at = stamp
        row.is_final, row.quality_status = final, quality
        db.flush()
        return row.id


def envelope(row, data=None):
    if row is None:
        return {'data': data, 'status': 'missing', 'error': '尚无已确认数据，请检查数据源配置并执行采集',
                'data_time': None, 'source': None, 'available_at': None, 'is_final': None}
    age = (utcnow() - datetime.fromisoformat(row.collected_at)).total_seconds()
    stale = not row.is_final and age > config.interval * 3
    return {'data': row.payload if data is None else data, 'status': 'delayed' if stale else row.quality_status,
            'data_time': row.data_time, 'trade_date': row.trade_date, 'source': row.source,
            'available_at': row.available_at, 'collected_at': row.collected_at,
            'is_final': row.is_final, 'error': '快照已延迟，显示最后有效数据' if stale else None}


def calendar_day():
    today = now_cn().date().isoformat()
    row = latest('calendar')
    days = row.payload['rows'] if row else []
    if not any(d['date'] >= today for d in days):
        return None
    return next((d for d in days if d['date'] == today), None)


def last_trade_date():
    row = latest('calendar')
    today = now_cn().date().isoformat()
    days = [d['date'] for d in row.payload['rows'] if d['date'] <= today and d['open']] if row else []
    if not days:
        raise ProviderError('交易日历尚未就绪，请先采集免费交易日历')
    return max(days)


def disclosure_date():
    row = latest('calendar')
    today = now_cn().date().isoformat()
    days = [d['date'] for d in row.payload['rows'] if d['date'] < today and d['open']] if row else []
    if not days:
        raise ProviderError('交易日历中没有可补采的上一交易日')
    return max(days)


def collect(task, day=None):
    """One provider call per task; failure never replaces cached data with zero."""
    if task == 'calendar':
        now = now_cn().date()
        rows = akcall('calendar_trade_date_hist_sina')
        if not rows:
            raise ProviderError('交易日历为空')
        try:
            open_days = {datetime.fromisoformat(str(r['trade_date'])[:10]).date() for r in rows}
        except (KeyError, ValueError, TypeError):
            raise ProviderError('免费交易日历格式异常') from None
        if max(open_days) < now or min(open_days) > now - timedelta(days=30):
            raise ProviderError('免费交易日历尚未覆盖当前日期，保留已有日历；不会按工作日推算交易日')
        # Only fill closed days inside the range actually covered by the provider.
        start, end = max(min(open_days), now - timedelta(days=2000)), max(open_days)
        data = [{'date': (start + timedelta(days=i)).isoformat(), 'open': start + timedelta(days=i) in open_days}
                for i in range((end - start).days + 1)]
        store('calendar', now.isoformat(), {'rows': data}, 'akshare/sina/calendar', True)
        return len(data)
    day = day or (disclosure_date() if task in ('margin', 'etf') and now_cn().hour < 15 else last_trade_date())
    compact = day.replace('-', '')
    now = now_cn()
    final = day < now.date().isoformat() or now.hour >= 16
    source = 'akshare/eastmoney'
    stamp = now.isoformat()
    slot = 'daily' if final else now.strftime('%H:%M')
    if task in ('stocks', 'indices'):
        if day != last_trade_date():
            raise ProviderError('免费行情仅支持最近交易日快照，不能用于任意历史日补录')
        snapshot = fetch_snapshot(task, day)
        rows = snapshot['rows']
        quote_time = snapshot.pop('data_time')
        if quote_time > now.isoformat():
            raise ProviderError('报价时间晚于当前时间，未保存异常行情')
        final = day < now.date().isoformat() or (now.hour >= 16 and all(r['quote_time'][11:16] >= '15:00' for r in rows if (r.get('amount') or 0) > 0))
        slot = 'daily' if final else quote_time[11:16]
        store(task, day, snapshot, 'tencent/quotes', final, quote_time, slot)
    elif task in ('limit_up', 'limit_down', 'broken'):
        fn = {'limit_up': 'stock_zt_pool_em', 'limit_down': 'stock_zt_pool_dtgc_em', 'broken': 'stock_zt_pool_zbgc_em'}[task]
        rows = normalize_pool(akcall(fn, date=compact))
        store(task, day, {'rows': rows}, source, final, stamp if not final else None, slot)
    elif task == 'main':
        try:
            rows = akcall('stock_fund_flow_market_em')
        except ProviderError as primary:
            try:
                rows = fetch_main_history(day)
                source = 'eastmoney/h5/history'
            except ProviderError as fallback:
                raise ProviderError(f'主接口：{primary}；免费备用：{fallback}', retryable=False) from None
        if not rows:
            raise ProviderError('主力资金返回空集，保留上一有效数据')
        for r in rows:
            d = str(r['日期'])[:10]
            payload = {key: number(r.get(field)) for key, field in {
                'main_net': '主力净流入-净额', 'super_net': '超大单净流入-净额',
                'large_net': '大单净流入-净额', 'medium_net': '中单净流入-净额', 'small_net': '小单净流入-净额'}.items()}
            if payload['main_net'] is None:
                raise ProviderError('主力资金字段缺失')
            row_final = d < now.date().isoformat() or final
            store('main', d, payload, source, row_final,
                  None if row_final else stamp, 'daily' if row_final else slot)
    elif task in ('sectors', 'concepts'):
        if day != now.date().isoformat() or not calendar_day() or not calendar_day()['open']:
            raise ProviderError('板块实时接口仅采集当前已确认交易日')
        raw = akcall('stock_fund_flow_sector_rank_em', indicator='今日', sector_type='行业资金流' if task == 'sectors' else '概念资金流')
        rows = [{'code': str(r.get('名称')), 'name': r.get('名称'), 'change_pct': number(r.get('今日涨跌幅')),
                 'main_net': number(r.get('今日主力净流入-净额')), 'main_ratio': number(r.get('今日主力净流入-净占比')),
                 'classification': '东方财富行业' if task == 'sectors' else '东方财富概念'} for r in raw]
        if not rows or any(r['name'] is None or r['main_net'] is None for r in rows):
            raise ProviderError('板块字段异常')
        # Only 55% of configured heat factors available; do not emit fabricated heat.
        store(task, day, {'rows': rows, 'heat_status': 'missing', 'heat_coverage': .55}, source, final, stamp, slot)
    elif task in ('margin', 'etf'):
        api = 'margin' if task == 'margin' else 'etf_share_size'
        rows = tushare_all(api, trade_date=compact, **({'fields': 'trade_date,ts_code,etf_name,total_share,total_size,nav,close,exchange'} if task == 'etf' else {}))
        if not rows:
            raise ProviderError('数据尚未披露或接口无权限，保留上一确认数据')
        if task == 'margin':
            rows = [{'trade_date': day, 'exchange': r['exchange_id'],
                     'margin_balance': number(r.get('rzye')), 'margin_buy': number(r.get('rzmre')),
                     'margin_repay': number(r.get('rzche')), 'short_balance': number(r.get('rqye'))} for r in rows]
        else:
            calendar = latest('calendar')
            previous_day = max((r['date'] for r in calendar.payload['rows'] if r['open'] and r['date'] < day), default=None)
            previous = latest('etf', previous_day) if previous_day else None
            shares = {r['code']: r['shares'] for r in previous.payload['rows']} if previous else {}
            normalized = []
            for r in rows:
                if r['ts_code'] not in config.etf_codes:
                    continue
                share = number(r.get('total_share'))
                share = share * 10000 if share is not None else None
                nav = number(r.get('nav'))
                delta = share - shares[r['ts_code']] if share is not None and shares.get(r['ts_code']) is not None else None
                normalized.append({'code': r['ts_code'], 'name': r.get('etf_name'), 'shares': share,
                                   'nav': nav, 'share_change': delta, 'estimated_flow': delta * nav if delta is not None and nav is not None else None})
            rows = normalized
            if not rows:
                raise ProviderError('配置的 ETF_CODES 未返回数据')
        store(task, day, {'rows': rows, 'note': '金额为元、份额为份；按实际披露更新'}, f'tushare/{api}', True)
    elif task == 'dragon':
        rows = akcall('stock_lhb_detail_em', start_date=compact, end_date=compact)
        store(task, day, {'rows': rows}, source, final)
    else:
        raise ProviderError('未知采集任务')
    return len(rows)


def run_task(task, day=None):
    if not LOCK.acquire(blocking=False):
        return {'status': 'busy', 'message': '已有采集任务运行中'}
    try:
        try:
            count = collect(task, day)
            with Session.begin() as db:
                db.add(TaskLog(task=task, status='ok', records=count))
            if task in ('stocks', 'limit_up', 'limit_down', 'broken', 'main', 'margin', 'etf', 'dragon'):
                recalculate()
            return {'status': 'ok', 'records': count}
        except Exception as exc:
            message = str(exc) if isinstance(exc, ProviderError) else f'采集或计算失败：{type(exc).__name__}'
            with Session.begin() as db:
                db.add(TaskLog(task=task, status='error', message=message))
            return {'status': 'error', 'message': message}
    finally:
        LOCK.release()


def free_preview():
    """One lock for the complete batch; individual upstream failures remain visible."""
    if not LOCK.acquire(blocking=False):
        return {'status': 'busy'}
    results = {}
    try:
        for task in ('calendar', 'stocks', 'indices', 'main', 'limit_up', 'limit_down', 'broken', 'dragon'):
            try:
                count = collect(task)
                results[task] = {'status': 'ok', 'records': count}
                with Session.begin() as db:
                    db.add(TaskLog(task=task, status='ok', records=count))
                if task == 'stocks':
                    recalculate(emit_signals=False)
            except Exception as exc:
                message = str(exc) if isinstance(exc, ProviderError) else f'采集失败：{type(exc).__name__}'
                results[task] = {'status': 'error', 'message': message}
                with Session.begin() as db:
                    db.add(TaskLog(task=task, status='error', message=message))
                if task == 'calendar' and calendar_day() is None:
                    break
        # Existing valid data survives failures; scores still require sufficient samples.
        recalculate(emit_signals=False)
        return {'status': 'ok' if all(r['status'] == 'ok' for r in results.values()) else 'partial', 'tasks': results}
    finally:
        LOCK.release()


def recalculate(stocks=None, emit_signals=True):
    stocks = stocks or latest('stocks')
    if stocks is None:
        return
    day = stocks.trade_date
    cfg = settings()
    rows = stocks.payload['rows']
    if cfg['exclude_st']:
        rows = [r for r in rows if 'ST' not in r['name'].upper()]
    pool_source = 'akshare/eastmoney' if stocks.source.startswith(('akshare/', 'tencent/')) else 'tushare/daily+stk_limit'
    pools = [latest(k, day, pool_source) for k in ('limit_up', 'limit_down', 'broken')]
    # A final summary requires final dependencies; partial cycles stay provisional.
    is_final = stocks.is_final and all(p and p.is_final for p in pools)
    previous_days = [r for r in records('limit_up', end=day, final=True) if r.trade_date < day and r.source == pool_source]
    previous = previous_days[-1].payload['rows'] if previous_days else None
    if previous_days:
        cal = latest('calendar')
        prior = max((r['date'] for r in cal.payload['rows'] if r['open'] and r['date'] < day), default=None) if cal else None
        if previous_days[-1].trade_date != prior:
            previous = None
    eligible_codes = {r['code'] for r in rows}
    summary = market_summary(rows, *([s for s in p.payload['rows'] if s['code'] in eligible_codes] if p else None for p in pools), previous)
    margin = latest('margin', day)
    summary['margin_ratio'] = None
    if is_final and margin:
        mr = margin.payload['rows']
        available_exchanges = {r['exchange'] for r in mr if r.get('margin_buy') is not None}
        if {'SSE', 'SZSE'} <= available_exchanges:
            exchanges = {'SSE': ('6',), 'SZSE': ('0', '3'), 'BSE': ('4', '8', '9')}
            turnover = sum(s['amount'] for s in rows if s.get('amount') is not None and any(s['code'].startswith(exchanges[e]) for e in available_exchanges if e in exchanges))
            summary['margin_ratio'] = ratio(sum(r['margin_buy'] for r in mr if r['exchange'] in exchanges and r.get('margin_buy') is not None), turnover)
    etf = latest('etf', day)
    estimates = [r.get('estimated_flow') for r in etf.payload['rows']] if etf else []
    summary['etf_flow'] = sum(estimates) if estimates and all(x is not None for x in estimates) and {r['code'] for r in etf.payload['rows']} == set(config.etf_codes) else None
    dragon = latest('dragon', day)
    # A stock can appear once per listing reason; do not double count identical stock totals.
    dragon_by_code = {str(r.get('代码')): number(r.get('龙虎榜净买额')) for r in dragon.payload['rows']} if dragon else {}
    dragon_values = list(dragon_by_code.values())
    summary['dragon_net'] = sum(dragon_values) if dragon_values and all(v is not None for v in dragon_values) else None
    flows = [r for r in records('main', end=day) if r.trade_date <= day]
    flow = flows[-1] if flows and flows[-1].trade_date == day else None
    if flow:
        flows = [r for r in flows if r.source == flow.source]
    summary.update(flow.payload if flow else {})
    cal = latest('calendar')
    expected = sorted(r['date'] for r in cal.payload['rows'] if r['open'] and r['date'] <= day)[-5:] if cal else []
    flow_days = {r.trade_date: r for r in flows}
    summary['main_5d'] = sum(flow_days[d].payload['main_net'] for d in expected) if len(expected) == 5 and all(d in flow_days for d in expected) else None
    # Same-time comparison for provisional snapshots; no comparison to daily close.
    lineage = f'indicator-engine/{stocks.source}'
    history = [r for r in records('summary', end=day) if r.trade_date < day and r.slot == stocks.slot
               and r.is_final == is_final and r.available_at <= utcnow().isoformat() and r.source == lineage]
    history = history[-cfg['window']:]
    summaries = [r.payload['metrics'] for r in history if r.payload.get('formula_version') == cfg['formula_version']]
    emotion = composite(summary, summaries, cfg['emotion_weights'], cfg['minimum_samples'], cfg['coverage_threshold'], reverse=('limit_down_ratio',))
    funds = composite(summary, summaries, cfg['fund_weights'], cfg['minimum_samples'], cfg['coverage_threshold'], funds=True)
    payload = {'metrics': summary, 'emotion': emotion, 'funds': funds, 'state': emotion_label(emotion['value']),
               'formula_version': cfg['formula_version'], 'settings': cfg, 'history_samples': len(summaries), 'input_source': stocks.source,
               'alignment': '收盘数据' if is_final else '同分钟历史快照；样本不足时暂停输出'}
    ident = store('summary', day, payload, lineage, is_final, stocks.data_time, stocks.slot,
                  'ok' if emotion['value'] is not None else 'insufficient_samples')
    with Session.begin() as db:
        db.add(IndicatorRun(dataset_id=ident, version=cfg['formula_version'], payload=payload))
    if emit_signals:
        from .signals import evaluate
        evaluate(ident, payload, day)


def backfill(start, end):
    """Per-date checkpoints: reruns safely replace the same dataset/source key."""
    if not LOCK.acquire(blocking=False):
        return {'status': 'busy'}
    completed = 0
    try:
        calendar = latest('calendar')
        if calendar is None:
            raise ProviderError('请先采集交易日历')
        days = sorted(r['date'] for r in calendar.payload['rows'] if r['open'] and start <= r['date'] <= end and r['date'] < now_cn().date().isoformat())
        for day in days:
            raw = tushare_all('daily', trade_date=day.replace('-', ''))
            factors = tushare_all('adj_factor', trade_date=day.replace('-', ''))
            if not raw:
                raise ProviderError('历史行情为空；请确认日期、权限及接口代码筛选能力')
            adj = {r['ts_code']: number(r.get('adj_factor')) for r in factors}
            rows = [{'code': r['ts_code'].split('.')[0], 'ts_code': r['ts_code'], 'name': '', 'price': number(r.get('close')), 'change_pct': number(r.get('pct_chg')),
                     'amount': number(r.get('amount')) * 1000 if number(r.get('amount')) is not None else None,
                     'open': number(r.get('open')), 'high': number(r.get('high')), 'low': number(r.get('low')),
                     'adj_close': number(r.get('close')) * adj[r['ts_code']] if number(r.get('close')) is not None and adj.get(r['ts_code']) is not None else None} for r in raw]
            store('stock_daily', day, {'rows': rows, 'adjustment': 'close × adj_factor'}, 'tushare/daily+adj_factor', True)
            # Reconstruct pools from official price limits, not a fixed 10% rule.
            limits = tushare_all('stk_limit', trade_date=day.replace('-', ''))
            if not limits:
                raise ProviderError('涨跌停价格缺失，日线已保存，未生成不完整的情绪历史')
            prices = {r['ts_code']: r for r in limits}
            calendar_rows = calendar.payload['rows']
            prior_day = max((r['date'] for r in calendar_rows if r['open'] and r['date'] < day), default=None)
            previous = latest('limit_up', prior_day, 'tushare/daily+stk_limit') if prior_day else None
            boards = {r['code']: r.get('boards') for r in previous.payload['rows']} if previous else {}
            up, down, broken = [], [], []
            for stock in rows:
                limit = prices.get(stock['ts_code'], {})
                high, low, close = number(limit.get('up_limit')), number(limit.get('down_limit')), stock['price']
                if close is None or stock['amount'] is None or stock['amount'] <= 0:
                    continue
                if high is not None and abs(close-high) < .005:
                    count = None if not previous else (1 if stock['code'] not in boards else boards[stock['code']] + 1 if boards[stock['code']] is not None else None)
                    up.append({**stock, 'boards': count})
                elif high is not None and stock['high'] is not None and stock['high'] >= high - .005:
                    broken.append(stock)
                if low is not None and abs(close-low) < .005:
                    down.append(stock)
            for kind, pool in (('limit_up', up), ('limit_down', down), ('broken', broken)):
                store(kind, day, {'rows': pool}, 'tushare/daily+stk_limit', True)
            ident = store('stocks', day, {'rows': rows}, 'tushare/daily+adj_factor', True)
            with Session() as db:
                historical_stocks = db.get(Dataset, ident)
            recalculate(historical_stocks, emit_signals=False)
            completed += 1
            with Session.begin() as db:
                db.add(TaskLog(task='history', status='ok', message=day, records=len(rows)))
        return {'status': 'ok', 'days': completed}
    except Exception as exc:
        message = str(exc) if isinstance(exc, ProviderError) else f'补录失败：{type(exc).__name__}'
        with Session.begin() as db:
            db.add(TaskLog(task='history', status='error', message=message))
        return {'status': 'error', 'message': message, 'days': completed}
    finally:
        LOCK.release()


def structure_data():
    by_code = defaultdict(list)
    for row in records('stock_daily')[-250:]:
        for item in row.payload['rows']:
            by_code[item['code']].append(item)
    return structure(by_code)
