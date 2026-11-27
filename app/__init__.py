from datetime import date, datetime, time

from flask import Flask
from flask.json.provider import DefaultJSONProvider

from .routes import api


class JSONProvider(DefaultJSONProvider):
    """Sends dates as ISO strings (2026-11-19) and times as HH:MM.

    Flask's default sends dates in the HTTP format and cannot encode `time`
    at all, which made /api/slots and /api/reservations fail.
    """

    @staticmethod
    def default(o):
        if isinstance(o, datetime):
            return o.isoformat(timespec="seconds")
        if isinstance(o, date):
            return o.isoformat()
        if isinstance(o, time):
            return o.strftime("%H:%M")
        return DefaultJSONProvider.default(o)


def create_app():
    app = Flask(__name__, static_folder="static", static_url_path="/static")
    app.json = JSONProvider(app)
    app.register_blueprint(api)

    @app.get("/")
    def index():
        return app.send_static_file("index.html")

    return app
