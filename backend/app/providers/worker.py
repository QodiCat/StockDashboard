"""Isolated AkShare calls: the parent enforces a hard process timeout."""
import contextlib
import json
import sys


def main():
    request = json.loads(sys.stdin.read())
    with contextlib.redirect_stdout(sys.stderr):
        import akshare as ak
        frame = getattr(ak, request['function'])(**request.get('params', {}))
    sys.stdout.write(frame.to_json(orient='records', force_ascii=False, date_format='iso'))


if __name__ == '__main__':
    main()
