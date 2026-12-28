#!/usr/bin/env bash
# NetPulse macOS 一键自动安装脚本（自动清除隔离属性，免 Gatekeeper 弹窗）
#
# 用法：
#   1) 自动从 GitHub Releases 下载最新版安装（支持 Apple Silicon M1+ 与 Intel）：
#      curl -fsSL https://raw.githubusercontent.com/MiraElon/netpulse/main/scripts/install-macos.sh | bash
#   2) 私有仓库（需传入 GitHub Token）：
#      GITHUB_TOKEN=ghp_xxx curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" \
#        https://raw.githubusercontent.com/MiraElon/netpulse/main/scripts/install-macos.sh | bash
#   3) 安装自定义 HTTP/HTTPS 地址或本地 .dmg 文件：
#      bash scripts/install-macos.sh /path/to/NetPulse.dmg
#      bash scripts/install-macos.sh https://example.com/NetPulse.dmg

set -euo pipefail

REPO="${NETPULSE_REPO:-MiraElon/netpulse}"
APP_NAME="NetPulse.app"
DEST_APP="/Applications/${APP_NAME}"
SOURCE="${1:-}"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "❌ 本脚本仅适用于 macOS。"
  exit 1
fi

TMP_DIR="$(mktemp -d -t netpulse-install.XXXXXX)"
MOUNT_DIR=""

cleanup() {
  if [[ -n "${MOUNT_DIR}" && -d "${MOUNT_DIR}" ]]; then
    hdiutil detach "${MOUNT_DIR}" -quiet -force >/dev/null 2>&1 || true
  fi
  rm -rf "${TMP_DIR}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

DMG_PATH=""

if [[ -n "${SOURCE}" ]]; then
  if [[ -f "${SOURCE}" ]]; then
    DMG_PATH="${SOURCE}"
    echo "📦 使用本地安装包: ${DMG_PATH}"
  elif [[ "${SOURCE}" =~ ^https?:// ]]; then
    DMG_PATH="${TMP_DIR}/NetPulse.dmg"
    echo "⬇️  正在下载: ${SOURCE}"
    curl -fL --progress-bar "${SOURCE}" -o "${DMG_PATH}"
  else
    echo "❌ 无效的安装包路径或 URL: ${SOURCE}"
    exit 1
  fi
else
  ARCH="$(uname -m)"
  if [[ "${ARCH}" == "arm64" ]]; then
    PREFER_PATTERN="aarch64"
  else
    PREFER_PATTERN="x64"
  fi
  echo "🔍 检测到架构: ${ARCH}，正在查询 ${REPO} 最新 Release..."

  CURL_AUTH=()
  if [[ -n "${GITHUB_TOKEN:-}" ]]; then
    CURL_AUTH=(-H "Authorization: Bearer ${GITHUB_TOKEN}")
  fi

  API_JSON="$(curl -fsSL ${CURL_AUTH[@]+"${CURL_AUTH[@]}"} \
    -H "Accept: application/vnd.github+json" \
    "https://api.github.com/repos/${REPO}/releases/latest")"

  ASSET_URL="$(python3 - "${PREFER_PATTERN}" "${API_JSON}" <<'PY'
import json, sys

prefer = sys.argv[1]
data = json.loads(sys.argv[2])
assets = [a for a in data.get("assets", []) if a.get("name", "").endswith(".dmg")]

def pick(assets):
    for a in assets:
        if prefer in a["name"]:
            return a
    for a in assets:
        if "universal" in a["name"]:
            return a
    return assets[0] if assets else None

chosen = pick(assets)
if chosen:
    print(chosen.get("url") or "")
PY
)"

  if [[ -z "${ASSET_URL}" ]]; then
    echo "❌ 未找到可用的 .dmg Release 资源。请确认仓库已发布至少一个 Release，或直接传入本地 .dmg 路径。"
    exit 1
  fi

  DMG_PATH="${TMP_DIR}/NetPulse.dmg"
  echo "⬇️  正在下载最新版 .dmg..."
  curl -fL --progress-bar ${CURL_AUTH[@]+"${CURL_AUTH[@]}"} \
    -H "Accept: application/octet-stream" \
    "${ASSET_URL}" -o "${DMG_PATH}"
fi

echo "💿 正在挂载磁盘镜像..."
MOUNT_DIR="${TMP_DIR}/mnt"
mkdir -p "${MOUNT_DIR}"
hdiutil attach "${DMG_PATH}" -nobrowse -readonly -quiet -mountpoint "${MOUNT_DIR}"

SRC_APP="${MOUNT_DIR}/${APP_NAME}"
if [[ ! -d "${SRC_APP}" ]]; then
  # 兜底查找镜像内的第一个 .app
  SRC_APP="$(find "${MOUNT_DIR}" -maxdepth 2 -name "*.app" -type d | head -n 1 || true)"
fi

if [[ -z "${SRC_APP}" || ! -d "${SRC_APP}" ]]; then
  echo "❌ 镜像内未找到 ${APP_NAME}。"
  exit 1
fi

echo "🚀 正在安装到 ${DEST_APP}..."
if pgrep -x "netpulse-app" >/dev/null 2>&1; then
  pkill -x "netpulse-app" >/dev/null 2>&1 || true
  sleep 1
fi

rm -rf "${DEST_APP}"
cp -R "${SRC_APP}" "${DEST_APP}"

echo "🔓 正在清除 macOS 隔离属性（免“无法验证开发者 / 已损坏”弹窗）..."
xattr -cr "${DEST_APP}"

echo "✅ NetPulse 安装完成！正在启动..."
open -a "${DEST_APP}" || true
