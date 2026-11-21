"""Public Tencent quotes. Every saved snapshot retains the provider's quote time."""
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

import httpx

from ..config import config
from ..indicators import number
from .client import ProviderError, attempt

INDEX_SYMBOLS = ['sh000001', 'sz399001', 'sz399006', 'sh000688', 'sh000300', 'sh000905', 'sh000852']


def parse_quotes(text, symbols):
    result = {}
    for symbol, payload in re.findall(r'v_([a-z]{2}\d{6})="([^"]*)";', text):
        if symbol not in symbols:
            continue
        fields = payload.split('~')
        if len(fields) < 46 or fields[2] != symbol[2:]:
            raise ProviderError('腾讯行情字段异常，未保存不完整快照')
        try:
            stamp = datetime.strptime(fields[30], '%Y%m%d%H%M%S')
        except ValueError:
            raise ProviderError('腾讯报价缺少有效日期，未推断行情所属交易日') from None
        price, change, amount = number(fields[3]), number(fields[32]), number(fields[37])
        if price is None or change is None or amount is None:
            raise ProviderError('腾讯报价价格或成交额缺失')
        result[symbol] = {'code': symbol[2:], 'name': fields[1], 'price': price,
                          'change_pct': change, 'amount': amount * 10000,
                          'turnover_rate': number(fields[38]),
                          'market_cap': number(fields[45]) * 100000000 if number(fields[45]) is not None else None,
                          'quote_time': stamp.isoformat() + '+08:00'}
    if set(result) != set(symbols):
        raise ProviderError('腾讯返回的代码不完整，保留上一有效快照')
    return [result[s] for s in symbols]


def fetch_snapshot(task, expected_day):
    if not config.akshare:
        raise ProviderError('免费公开数据源已禁用，请启用 AKSHARE_ENABLED')
    with httpx.Client(timeout=min(config.timeout, 20)) as client:
        def get_json(params):
            def request():
                response = client.get('https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList', params=params)
                response.raise_for_status()
                body = response.json()
                if body.get('code') != 0 or not isinstance(body.get('data'), dict):
                    raise ProviderError('腾讯股票列表暂不可用')
                return body['data']
            return attempt(request)

        symbols = INDEX_SYMBOLS
        if task == 'stocks':
            params = {'_appver': '11.17.0', 'board_code': 'aStock', 'sort_type': 'price',
                      'direct': 'down', 'offset': '0', 'count': '200'}
            first = get_json(params)
            total = int(first['total'])
            if total < 1000 or total > 20000:
                raise ProviderError('腾讯全市场股票列表规模异常')
            with ThreadPoolExecutor(max_workers=4) as pool:
                pages = list(pool.map(lambda offset: get_json({**params, 'offset': str(offset)}), range(200, total, 200)))
            pages.insert(0, first)
            symbols = [r['code'] for page in pages for r in page['rank_list']]
            if len(symbols) != total or len(set(symbols)) != total or any(int(p['total']) != total for p in pages):
                raise ProviderError('腾讯股票列表分页不完整或重复，请稍后重试')
            if any(not re.fullmatch(r'(sh|sz|bj)\d{6}', s) for s in symbols):
                raise ProviderError('腾讯股票列表代码异常')

        def quotes(batch):
            def request():
                response = client.get('https://qt.gtimg.cn/q=' + ','.join(batch))
                response.raise_for_status()
                # Tencent's quote endpoint uses GBK when no charset header is provided.
                return parse_quotes(response.content.decode('gb18030'), batch)
            return attempt(request)

        batches = [symbols[i:i + 100] for i in range(0, len(symbols), 100)]
        with ThreadPoolExecutor(max_workers=4) as pool:
            rows = [r for batch in pool.map(quotes, batches) for r in batch]
    if any(r['quote_time'][:10] > expected_day for r in rows):
        raise ProviderError('报价日期与已确认交易日历不一致，请先刷新交易日历')
    current = [r for r in rows if r['quote_time'][:10] == expected_day]
    if not current or len(current) / len(rows) < .95:
        raise ProviderError('最新交易日报价覆盖不足95%，未写入不完整快照')
    return {'rows': current, 'universe_count': len(rows), 'excluded_stale': len(rows) - len(current),
            'data_time': max(r['quote_time'] for r in current)}
