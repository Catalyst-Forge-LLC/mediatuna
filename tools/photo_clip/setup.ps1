# Creates tools/photo_clip/.venv with CUDA PyTorch + open_clip. Run from the repo root
# or from the installed npm package directory:
#   powershell -ExecutionPolicy Bypass -File tools/photo_clip/setup.ps1
# macOS / Linux: bash tools/photo_clip/setup.sh
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$venv = Join-Path $here ".venv"
if (-not (Test-Path $venv)) { python -m venv $venv }
$py = Join-Path $venv "Scripts\python.exe"
& $py -m pip install --upgrade pip
& $py -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cu124
& $py -m pip install -r (Join-Path $here "requirements.txt")
& $py -c "import torch; print('CUDA:', torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else '')"
