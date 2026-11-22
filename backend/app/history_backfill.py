"""Resumable free historical factors; never fabricate past quote snapshots."""
import time
from collections import defaultdict

import httpx

from .db import Session, TaskLog
from .indicators import composite, number
from .providers.history import emotion, report
from .service import LOCK, latest, last_trade_date, records, settings, store

EMOTION_WEIGHTS = {'limit_up_count': .25, 'advance_ratio': .2, 'limit_down_count': .15,
                   'ladder_height': .15, 'turnover': .15, 'yesterday_premium': .1}
FUND_WEIGHTS = {'main_5d': .4, 'margin_buy': .3, 'etf_flow': .2, 'dragon_net': .1}


def build_reference_scores():
    cfg = settings()
    emotions = {r.trade_date: r.payload for r in records('emotion_history', final=True)
                if r.source == 'kaipanla/history'}
    margins = {r.trade_date: r.payload['rows'] for r in records('margin_history', final=True)
               if r.source == 'eastmoney/datacenter/RPTA_WEB_RZRQ_LSSH'}
    dragons = {r.trade_date: r.payload['rows'] for r in records('dragon_history', final=True)
               if r.source == 'eastmoney/datacenter/RPT_DAILYBILLBOARD_DETAILSNEW'}
    flows = {r.trade_date: r.payload for r in records('main', final=True)
             if r.source == 'eastmoney/h5/history'}
    days = sorted(r['date'] for r in latest('calendar').payload['rows'] if r['open'] and r['date'] <= last_trade_date())
    history = []
    for i, day in enumerate(days):
        if day not in emotions and day not in margins:
            continue
        values = dict(emotions.get(day, {}))
        expected = days[max(0, i-4):i+1]
        values['main_5d'] = sum(flows[d]['main_net'] for d in expected) if len(expected) == 5 and all(d in flows for d in expected) else None
        mr = {r['SCDM']: number(r.get('RZMRE')) for r in margins.get(day, [])}
        values['margin_buy'] = mr['007'] + mr['001'] if all(mr.get(k) is not None for k in ('007', '001')) else None
        # Exclude multi-day listings. Distinct net totals for the same stock are ambiguous.
        nets = defaultdict(set)
        for row in dragons.get(day, []):
            if '连续' not in str(row.get('EXPLANATION', '')):
                nets[row['SECURITY_CODE']].add(number(row.get('BILLBOARD_NET_AMT')))
        values['dragon_net'] = sum(next(iter(v)) for v in nets.values()) if nets and all(len(v) == 1 and None not in v for v in nets.values()) else None
        prior = history[-cfg['window']:]
        emotion_score = composite(values, prior, EMOTION_WEIGHTS, cfg['minimum_samples'], cfg['coverage_threshold'], reverse=('limit_down_count',))
        fund_score = composite(values, prior, FUND_WEIGHTS, cfg['minimum_samples'], cfg['coverage_threshold'], funds=True)
        payload = {'trade_date': day, 'metrics': values, 'emotion': emotion_score, 'funds': fund_score,
                   'history_samples': len(prior), 'minimum_samples': cfg['minimum_samples'],
                   'formula_version': 'free-history-v1', 'emotion_weights': EMOTION_WEIGHTS, 'fund_weights': FUND_WEIGHTS,
                   'definitions': '参考评分：涨跌停家数替代占比，融资买入额替代融资买入占比；情绪不含成交额，资金不含ETF；有效权重仍须≥80%，每因子至少60个历史样本。',
                   'sources': {'emotion': 'kaipanla/history', 'main': 'eastmoney/h5/history',
                               'margin': 'eastmoney/datacenter/RPTA_WEB_RZRQ_LSSH',
                               'dragon': 'eastmoney/datacenter/RPT_DAILYBILLBOARD_DETAILSNEW'}}
        store('reference_summary', day, payload, 'free-history-v1', True,
              quality='ok' if emotion_score['value'] is not None and fund_score['value'] is not None else 'insufficient_samples')
        history.append(values)
    return len(history)


def backfill_recent(count=120):
    if not LOCK.acquire(blocking=False):
        return {'status': 'busy'}
    totals, errors = {}, []
    try:
        end = last_trade_date()
        calendar = latest('calendar').payload['rows']
        days = sorted(r['date'] for r in calendar if r['open'] and r['date'] <= end)[-count:]
        start = days[0]
        with httpx.Client(timeout=25) as client:
            for task, name, cols, field in (
                ('margin_history', 'RPTA_WEB_RZRQ_LSSH', 'DIM_DATE,SCDM,RZYE,RZMRE,RZCHE,RQYE', 'DIM_DATE'),
                ('dragon_history', 'RPT_DAILYBILLBOARD_DETAILSNEW', 'TRADE_DATE,SECURITY_CODE,EXPLANATION,BILLBOARD_NET_AMT', 'TRADE_DATE')):
                try:
                    raw = report(client, name, cols, field, start, end)
                    grouped = defaultdict(list)
                    for row in raw:
                        grouped[str(row[field])[:10]].append(row)
                    for day, rows in grouped.items():
                        store(task, day, {'rows': rows}, 'eastmoney/datacenter/' + name, True)
                    totals[task] = len(grouped)
                    print(task, len(grouped), 'days', flush=True)
                except Exception as exc:
                    errors.append({'task': task, 'error': str(exc) if isinstance(exc, ValueError) else type(exc).__name__})
            completed = 0
            for day in days:
                if latest('emotion_history', day, 'kaipanla/history'):
                    completed += 1
                    continue
                try:
                    payload = emotion(client, day)
                    store('emotion_history', day, payload, 'kaipanla/history', True)
                    completed += 1
                except Exception as exc:
                    errors.append({'task': 'emotion_history', 'day': day, 'error': type(exc).__name__})
                if completed % 10 == 0:
                    print('emotion_history', completed, '/', len(days), flush=True)
                time.sleep(.4)
            totals['emotion_history'] = completed
        totals['reference_summary'] = build_reference_scores()
        with Session.begin() as db:
            db.add(TaskLog(task='free_history', status='partial' if errors else 'ok',
                           records=sum(totals.values()), message=str(totals)))
        return {'status': 'partial' if errors else 'ok', 'start': start, 'end': end,
                'days': totals, 'errors': errors}
    finally:
        LOCK.release()


if __name__ == '__main__':
    print(backfill_recent(), flush=True)
