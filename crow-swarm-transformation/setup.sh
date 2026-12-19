#!/usr/bin/env bash
# One-command setup for GitHub Codespaces / Ubuntu / Debian / macOS.
set -e
cd "$(dirname "$0")"

if command -v apt-get >/dev/null 2>&1; then
  SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
  $SUDO apt-get update -y
  $SUDO apt-get install -y python3-venv libgl1 libglib2.0-0 || \
  $SUDO apt-get install -y python3-venv libgl1-mesa-glx libglib2.0-0
fi

PY=python3
command -v python3.12 >/dev/null 2>&1 && PY=python3.12
$PY -m venv .venv
. .venv/bin/activate
python -m pip install --upgrade pip
pip install -r requirements.txt
python -c "import flask, cv2, numpy, mediapipe; print('Imports OK  (mediapipe', mediapipe.__version__ + ')')"
echo
echo "Setup complete. Start the app with:  ./run.sh"
