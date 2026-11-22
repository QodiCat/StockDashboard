"""Public daily history. Keep raw source definitions separate from quote metrics."""
from datetime import date

import httpx

from .client import ProviderError
from ..indicators import number

DC_URL = 'https://datacenter-web.eastmoney.com/api/data/v1/get'
KPL_URL = 'https://apphis.longhuvip.com/w1/api/index.php'


def report(client, name, columns, date_field, start, end):
    result, seen, expected = [], set(), None
    for page in range(1, 101):
        response = client.get(DC_URL, params={
            'reportName': name, 'columns': columns, 'pageNumber': page, 'pageSize': 500,
            'sortColumns': date_field, 'sortTypes': '-1',
            'filter': f"({date_field}>='{start}')({date_field}<='{end}')"})
        response.raise_for_status()
        body = response.json()
        data = body.get('result') or {}
        if not body.get('success') or not isinstance(data.get('data'), list):
            raise ProviderError(f'免费历史报表 {name} 不可用', retryable=False)
        if expected is None:
            expected = int(data['count'])
        if int(data['count']) != expected:
            raise ProviderError('免费历史报表分页总数变动，请稍后重试', retryable=False)
        for row in data['data']:
            key = tuple(sorted((k, str(v)) for k, v in row.items()))
            if key in seen:
                raise ProviderError('免费历史报表分页重复', retryable=False)
            day = str(row[date_field])[:10]
            if not start <= day <= end:
                raise ProviderError('免费历史报表日期超出请求范围', retryable=False)
            seen.add(key)
            result.append(row)
        if page >= int(data['pages']):
            if len(result) != expected:
                raise ProviderError('免费历史报表分页不完整', retryable=False)
            return result
    raise ProviderError('免费历史报表超过安全分页上限', retryable=False)


def emotion(client, day):
    response = client.post(KPL_URL, data={
        'a': 'GetPlateInfo_w38', 'c': 'HisLimitResumption', 'Date': day,
        'apiv': 'w47', 'PhoneOSNew': '1', 'VerSion': '6.2.20.2', 'Index': '0', 'st': '100'})
    response.raise_for_status()
    body = response.json()
    if str(body.get('errcode')) != '0' or body.get('date') != day or not isinstance(body.get('nums'), dict):
        raise ProviderError('历史情绪日期或状态不符，未保存', retryable=False)
    nums = body['nums']
    values = {k: number(nums.get(k)) for k in ('SZJS', 'XDJS', 'ZT', 'DT', 'ZBL', 'yestRase')}
    if any(values[k] is None for k in ('SZJS', 'XDJS', 'ZT', 'DT')):
        raise ProviderError('历史情绪家数缺失', retryable=False)
    if any(values[k] < 0 or not values[k].is_integer() for k in ('SZJS', 'XDJS', 'ZT', 'DT')):
        raise ProviderError('历史情绪家数异常', retryable=False)
    if values['SZJS'] + values['XDJS'] < 1000:
        raise ProviderError('历史情绪市场覆盖异常', retryable=False)
    # Only explicit consecutive-board labels are accepted; do not infer from price changes.
    boards = []
    for group in body.get('list', []):
        for stock in group.get('StockList', []):
            if len(stock) > 10 and (stock[9] == '首板' or str(stock[9]).endswith('连板')):
                count = number(stock[10])
                if count is not None and count >= 1:
                    boards.append(count)
    return {'up_count': values['SZJS'], 'down_count': values['XDJS'],
            'limit_up_count': values['ZT'], 'limit_down_count': values['DT'],
            'advance_ratio': values['SZJS'] / (values['SZJS'] + values['XDJS']),
            'ladder_height': max(boards) if boards else None,
            'yesterday_premium': values['yestRase'], 'break_rate_pct': values['ZBL'],
            'definition': '开盘啦收盘复盘口径；涨跌停含ST；不推算平盘家数或全市场有效证券数'}
