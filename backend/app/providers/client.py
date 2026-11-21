import json
import os
import subprocess
import sys
import time

import httpx

from ..config import config
from ..indicators import number


class ProviderError(Exception):
    pass


def attempt(call):
    for i in range(config.retries + 1):
        try:
            return call()
        except Exception as exc:
            if i == config.retries:
                # Never expose HTTP request bodies, tokens, URLs or raw subprocess output.
                if isinstance(exc, ProviderError):
                    raise
                raise ProviderError(f'数据源请求失败：{type(exc).__name__}') from None
            time.sleep(2 ** i)


def akcall(function, **params):
    if not config.akshare:
        raise ProviderError('AkShare 已禁用')
    def run():
        result = subprocess.run([sys.executable, '-m', 'app.providers.worker'],
                                input=json.dumps({'function': function, 'params': params}),
                                capture_output=True, text=True, encoding='utf-8', timeout=config.timeout,
                                env={**os.environ, 'PYTHONIOENCODING': 'utf-8'})
        if result.returncode:
            raise ProviderError('AkShare 接口失败，请检查依赖、网络或上游字段变更')
        data = json.loads(result.stdout)
        if not isinstance(data, list):
            raise ProviderError('上游返回格式异常')
        return data
    return attempt(run)


def tushare(api_name, fields='', **params):
    if not config.tushare_enabled:
        raise ProviderError('此功能属于可选增强，请配置 TUSHARE_ENABLED=true 和有权限的 Token；免费预览无需启用')
    if not config.token:
        raise ProviderError('等待填写 TUSHARE_TOKEN')
    def run():
        with httpx.Client(timeout=config.timeout) as client:
            result = client.post('https://api.tushare.pro', json={
                'api_name': api_name, 'token': config.token, 'params': params, 'fields': fields})
            result.raise_for_status()
            body = result.json()
        if body.get('code') != 0:
            raise ProviderError(f'Tushare {api_name} 不可用（错误码 {body.get("code")}），请检查 Token 与接口权限')
        data = body.get('data') or {}
        rows = [dict(zip(data['fields'], row)) for row in data.get('items', [])]
        if len(rows) >= 5000 and 'limit' not in params:
            raise ProviderError('响应可能达到条数上限，需分市场或代码分页，已停止写入不完整数据')
        return rows
    return attempt(run)


def tushare_all(api_name, **params):
    rows, seen = [], set()
    for offset in range(0, 100000, 4000):
        page = tushare(api_name, **params, limit=4000, offset=offset)
        if not page:
            return rows
        for item in page:
            key = json.dumps(item, sort_keys=True)
            if key in seen:
                raise ProviderError('分页响应重复，已停止写入可能不完整的数据')
            seen.add(key)
            rows.append(item)
        if len(page) < 4000:
            return rows
    raise ProviderError('分页达到安全上限，请缩小日期范围')


def normalize_stocks(rows):
    result = []
    for r in rows:
        if '代码' not in r or '涨跌幅' not in r or '成交额' not in r:
            raise ProviderError('行情字段发生变化，已停止入库')
        result.append({'code': str(r['代码']).zfill(6), 'name': str(r.get('名称', '')),
                       'price': number(r.get('最新价')), 'change_pct': number(r.get('涨跌幅')),
                       'amount': number(r.get('成交额')), 'turnover_rate': number(r.get('换手率')),
                       'market_cap': number(r.get('总市值'))})
    if not result:
        raise ProviderError('行情返回空集，保留上一有效快照')
    return result


def normalize_pool(rows):
    for r in rows:
        if '代码' not in r:
            raise ProviderError('涨跌停池字段异常')
    return [{'code': str(r['代码']).zfill(6), 'name': r.get('名称'), 'industry': r.get('所属行业'),
             'boards': number(r.get('连板数')), 'price': number(r.get('最新价')),
             'change_pct': number(r.get('涨跌幅')), 'amount': number(r.get('成交额')),
             'first_seal': r.get('首次封板时间'), 'last_seal': r.get('最后封板时间'),
             'breaks': number(r.get('炸板次数'))} for r in rows]
