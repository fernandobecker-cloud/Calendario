#!/usr/bin/env bash
set -euo pipefail

PORT="${PORT:-10000}"

# Instancia gratuita do Render (512 MB): 1 worker basta e economiza memoria.
exec gunicorn server:app \
  --worker-class uvicorn.workers.UvicornWorker \
  --workers 1 \
  --bind "0.0.0.0:$PORT" \
  --timeout 120 \
  --keep-alive 75
