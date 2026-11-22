"""Isolated AkShare calls: the parent enforces a hard process timeout."""
import contextlib
import json
import sys


def error_code(exc):
    """Return only a category; upstream exceptions may contain credentials/URLs."""
    chain, seen = [], set()
    while exc is not None and id(exc) not in seen:
        seen.add(id(exc))
        chain.append(exc)
        exc = exc.__cause__ or exc.__context__
    for error in chain:
        status = getattr(getattr(error, 'response', None), 'status_code', None)
        if type(error).__name__ == 'Push2RateLimitError' or status == 429:
            return 'rate_limited'
    if any(isinstance(error, ImportError) for error in chain):
        return 'dependency'
    if any('Timeout' in type(error).__name__ for error in chain):
        return 'timeout'
    if any(type(error).__name__ in ('ConnectionError', 'ProxyError', 'RemoteDisconnected', 'ProtocolError') for error in chain):
        return 'connection'
    if any(isinstance(error, (KeyError, ValueError, TypeError, AttributeError)) for error in chain):
        return 'schema'
    return 'unknown'


def main():
    request = json.loads(sys.stdin.read())
    try:
        with contextlib.redirect_stdout(sys.stderr):
            import akshare as ak
            frame = getattr(ak, request['function'])(**request.get('params', {}))
            result = frame.to_json(orient='records', force_ascii=False, date_format='iso')
    except Exception as exc:
        sys.stdout.write(json.dumps({'error': error_code(exc)}))
        return 1
    sys.stdout.write(result)
    return 0


if __name__ == '__main__':
    sys.exit(main())
