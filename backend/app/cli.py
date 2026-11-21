import argparse
import os

from .config import config
from .db import Base, engine


def main():
    parser = argparse.ArgumentParser(description='A-share market intelligence source deployment')
    sub = parser.add_subparsers(dest='command', required=True)
    sub.add_parser('serve')
    sub.add_parser('init-db')
    sub.add_parser('preview')
    collect = sub.add_parser('collect')
    collect.add_argument('task')
    backfill = sub.add_parser('backfill')
    backfill.add_argument('start')
    backfill.add_argument('end')
    args = parser.parse_args()
    if args.command == 'serve':
        import uvicorn
        uvicorn.run('app.main:app', host=os.getenv('APP_HOST') or '127.0.0.1',
                    port=int(os.getenv('APP_PORT') or '8000'), workers=1)
        return
    Base.metadata.create_all(engine)
    if args.command == 'preview':
        from .service import free_preview
        print(free_preview())
        return
    if args.command == 'collect':
        from .service import run_task
        print(run_task(args.task))
    elif args.command == 'backfill':
        from datetime import date
        start, end = date.fromisoformat(args.start), date.fromisoformat(args.end)
        if start > end or (end-start).days > 366:
            parser.error('start/end range must be ordered and at most 366 days')
        from .service import backfill as execute
        print(execute(args.start, args.end))


if __name__ == '__main__':
    main()
