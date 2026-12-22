#!/usr/bin/env bash
# Creates tools/photo_clip/.venv with PyTorch + open_clip. Run from the repo root:
#   bash tools/photo_clip/setup.sh
# Uses CUDA wheels when nvidia-smi is present; otherwise the default CPU/macOS wheels.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
venv="$here/.venv"
python="${MEDIATUNA_PYTHON_BOOTSTRAP:-python3}"
if [[ ! -x "$venv/bin/python" ]]; then
  "$python" -m venv "$venv"
fi
py="$venv/bin/python"
"$py" -m pip install --upgrade pip
if command -v nvidia-smi >/dev/null 2>&1; then
  "$py" -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cu124
else
  "$py" -m pip install torch torchvision
fi
"$py" -m pip install -r "$here/requirements.txt"
"$py" -c "import torch; print('CUDA:', torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else '')"
