import os
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy.engine import make_url

ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT / '.env')
(ROOT / 'data').mkdir(exist_ok=True)


class Config:
    database_url = os.getenv('DATABASE_URL') or f'sqlite:///{(ROOT / "data/market.db").as_posix()}'
    token = os.getenv('TUSHARE_TOKEN', '')
    tushare_enabled = os.getenv('TUSHARE_ENABLED', 'false').lower() == 'true'
    etf_codes = [s.strip() for s in os.getenv('ETF_CODES', '510300.SH,510500.SH,512100.SH,588000.SH,159915.SZ').split(',') if s.strip()]
    username = os.getenv('APP_USERNAME', '')
    password = os.getenv('APP_PASSWORD', '')
    akshare = os.getenv('AKSHARE_ENABLED', 'true').lower() == 'true'
    scheduler = os.getenv('SCHEDULER_ENABLED', 'true').lower() == 'true'
    interval = max(30, int(os.getenv('COLLECT_INTERVAL_SECONDS', '60')))
    timeout = max(5, int(os.getenv('PROVIDER_TIMEOUT_SECONDS', '90')))
    retries = min(5, max(0, int(os.getenv('PROVIDER_RETRIES', '2'))))
    origins = os.getenv('CORS_ORIGINS', 'http://localhost:5173,http://127.0.0.1:5173').split(',')


config = Config()
url = make_url(config.database_url)
if url.drivername.startswith('sqlite') and url.database and url.database != ':memory:':
    database_path = Path(url.database)
    if not database_path.is_absolute():
        database_path = ROOT / database_path
    database_path.parent.mkdir(parents=True, exist_ok=True)
    config.database_url = str(url.set(database=database_path.as_posix()))
