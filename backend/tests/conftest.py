import os
import tempfile

import pytest

temp = tempfile.TemporaryDirectory(prefix='market-tests-')
os.environ['DATABASE_URL'] = 'sqlite:///' + temp.name.replace('\\', '/') + '/tests.db'
os.environ['SCHEDULER_ENABLED'] = 'false'
os.environ['APP_USERNAME'] = ''
os.environ['APP_PASSWORD'] = ''
os.environ['TUSHARE_TOKEN'] = ''
os.environ['TUSHARE_ENABLED'] = 'false'

from app.db import Base, engine


@pytest.fixture(autouse=True)
def clean_database():
    Base.metadata.create_all(engine)
    yield
    Base.metadata.drop_all(engine)


def pytest_unconfigure(config):
    engine.dispose()
    temp.cleanup()
