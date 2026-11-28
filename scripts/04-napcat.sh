#!/bin/bash
# NapCat：QQ 网关
set -e
DIR=${DAFEIYU_ROOT:-}/srv/dsh/napcat
mkdir -p "$DIR"/data/{qq,config,plugins}
cd "$DIR"

EXISTING_CONFIG=''
for candidate in compose.yaml compose.yml docker-compose.yaml docker-compose.yml; do
  if [ -e "$candidate" ] || [ -L "$candidate" ]; then EXISTING_CONFIG=$candidate; break; fi
done
if [ -z "$EXISTING_CONFIG" ]; then
  umask 077
  TOKEN=$(openssl rand -hex 24)
  CONFIG=$(mktemp "$DIR/.compose.XXXXXX")
  trap 'rm -f "$CONFIG"' EXIT
  cat > "$CONFIG" <<EOF
services:
  napcat:
    image: mlikiowa/napcat-docker:latest
    container_name: napcat
    restart: unless-stopped
    environment:
      - TZ=Asia/Shanghai
      - MODE=ws
      - WEBUI_TOKEN=$TOKEN
    ports:
      - "127.0.0.1:6099:6099"
      - "127.0.0.1:3000:3000"
      - "127.0.0.1:3001:3001"
    volumes:
      - ./data/qq:/app/.config/QQ
      - ./data/config:/app/napcat/config
      - ./data/plugins:/app/napcat/plugins
EOF
  # Atomic first-write only; a concurrent installer must never overwrite it.
  if ln "$CONFIG" docker-compose.yml 2>/dev/null; then
    docker compose pull
  else
    echo "Preserving existing docker-compose.yml"
  fi
else
  echo "Preserving existing docker-compose.yml (image, ports and credentials)"
fi
docker compose up -d --pull missing
sleep 30

echo "=== WEBUI_TOKEN ==="
echo "查看 $DIR 中 Compose 配置已有的 WEBUI_TOKEN"
echo
echo "=== 二维码 ==="
docker cp napcat:/app/napcat/cache/qrcode.png /tmp/qq-qr.png 2>/dev/null && \
  echo "二维码在 /tmp/qq-qr.png，scp 下来扫" || echo "还没生成，等一会再看 docker logs napcat"
echo
echo "=== 登录后还要做的 ==="
echo "1. WebUI (SSH 隧道 ssh -L 6099:127.0.0.1:6099) 里启用 OneBot WS 3001（Universal）"
echo "2. Aurabot 面板将 httpUrl 留空，wsUrl 填 ws://127.0.0.1:3001"
echo "   autoStart / autoAttach 必须关！"
