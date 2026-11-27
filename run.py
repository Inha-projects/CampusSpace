import os

from app import create_app

app = create_app()

if __name__ == "__main__":
    # macOS uses port 5000 for AirPlay; run with PORT=5050 python run.py in that case.
    app.run(debug=True, port=int(os.environ.get("PORT", 5000)))
