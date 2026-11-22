from datetime import datetime
from zoneinfo import ZoneInfo

import httpx
import pytest

from app import service
from app.providers import funds
from app.providers.client import ProviderError


def body(code='000001', market=1, day='2026-11-20', main='-100'):
    return {'rc': 0, 'data': {'code': code, 'market': market,
            'klines': [','.join([day, main, '60', '40', '-70', '-30'] + ['0'] * 9)]}}


def test_two_markets_are_summed_in_yuan(monkeypatch):
    client_type = httpx.Client
    requests = []
    def handler(request):
        secid = request.url.params['secid']
        requests.append(secid)
        return httpx.Response(200, json=body() if secid == '1.000001' else body('399001', 0, main='-200'))
    monkeypatch.setattr(funds.httpx, 'Client', lambda **kw: client_type(transport=httpx.MockTransport(handler), **kw))
    rows = funds.fetch_main_history('2026-11-20')
    assert requests == ['1.000001', '0.399001']
    assert rows[0]['主力净流入-净额'] == -300
    assert rows[0]['超大单净流入-净额'] == -60


@pytest.mark.parametrize('change', ['market', 'stale', 'future', 'nan', 'duplicate', 'schema'])
def test_bad_history_is_rejected(change):
    b = body()
    data = b['data']
    if change == 'market':
        data['market'] = 0
    elif change == 'stale':
        b = body(day='2026-11-19')
    elif change == 'future':
        b = body(day='2026-11-23')
    elif change == 'nan':
        b = body(main='nan')
    elif change == 'duplicate':
        data['klines'] *= 2
    else:
        data['klines'] = ['2026-11-20,-1']
    with pytest.raises(ProviderError):
        funds.parse_history(b, '000001', 1, '2026-11-20')


def test_date_mismatch_between_markets_is_rejected(monkeypatch):
    client_type = httpx.Client
    def handler(request):
        b = body() if request.url.params['secid'] == '1.000001' else body('399001', 0)
        if b['data']['market'] == 1:
            b['data']['klines'].append(body(day='2026-11-19')['data']['klines'][0])
        return httpx.Response(200, json=b)
    monkeypatch.setattr(funds.httpx, 'Client', lambda **kw: client_type(transport=httpx.MockTransport(handler), **kw))
    with pytest.raises(ProviderError, match='日期不一致'):
        funds.fetch_main_history('2026-11-20')


def test_fallback_reaches_summary_without_generating_score(monkeypatch):
    monkeypatch.setattr(service, 'now_cn', lambda: datetime(2026, 11, 22, 18, tzinfo=ZoneInfo('Asia/Shanghai')))
    def blocked(*args, **kwargs):
        raise ProviderError('疑似限流', retryable=False)
    monkeypatch.setattr(service, 'akcall', blocked)
    monkeypatch.setattr(service, 'fetch_main_history', lambda day: [
        {'日期': day, **dict(zip(funds.FIELDS, [-300, 100, 200, -200, -100]))}])
    service.store('stocks', '2026-11-20', {'rows': [
        {'code': '600001', 'name': '测试', 'price': 10, 'change_pct': 1, 'amount': 10000}]}, 'tencent/quotes', True)
    result = service.run_task('main', '2026-11-20')
    assert result['status'] == 'ok'
    assert service.latest('main').source == 'eastmoney/h5/history'
    assert service.latest('main').payload['main_net'] == -300
    assert service.latest('summary').payload['metrics']['main_net'] == -300
    assert service.latest('summary').payload['funds']['value'] is None
