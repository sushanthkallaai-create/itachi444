#!/usr/bin/env bash
cd "$(dirname "$0")"
[ -d .venv ] || { echo "Run ./setup.sh first"; exit 1; }
. .venv/bin/activate
python app.py
