"""Pure calculations. All ratios are fractions; money is CNY; price changes are percent."""
import math
from statistics import median

EMOTION_WEIGHTS = {'limit_up_ratio': .25, 'advance_ratio': .2, 'limit_down_ratio': .15,
                   'ladder_height': .15, 'turnover': .15, 'yesterday_premium': .1}
FUND_WEIGHTS = {'main_5d': .4, 'margin_ratio': .3, 'etf_flow': .2, 'dragon_net': .1}


def number(value):
    try:
        value = float(value)
        return value if math.isfinite(value) else None
    except (ValueError, TypeError):
        return None


def ratio(a, b):
    return a / b if a is not None and b is not None and b > 0 else None


def percentile(value, history, minimum=60):
    history = [x for x in history if x is not None and math.isfinite(x)]
    if value is None or len(history) < minimum:
        return None
    return (sum(x < value for x in history) + .5 * sum(x == value for x in history)) / len(history)


def composite(values, history, weights, minimum=60, coverage_threshold=.8, reverse=(), funds=False):
    factors = {k: percentile(values.get(k), [r.get(k) for r in history], minimum) for k in weights}
    coverage = sum(weights[k] for k, p in factors.items() if p is not None) / sum(weights.values())
    score = None
    if coverage + 1e-9 >= coverage_threshold:
        weighted = sum(weights[k] * (1 - p if k in reverse else p) for k, p in factors.items() if p is not None)
        score = weighted / (coverage * sum(weights.values()))
        score = round(200 * score - 100 if funds else 100 * score, 2)
    return {'value': score, 'coverage': round(coverage, 4), 'factors': factors,
            'samples': {k: sum(r.get(k) is not None for r in history) for k in weights},
            'status': 'missing' if score is None else ('degraded' if coverage < 1 else 'ok')}


def market_summary(stocks, up=None, down=None, broken=None, previous_up=None):
    # Suspended and unpriced securities are excluded; ST/new stocks remain in breadth.
    valid = [s for s in stocks if number(s.get('price')) is not None and s['price'] > 0
             and number(s.get('change_pct')) is not None and number(s.get('amount')) is not None and s['amount'] > 0]
    changes = [s['change_pct'] for s in valid]
    advancing, declining = sum(x > 0 for x in changes), sum(x < 0 for x in changes)
    prev_codes = {s['code'] for s in previous_up or []}
    premiums = [s['change_pct'] for s in valid if s['code'] in prev_codes]
    touched = len(up) + len(broken) if up is not None and broken is not None else None
    return {'valid_count': len(valid), 'advancing': advancing, 'declining': declining,
            'flat': sum(x == 0 for x in changes), 'advance_ratio': ratio(advancing, advancing + declining),
            'median_change': median(changes) if changes else None,
            'turnover': sum(s['amount'] for s in valid) if valid else None,
            'limit_up': len(up) if up is not None else None, 'limit_down': len(down) if down is not None else None,
            'limit_up_ratio': ratio(len(up), len(valid)) if up is not None else None,
            'limit_down_ratio': ratio(len(down), len(valid)) if down is not None else None,
            'limit_ratio': ratio(len(up), len(down)) if up is not None and down is not None else None,
            'seal_rate': ratio(len(up), touched) if up is not None else None,
            'broken_rate': ratio(len(broken), touched) if broken is not None else None,
            'ladder_height': max((s['boards'] for s in up), default=0) if up is not None and all(s.get('boards') is not None for s in up) else None,
            'yesterday_premium': sum(premiums) / len(premiums) if premiums else None,
            'premium_samples': len(premiums),
            'promotion_rate': ratio(sum(s.get('boards') == 2 and s['code'] in {p['code'] for p in previous_up or [] if p.get('boards') == 1} for s in up or []), sum(p.get('boards') == 1 for p in previous_up or []))}


def emotion_label(value):
    if value is None:
        return '等待有效样本'
    return '冰点' if value < 20 else '偏冷' if value < 40 else '中性' if value < 60 else '偏热' if value <= 80 else '过热'


def structure(histories):
    """Input series must already be adjusted consistently and ordered by trade date."""
    result = []
    for window in (5, 10, 20, 60, 120, 250):
        eligible = [rows[-window:] for rows in histories.values() if len(rows) >= window and all(r.get('adj_close') is not None for r in rows[-window:])]
        result.append({'window': window, 'samples': len(eligible),
                       'above_ratio': ratio(sum(r[-1]['adj_close'] > sum(x['adj_close'] for x in r) / window for r in eligible), len(eligible)),
                       'new_high': sum(r[-1]['adj_close'] >= max(x['adj_close'] for x in r) for r in eligible) if eligible else None,
                       'new_low': sum(r[-1]['adj_close'] <= min(x['adj_close'] for x in r) for r in eligible) if eligible else None})
    return result
