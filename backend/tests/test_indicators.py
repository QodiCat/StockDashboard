import pytest

from app.indicators import composite, emotion_label, market_summary, number, percentile, ratio, structure


@pytest.mark.parametrize('value', [None, '-', 'NaN', float('inf')])
def test_bad_numbers_remain_missing(value):
    assert number(value) is None


def test_zero_denominator_and_empty_market():
    assert ratio(5, 0) is None
    summary = market_summary([], [], [], [])
    assert summary['limit_ratio'] is None
    assert summary['turnover'] is None
    assert summary['seal_rate'] is None


def test_percentile_ties_and_minimum():
    assert percentile(2, [2] * 60) == .5
    assert percentile(2, [1] * 59) is None
    assert percentile(2, [1] * 60) == 1


def test_composite_missing_weights_are_not_zeros():
    history = [{'a': 1, 'b': None}] * 60
    result = composite({'a': 2}, history, {'a': .8, 'b': .2})
    assert result['value'] == 100
    assert result['coverage'] == .8
    assert result['status'] == 'degraded'
    assert composite({'a': 2}, history, {'a': .79, 'b': .21})['value'] is None


def test_reverse_and_fund_range():
    history = [{'a': 1}] * 60
    assert composite({'a': 2}, history, {'a': 1}, reverse=('a',))['value'] == 0
    assert composite({'a': 2}, history, {'a': 1}, funds=True)['value'] == 100
    assert composite({'a': 0}, history, {'a': 1}, funds=True)['value'] == -100


def test_promotion_joins_stock_codes_and_suspensions_excluded():
    stocks = [{'code': 'A', 'price': 10, 'amount': 100, 'change_pct': 2},
              {'code': 'B', 'price': 10, 'amount': 100, 'change_pct': -1},
              {'code': 'C', 'price': 10, 'amount': 0, 'change_pct': 0}]
    up = [{'code': 'B', 'boards': 2}]
    prev = [{'code': 'A', 'boards': 1}]
    result = market_summary(stocks, up, [], [], prev)
    assert result['promotion_rate'] == 0
    assert result['valid_count'] == 2
    assert result['yesterday_premium'] == 2
    assert result['limit_ratio'] is None


@pytest.mark.parametrize('value,label', [(19.9, '冰点'), (20, '偏冷'), (40, '中性'), (60, '偏热'), (80, '偏热'), (80.1, '过热')])
def test_emotion_boundaries(value, label):
    assert emotion_label(value) == label


def test_structure_excludes_short_or_missing_adjustment_series():
    result = structure({'A': [{'adj_close': n} for n in range(1, 21)],
                        'B': [{'adj_close': None}] * 20, 'C': [{'adj_close': 1}]})
    day20 = next(r for r in result if r['window'] == 20)
    assert day20['samples'] == 1
    assert day20['above_ratio'] == 1
    assert day20['new_high'] == 1
    assert next(r for r in result if r['window'] == 60)['above_ratio'] is None
