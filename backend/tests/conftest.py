import os
import sys
import tempfile

# Point DB to an isolated temporary SQLite file BEFORE importing app/database
_tmp_db = os.path.join(tempfile.gettempdir(), "mm_pytest_suite.db")
if os.path.exists(_tmp_db):
    try:
        os.remove(_tmp_db)
    except OSError:
        pass

os.environ["SQLITE_DB_PATH"] = _tmp_db
os.environ.pop("DATABASE_URL", None)
os.environ.pop("POSTGRES_URL", None)

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

import pytest
from fastapi.testclient import TestClient
from main import app


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:
        yield c
