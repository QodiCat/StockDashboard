"""Free Eastmoney mobile history, aggregating Shanghai and Shenzhen in CNY.

The public history page uses /dc/ZJLX/getDBHistoryData. Fetch each market
separately: that endpoint does not document support for secid2.
"""
from datetime import date

import httpx

from ..config import config
from ..indicators import number
from .client import ProviderError

URL = 'https://emdatah5.eastmoney.com/dc/ZJLX/getDBHistoryData'
FIELDS = ('主力净流入-净额', '小单净流入-净额', '中单净流入-净额',
          '大单净流入-净额', '超大单净流入-净额')


def parse_history(body, code, market, expected_day):
    data = body.get('data') if isinstance(body, dict) else None
    if not isinstance(data, dict) or body.get('rc') != 0 or data.get('code') != code or data.get('market') != market:
        raise ProviderError('东方财富免费备用资金接口返回市场或状态异常', retryable=False)
    lines = data.get('klines')
    if not isinstance(lines, list) or not lines:
        raise ProviderError('东方财富免费备用资金历史为空', retryable=False)
    result = {}
    for line in lines:
        parts = line.split(',') if isinstance(line, str) else []
        if len(parts) != 15:
            raise ProviderError('东方财富免费备用资金字段发生变化', retryable=False)
        try:
            day = date.fromisoformat(parts[0]).isoformat()
        except ValueError:
            raise ProviderError('东方财富免费备用资金日期异常', retryable=False) from None
        values = [number(v) for v in parts[1:6]]
        if day in result or day > expected_day or any(v is None for v in values):
            raise ProviderError('东方财富免费备用资金日期重复、超前或金额缺失', retryable=False)
        result[day] = values
    if expected_day not in result:
        raise ProviderError('东方财富免费备用资金尚未覆盖目标交易日，保留上一有效数据', retryable=False)
    return result


def fetch_main_history(expected_day):
    if not config.akshare:
        raise ProviderError('免费公开数据源已禁用')
    histories = []
    try:
        with httpx.Client(timeout=min(config.timeout, 20)) as client:
            for market, code in ((1, '000001'), (0, '399001')):
                response = client.get(URL, params={
                    'secid': f'{market}.{code}', 'fields1': 'f1,f2,f3',
                    'fields2': ','.join(f'f{i}' for i in range(51, 66)),
                    'ut': 'b2884a393a59ad64002292a3e90d46a5'})
                response.raise_for_status()
                histories.append(parse_history(response.json(), code, market, expected_day))
    except httpx.HTTPError as exc:
        raise ProviderError(f'东方财富免费备用资金请求失败：{type(exc).__name__}，保留上一有效数据', retryable=False) from None
    except ValueError:
        raise ProviderError('东方财富免费备用资金响应不是有效 JSON', retryable=False) from None
    sh, sz = histories
    if sh.keys() != sz.keys():
        raise ProviderError('沪深资金历史日期不一致，未写入不完整合计', retryable=False)
    return [{'日期': day, **{field: sh[day][i] + sz[day][i] for i, field in enumerate(FIELDS)}}
            for day in sorted(sh)]
