#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="$(node -p "require('${ROOT_DIR}/package.json').version")"
RUNTIME_DIR="${ROOT_DIR}/whisperx"
CPU_PYTHON_DIR="${RUNTIME_DIR}/cpu/python"
FFMPEG_DIR="${RUNTIME_DIR}/ffmpeg"
RELEASE_DIR="${ROOT_DIR}/dist/release"
ARCHIVE_NAME="Caps-${VERSION}-Runtime-darwin-arm64.tar.gz"

echo "==> Building Caps ${VERSION} macOS (arm64) WhisperX + FFmpeg runtime"

if ! command -v uv >/dev/null 2>&1; then
  echo "Error: uv is required. Install it via https://docs.astral.sh/uv/" >&2
  exit 1
fi

rm -rf "${CPU_PYTHON_DIR}" "${FFMPEG_DIR}"
mkdir -p "${RUNTIME_DIR}/cpu" "${FFMPEG_DIR}" "${RELEASE_DIR}"

echo "==> Installing standalone Python 3.12 via uv"
uv python install 3.12
PYTHON_BIN="$(uv python find 3.12)"
PYTHON_PREFIX="$(cd "$(dirname "${PYTHON_BIN}")/.." && pwd -P)"

echo "==> Copying relocatable Python 3.12 base from ${PYTHON_PREFIX}"
cp -RL "${PYTHON_PREFIX}" "${CPU_PYTHON_DIR}"
rm -f "${CPU_PYTHON_DIR}"/lib/python*/EXTERNALLY-MANAGED
chmod +x "${CPU_PYTHON_DIR}/bin/python3"

echo "==> Preparing macOS requirements from scripts/requirements-cpu.txt"
MAC_REQS="$(mktemp)"
trap 'rm -f "${MAC_REQS}"' EXIT
tr -d '\r' < "${ROOT_DIR}/scripts/requirements-cpu.txt" | sed -E 's/\+cpu$//' > "${MAC_REQS}"

echo "==> Installing WhisperX Python dependencies"
uv pip install --python "${CPU_PYTHON_DIR}/bin/python3" --break-system-packages --no-cache -r "${MAC_REQS}"

echo "==> Applying vendored Caps WhisperX runtime overlay"
SITE_PACKAGES="$("${CPU_PYTHON_DIR}/bin/python3" -c "import sysconfig; print(sysconfig.get_paths()['purelib'])")"
cp -R "${ROOT_DIR}/scripts/runtime-overlay/whisperx/"* "${SITE_PACKAGES}/whisperx/"

echo "==> Trimming Python bytecode caches"
find "${CPU_PYTHON_DIR}" -type d -name "__pycache__" -exec rm -rf {} + 2>/dev/null || true
find "${CPU_PYTHON_DIR}" -type f -name "*.pyc" -delete 2>/dev/null || true

echo "==> Bundling relocatable arm64 FFmpeg (with libass, libx264, h264_videotoolbox)"
if ! brew list --formula ffmpeg-full >/dev/null 2>&1; then
  brew install ffmpeg-full
fi
FFMPEG_SRC="$(brew --prefix ffmpeg-full)/bin/ffmpeg"
if ! command -v dylibbundler >/dev/null 2>&1; then
  brew install dylibbundler
fi

cp "${FFMPEG_SRC}" "${FFMPEG_DIR}/ffmpeg"
chmod 755 "${FFMPEG_DIR}/ffmpeg"
mkdir -p "${FFMPEG_DIR}/lib"
dylibbundler -od -b -x "${FFMPEG_DIR}/ffmpeg" -d "${FFMPEG_DIR}/lib" -p "@executable_path/lib/"
codesign --force --sign - "${FFMPEG_DIR}/ffmpeg"
find "${FFMPEG_DIR}/lib" -name "*.dylib" -exec codesign --force --sign - {} \;

echo "==> Running macOS runtime smoke checks"
"${CPU_PYTHON_DIR}/bin/python3" -c "import torch, torchaudio, faster_whisper, whisperx; print('PyTorch:', torch.__version__, 'WhisperX OK')"
"${FFMPEG_DIR}/ffmpeg" -hide_banner -filters | grep -q " ass " || { echo "Error: FFmpeg missing libass filter" >&2; exit 1; }
"${FFMPEG_DIR}/ffmpeg" -hide_banner -encoders | grep -q "h264_videotoolbox" || { echo "Error: FFmpeg missing h264_videotoolbox encoder" >&2; exit 1; }
"${FFMPEG_DIR}/ffmpeg" -hide_banner -encoders | grep -q "libx264" || { echo "Error: FFmpeg missing libx264 encoder" >&2; exit 1; }

echo "==> Archiving ${ARCHIVE_NAME}"
tar -czf "${RELEASE_DIR}/${ARCHIVE_NAME}" -C "${RUNTIME_DIR}" cpu ffmpeg
shasum -a 256 "${RELEASE_DIR}/${ARCHIVE_NAME}" > "${RELEASE_DIR}/${ARCHIVE_NAME}.sha256"
echo "==> Done: ${RELEASE_DIR}/${ARCHIVE_NAME}"
