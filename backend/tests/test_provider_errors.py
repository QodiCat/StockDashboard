import io
import json
import subprocess
import sys
from types import SimpleNamespace

import pytest

from app import service
from app.config import config
from app.db import Session, TaskLog
from app.providers import client, worker
from sqlalchemy import select


@pytest.fixture(autouse=True)
def clear_cooldown(monkeypatch):
    monkeypatch.setattr(client, 'AK_COOLDOWNS', {})
    monkeypatch.setattr(config, 'akshare', True)
    monkeypatch.setattr(config, 'retries', 2)


def test_worker_reports_category_without_leaking_exception(monkeypatch):
    rate_error = type('Push2RateLimitError', (Exception,), {})
    def fail():
        raise rate_error('https://example.com?token=secret')
    monkeypatch.setitem(sys.modules, 'akshare', SimpleNamespace(test=fail))
    monkeypatch.setattr(sys, 'stdin', io.StringIO('{"function":"test"}'))
    output = io.StringIO()
    monkeypatch.setattr(sys, 'stdout', output)
    assert worker.main() == 1
    assert json.loads(output.getvalue()) == {'error': 'rate_limited'}
    assert 'secret' not in output.getvalue()


def test_wrapped_rate_limit_and_other_error_categories():
    wrapped = RuntimeError('wrapper')
    wrapped.__cause__ = type('Push2RateLimitError', (Exception,), {})()
    assert worker.error_code(wrapped) == 'rate_limited'
    http_error = RuntimeError('http')
    http_error.response = SimpleNamespace(status_code=429)
    assert worker.error_code(http_error) == 'rate_limited'
    assert worker.error_code(ImportError()) == 'dependency'
    assert worker.error_code(TimeoutError()) == 'timeout'
    assert worker.error_code(ConnectionError()) == 'connection'
    assert worker.error_code(KeyError('field')) == 'schema'


def test_rate_limit_stops_retries_and_cools_shared_host(monkeypatch):
    calls = []
    clock = [100.0]
    monkeypatch.setattr(client.time, 'monotonic', lambda: clock[0])
    def run(*args, **kwargs):
        calls.append(args)
        return SimpleNamespace(returncode=1, stdout='{"error":"rate_limited"}')
    monkeypatch.setattr(client.subprocess, 'run', run)
    monkeypatch.setattr(client.time, 'sleep', lambda _: pytest.fail('rate limit must not retry'))
    with pytest.raises(client.ProviderError, match='暂停请求 40 分钟'):
        client.akcall('stock_fund_flow_market_em')
    with pytest.raises(client.ProviderError, match='暂停请求'):
        client.akcall('stock_fund_flow_sector_rank_em')
    assert len(calls) == 1
    # Calendar uses a different host and remains available.
    monkeypatch.setattr(client.subprocess, 'run', lambda *a, **kw: SimpleNamespace(returncode=0, stdout='[]'))
    assert client.akcall('calendar_trade_date_hist_sina') == []
    clock[0] += client.RATE_LIMIT_COOLDOWN + 1
    assert client.akcall('stock_fund_flow_market_em') == []


@pytest.mark.parametrize('stdout', ['not json', '{"error":"https://example.com?token=secret"}', '{"error":[]}'])
def test_untrusted_worker_output_is_not_shown(monkeypatch, stdout):
    monkeypatch.setattr(config, 'retries', 0)
    monkeypatch.setattr(client.subprocess, 'run', lambda *a, **kw: SimpleNamespace(returncode=1, stdout=stdout))
    with pytest.raises(client.ProviderError, match='未分类异常') as exc:
        client.akcall('test')
    assert 'secret' not in str(exc.value)


def test_process_timeout_has_actionable_message(monkeypatch):
    monkeypatch.setattr(config, 'retries', 0)
    def run(*args, **kwargs):
        raise subprocess.TimeoutExpired('private command', 10)
    monkeypatch.setattr(client.subprocess, 'run', run)
    with pytest.raises(client.ProviderError, match='请求超时'):
        client.akcall('test')


def test_failed_main_keeps_cache_and_records_rate_limit(monkeypatch):
    service.store('main', '2026-11-20', {'main_net': 123}, 'akshare/eastmoney', True)
    monkeypatch.setattr(service, 'akcall', client.akcall)
    monkeypatch.setattr(client.subprocess, 'run', lambda *a, **kw: SimpleNamespace(returncode=1, stdout='{"error":"rate_limited"}'))
    def unavailable(day):
        raise client.ProviderError('备用接口不可用')
    monkeypatch.setattr(service, 'fetch_main_history', unavailable)
    result = service.run_task('main', '2026-11-20')
    assert result['status'] == 'error'
    assert service.latest('main').payload['main_net'] == 123
    with Session() as db:
        log = db.scalar(select(TaskLog).order_by(TaskLog.id.desc()).limit(1))
        assert '疑似限流' in log.message
        assert log.records == 0
