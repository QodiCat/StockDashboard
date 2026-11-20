from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from app import service
from app.db import Session, SignalEvent
from app.main import history, scheduled_tick
from app.providers.client import ProviderError, normalize_stocks, tushare_all
from sqlalchemy import select


def test_paginated_provider_fetches_all_and_detects_duplicate_pages(monkeypatch):
    calls = []
    def pages(api, **params):
        calls.append(params['offset'])
        return [{'id': n} for n in range(4000)] if params['offset'] == 0 else [{'id': 4000}]
    monkeypatch.setattr('app.providers.client.tushare', pages)
    assert len(tushare_all('daily')) == 4001
    assert calls == [0, 4000]
    monkeypatch.setattr('app.providers.client.tushare', lambda *a, **k: [{'id': n} for n in range(4000)])
    with pytest.raises(ProviderError, match='分页响应重复'):
        tushare_all('daily')


def test_schema_drift_is_not_silently_accepted():
    with pytest.raises(ProviderError, match='字段'):
        normalize_stocks([{'unknown': 1}])


def test_historical_pipeline_units_adjustment_and_no_retroactive_alerts(monkeypatch):
    service.store('calendar', '2026-11-20', {'rows': [
        {'date': '2026-10-30', 'open': True}, {'date': '2026-11-02', 'open': True},
        {'date': '2026-11-03', 'open': True}, {'date': '2026-11-20', 'open': True}]}, 'test', True)
    monkeypatch.setattr(service, 'now_cn', lambda: datetime(2026, 11, 20, 10, tzinfo=ZoneInfo('Asia/Shanghai')))
    def provider(api, **params):
        if api == 'daily':
            return [{'ts_code': '000001.SZ', 'close': 11, 'open': 10, 'high': 11, 'low': 10, 'amount': 100, 'pct_chg': 10}]
        if api == 'adj_factor':
            return [{'ts_code': '000001.SZ', 'adj_factor': 2}]
        if api == 'stk_limit':
            return [{'ts_code': '000001.SZ', 'up_limit': 11, 'down_limit': 9}]
        raise AssertionError(api)
    monkeypatch.setattr(service, 'tushare_all', provider)
    result = service.backfill('2026-11-02', '2026-11-03')
    assert result == {'status': 'ok', 'days': 2}
    row = service.latest('stock_daily').payload['rows'][0]
    assert row['amount'] == 100000
    assert row['adj_close'] == 22
    assert row['code'] == '000001'
    summary = service.latest('summary')
    assert summary.is_final is True
    assert summary.payload['metrics']['limit_up'] == 1
    assert summary.payload['metrics']['ladder_height'] is None
    assert summary.payload['emotion']['value'] is None
    with Session() as db:
        assert list(db.scalars(select(SignalEvent))) == []
    # Idempotent backfill and no invented live credentials.
    assert service.backfill('2026-11-02', '2026-11-03')['status'] == 'ok'
    assert len(service.records('stock_daily')) == 2


def test_historical_series_do_not_splice_providers():
    payload = {'metrics': {}, 'emotion': {'value': None}, 'funds': {'value': None}}
    service.store('summary', '2026-11-02', payload, 'indicator-engine/tushare/daily', True)
    service.store('summary', '2026-11-03', payload, 'indicator-engine/akshare/eastmoney', True)
    assert len(history(None, None, 250, 'auto')['data']) == 1
    assert history(None, None, 250, 'tushare')['data'][0]['trade_date'] == '2026-11-02'


def test_lunch_and_holiday_do_not_poll(monkeypatch):
    calls = []
    monkeypatch.setattr('app.main.run_task', lambda *a, **k: calls.append(a))
    monkeypatch.setattr('app.main.calendar_day', lambda: {'date': '2026-11-20', 'open': True})
    monkeypatch.setattr('app.main.now_cn', lambda: datetime(2026, 11, 20, 12, tzinfo=ZoneInfo('Asia/Shanghai')))
    scheduled_tick()
    assert calls == []
    monkeypatch.setattr('app.main.calendar_day', lambda: {'date': '2026-11-21', 'open': False})
    scheduled_tick()
    assert calls == []
