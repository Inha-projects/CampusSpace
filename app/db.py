import os
from contextlib import contextmanager

import psycopg
from psycopg.rows import dict_row
from dotenv import load_dotenv

load_dotenv()


def get_connection():
    url = os.environ["DB_URL"]
    return psycopg.connect(url, row_factory=dict_row)


@contextmanager
def transaction():
    with get_connection() as connection:
        with connection.cursor() as cursor:
            yield connection, cursor
