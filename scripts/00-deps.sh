#!/bin/bash
# 装基础依赖；--node-only 仅准备所有 unit 共用的 Node 与 pnpm 路径。
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
source "$SCRIPT_DIR/install-common.sh"
if [ "${1:-}" != --node-only ] && ! command -v curl >/dev/null; then
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl xz-utils
fi
install_node_runtime "${DAFEIYU_ROOT:-}"
if [ "${1:-}" = --node-only ]; then exit 0; fi

echo "=== ffmpeg / unzip / curl ==="
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ffmpeg unzip curl git python3 >/dev/null

echo "=== docker ==="
if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sh
fi

echo "=== swap（2G，防 OOM）==="
if ! swapon --show | grep -q swapfile; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo "swap 加好了"
fi

echo "=== 时区 ==="
timedatectl set-timezone Asia/Shanghai 2>/dev/null || true

echo "=== 完成 ==="
node -v; pnpm -v; ffmpeg -version | sed -n '1p'; docker --version
