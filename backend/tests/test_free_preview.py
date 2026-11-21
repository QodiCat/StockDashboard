from datetime import datetime
from zoneinfo import ZoneInfo

import pytest
import httpx
from fastapi.testclient import TestClient

from app import service
from app.config import config
from app.main import app
from app.providers.client import ProviderError, tushare
from app.providers.free import parse_quotes
from app.providers import free


def freeze(monkeypatch):
    monkeypatch.setattr(service, 'now_cn', lambda: datetime(2026, 11, 21, 19, tzinfo=ZoneInfo('Asia/Shanghai')))


def calendar(monkeypatch):
    freeze(monkeypatch)
    monkeypatch.setattr(service, 'akcall', lambda *a, **kw: [
        {'trade_date': d} for d in ('2026-10-01', '2026-11-19', '2026-11-20', '2026-11-23', '2026-12-31')])
    service.collect('calendar')


def test_free_calendar_covers_weekend_without_token(monkeypatch):
    calendar(monkeypatch)
    assert service.calendar_day() == {'date': '2026-11-21', 'open': False}
    assert service.last_trade_date() == '2026-11-20'
    assert service.latest('calendar').source == 'akshare/sina/calendar'


def test_expired_calendar_does_not_replace_valid_cache(monkeypatch):
    calendar(monkeypatch)
    monkeypatch.setattr(service, 'akcall', lambda *a, **kw: [{'trade_date': '2025-12-31'}])
    with pytest.raises(ProviderError, match='覆盖'):
        service.collect('calendar')
    assert service.calendar_day()['open'] is False


def quote(symbol='sh600519', stamp='20261120150000'):
    fields = ['0'] * 46
    fields[1:4] = ['测试股票', symbol[2:], '10.5']
    fields[30], fields[32], fields[37], fields[38], fields[45] = stamp, '2.5', '123.45', '1.2', '50'
    return f'v_{symbol}="' + '~'.join(fields) + '";'


def test_tencent_units_and_actual_quote_date():
    row = parse_quotes(quote(), ['sh600519'])[0]
    assert row['amount'] == 1234500
    assert row['market_cap'] == 5000000000
    assert row['quote_time'] == '2026-11-20T15:00:00+08:00'
    assert row['code'] == '600519'


def test_quote_schema_and_missing_symbols_are_rejected():
    with pytest.raises(ProviderError, match='不完整'):
        parse_quotes(quote(), ['sh600519', 'sz000001'])
    with pytest.raises(ProviderError, match='日期'):
        parse_quotes(quote(stamp=''), ['sh600519'])


def test_snapshot_refuses_stale_and_future_dates(monkeypatch):
    client_type = httpx.Client
    stamps = {s: '20261120150000' for s in free.INDEX_SYMBOLS}
    def handler(request):
        body = ''.join(quote(s, stamps[s]) for s in free.INDEX_SYMBOLS)
        return httpx.Response(200, content=body.encode('gb18030'))
    monkeypatch.setattr(free.httpx, 'Client', lambda **kw: client_type(transport=httpx.MockTransport(handler), **kw))
    monkeypatch.setattr(config, 'retries', 0)
    assert len(free.fetch_snapshot('indices', '2026-11-20')['rows']) == 7
    stamps[free.INDEX_SYMBOLS[0]] = '20261119150000'
    with pytest.raises(ProviderError, match='覆盖不足'):
        free.fetch_snapshot('indices', '2026-11-20')
    stamps[free.INDEX_SYMBOLS[0]] = '20261123150000'
    with pytest.raises(ProviderError, match='日期'):
        free.fetch_snapshot('indices', '2026-11-20')


def test_universe_rejects_duplicate_pages(monkeypatch):
    client_type = httpx.Client
    def handler(request):
        return httpx.Response(200, json={'code': 0, 'data': {'total': 1000,
            'rank_list': [{'code': f'sh{600000+i}'} for i in range(200)]}})
    monkeypatch.setattr(free.httpx, 'Client', lambda **kw: client_type(transport=httpx.MockTransport(handler), **kw))
    monkeypatch.setattr(config, 'retries', 0)
    with pytest.raises(ProviderError, match='分页不完整或重复'):
        free.fetch_snapshot('stocks', '2026-11-20')


def test_weekend_snapshot_is_not_relabelled_as_today(monkeypatch):
    calendar(monkeypatch)
    def snapshot(task, day):
        assert day == '2026-11-20'
        return {'rows': parse_quotes(quote(), ['sh600519']), 'data_time': '2026-11-20T15:00:00+08:00'}
    monkeypatch.setattr(service, 'fetch_snapshot', snapshot)
    service.collect('stocks')
    row = service.latest('stocks')
    assert row.trade_date == '2026-11-20' and row.is_final
    assert row.data_time == '2026-11-20T15:00:00+08:00'
    assert row.source == 'tencent/quotes'
    with pytest.raises(ProviderError, match='最近交易日'):
        service.collect('stocks', '2026-11-19')


def test_paid_api_stays_disabled_even_if_a_token_exists(monkeypatch):
    monkeypatch.setattr(config, 'token', 'not-a-real-token')
    monkeypatch.setattr(config, 'tushare_enabled', False)
    with pytest.raises(ProviderError, match='可选增强'):
        tushare('trade_cal')
    with TestClient(app) as client:
        tasks = {t['id']: t for t in client.get('/api/v1/data/tasks').json()['data']}
        assert tasks['stocks']['enabled'] is True
        assert tasks['margin']['enabled'] is False
        assert client.post('/api/v1/data/tasks/margin/retry').status_code == 400
        assert client.post('/api/v1/data/backfill', json={'start': '2026-11-01', 'end': '2026-11-20'}).status_code == 400


def test_preview_preserves_core_data_when_optional_source_fails(monkeypatch):
    calendar(monkeypatch)
    calls = []
    def collect(task):
        calls.append(task)
        if task == 'main':
            raise ProviderError('公开接口暂不可用')
        if task == 'stocks':
            service.store('stocks', '2026-11-20', {'rows': parse_quotes(quote(), ['sh600519'])},
                          'tencent/quotes', True, '2026-11-20T15:00:00+08:00')
        return 1
    monkeypatch.setattr(service, 'collect', collect)
    result = service.free_preview()
    assert result['status'] == 'partial'
    assert 'margin' not in calls and 'etf' not in calls
    summary = service.latest('summary')
    assert summary.payload['metrics']['turnover'] == 1234500
    assert summary.payload['funds']['value'] is None
    assert not service.LOCK.locked()
