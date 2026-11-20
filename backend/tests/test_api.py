from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.config import config
from app.db import Dataset, Session, SignalEvent
from app.main import app
from app.providers.client import ProviderError
from app.service import envelope, latest, run_task, store
from app.signals import evaluate, seed


def test_unconfigured_system_starts_without_fabricating_values():
    with TestClient(app) as client:
        result = client.get('/api/v1/market/overview').json()
        assert result['data'] is None and result['status'] == 'missing'
        assert client.get('/api/v1/health').status_code == 200
        assert client.get('/api/v1/data/sources').json()['data'][1]['configured'] is False
        assert client.get('/api/v1/market/history/export').text.startswith('\ufefftrade_date')
        assert client.get('/api/v1/data/tasks').status_code == 200


def test_validation_auth_and_no_token_exposure(monkeypatch):
    with TestClient(app) as client:
        assert client.put('/api/v1/settings', json={'emotion_weights': {'bad': 1}}).status_code == 422
        assert client.put('/api/v1/settings', json={'window': 20, 'minimum_samples': 60}).status_code == 422
        assert client.post('/api/v1/data/backfill', json={'start': '2026-12-31', 'end': '2026-01-01'}).status_code == 422
        assert client.post('/api/v1/data/tasks/unknown/retry').status_code == 404
        monkeypatch.setattr(config, 'username', 'test')
        monkeypatch.setattr(config, 'password', 'password')
        assert client.get('/api/v1/settings').status_code == 401
        assert client.get('/api/v1/settings', auth=('test', 'password')).status_code == 200
        monkeypatch.setattr(config, 'token', 'private-test-token')
        assert 'private-test-token' not in client.get('/api/v1/data/sources', auth=('test', 'password')).text


def test_provider_failure_preserves_cached_data(monkeypatch):
    store('main', '2026-11-19', {'main_net': 123}, 'test', True)
    def fail(*args, **kwargs):
        raise ProviderError('上游接口不可用')
    monkeypatch.setattr('app.service.collect', fail)
    assert run_task('main')['status'] == 'error'
    assert latest('main').payload['main_net'] == 123


def test_idempotent_storage_and_conservative_available_at():
    first = store('main', '2020-01-01', {'main_net': 1}, 'test', True)
    second = store('main', '2020-01-01', {'main_net': 2}, 'test', True)
    assert first == second
    assert datetime.fromisoformat(latest('main').available_at).year >= 2026


def test_delayed_provisional_snapshot_is_labelled():
    store('stocks', '2026-11-19', {'rows': []}, 'test')
    row = latest('stocks')
    row.collected_at = (datetime.now(timezone.utc) - timedelta(hours=3)).isoformat()
    assert envelope(row)['status'] == 'delayed'


def test_signal_dedup_and_cooldown():
    seed()
    payload = {'metrics': {}, 'emotion': {'value': 10}, 'funds': {'value': None}, 'formula_version': 'v1'}
    evaluate(1, payload, '2026-11-19')
    evaluate(1, payload, '2026-11-19')
    evaluate(2, payload, '2026-11-19')
    with Session() as db:
        assert len(list(db.scalars(select(SignalEvent)).all())) == 1


def test_websocket_returns_missing_state():
    with TestClient(app) as client:
        with client.websocket_connect('/ws/market') as ws:
            assert ws.receive_json()['status'] == 'missing'
