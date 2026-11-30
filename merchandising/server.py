"""Entrypoint: gunicorn server:app (Render) ou python server.py (local)."""

from backend.app import app

if __name__ == "__main__":
    import uvicorn

    uvicorn.run("server:app", host="127.0.0.1", port=8001, reload=True)
