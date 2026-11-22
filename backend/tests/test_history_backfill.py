import httpx
import pytest

from app import history_backfill as history
from app.providers.client import ProviderError
from app.providers.history import emotion, report
from app.service import latest, records, store


def test_emotion_rejects_wrong_date_and_keeps_own_count_definition():
    def handler(request):
        return httpx.Response(200, json={'errcode': '0', 'date': '2026-11-20',
            'nums': {'SZJS': 2000, 'XDJS': 3000, 'ZT': 50, 'DT': 10, 'yestRase': 1.2},
            'list': [{'StockList': [['x'] * 9 + ['4连板', 4]]}]})
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        row = emotion(client, '2026-11-20')
        assert row['advance_ratio'] == .4
        assert row['limit_up_count'] == 50
        assert row['ladder_height'] == 4
        assert 'limit_up_ratio' not in row
        with pytest.raises(ProviderError, match='日期'):
            emotion(client, '2026-11-19')


def test_report_checks_pagination_and_duplicate_rows():
    def handler(request):
        return httpx.Response(200, json={'success': True, 'result': {'pages': 2, 'count': 2,
            'data': [{'date': '2026-11-20', 'value': 1}]}})
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(ProviderError, match='重复'):
            report(client, 'test', 'ALL', 'date', '2026-11-01', '2026-11-20')


def test_reference_uses_only_prior_samples_and_preserves_original(monkeypatch):
    from datetime import date, timedelta
    days = [(date(2026, 7, 1) + timedelta(days=i)).isoformat() for i in range(70)]
    store('calendar', days[-1], {'rows': [{'date': d, 'open': True} for d in days]}, 'test', True)
    monkeypatch.setattr(history, 'last_trade_date', lambda: days[-1])
    store('summary', days[-1], {'emotion': {'value': None}, 'funds': {'value': None}}, 'original', True)
    for i, d in enumerate(days):
        store('emotion_history', d, {'limit_up_count': i, 'limit_down_count': i,
              'advance_ratio': .5, 'ladder_height': 3, 'yesterday_premium': 1}, 'kaipanla/history', True)
        store('main', d, {'main_net': i}, 'eastmoney/h5/history', True)
        # The newest Shenzhen disclosure is deliberately absent.
        rows = [{'SCDM': '007', 'RZMRE': i}]
        if i < 69:
            rows.append({'SCDM': '001', 'RZMRE': i})
        store('margin_history', d, {'rows': rows}, 'eastmoney/datacenter/RPTA_WEB_RZRQ_LSSH', True)
        store('dragon_history', d, {'rows': [
            {'SECURITY_CODE': '600001', 'EXPLANATION': '日涨幅', 'BILLBOARD_NET_AMT': i},
            {'SECURITY_CODE': '600001', 'EXPLANATION': '连续三个交易日', 'BILLBOARD_NET_AMT': 999999}]},
            'eastmoney/datacenter/RPT_DAILYBILLBOARD_DETAILSNEW', True)
    assert history.build_reference_scores() == 70
    refs = records('reference_summary')
    assert refs[59].payload['emotion']['value'] is None
    assert refs[60].payload['emotion']['value'] is not None
    assert refs[-2].payload['funds']['coverage'] == .8
    assert refs[-2].payload['funds']['value'] is not None
    assert refs[-1].payload['funds']['value'] is None
    assert refs[-1].payload['metrics']['dragon_net'] == 69
    assert refs[-1].payload['emotion']['samples']['limit_up_count'] == 69
    assert latest('summary').payload['emotion']['value'] is None
    # Re-running replaces the same reference dates rather than duplicating them.
    history.build_reference_scores()
    assert len(records('reference_summary')) == 70
