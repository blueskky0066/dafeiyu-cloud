#!/bin/bash
# 在服务器上装三个插件 + 建 profile
set -euo pipefail
INSTALL_ROOT="${DAFEIYU_ROOT:-}"
export PATH="$INSTALL_ROOT/usr/local/node22bin:$INSTALL_ROOT/usr/local/bin:$PATH"
DSH_DIR="$INSTALL_ROOT/srv/dsh"
source "$(dirname "$0")/install-common.sh"
PKG="$(cd "$(dirname "$0")/.." && pwd)"

mkdir -p "$DSH_DIR/plugins"
cd "$DSH_DIR/plugins"

echo "=== 拉插件源码 ==="
# Commit identities from the running installation. Never advance a patched checkout.
while read -r repo dir commit; do
  if [ -d "$dir/.git" ]; then
    actual=$(git -C "$dir" rev-parse HEAD)
    if [ "$actual" != "$commit" ]; then
      echo "Review plugin version before upgrading $dir: expected $commit, found $actual" >&2
      exit 1
    fi
  else
    stage=$(mktemp -d "./.$dir.XXXXXX")
    trap 'rm -rf -- "$stage"' EXIT
    git -C "$stage" init --quiet
    git -C "$stage" remote add origin "https://github.com/$repo.git"
    git -C "$stage" fetch --quiet --depth 1 origin "$commit"
    git -C "$stage" checkout --quiet --detach "$commit"
    test ! -e "$dir" && test ! -L "$dir" || { echo "Existing unmanaged $dir" >&2; exit 1; }
    python3 -c 'import os,sys; os.rename(sys.argv[1],sys.argv[2])' "$stage" "$dir"
    trap - EXIT
  fi
done < "$PKG/scripts/plugins.lock"

echo "=== 打进修补 ==="
# Refuse an unreviewed upstream version; reruns preserve the patched source.
node "$PKG/plugins/heybox-refresh/apply.mjs" "$DSH_DIR/plugins/heybox/lib/automation.js"
cp "$PKG/plugins/aurabot-src/hub.js"     aurabot/src/chat/hub.js
mkdir -p aurabot/src/features aurabot/src/onebot
cp "$PKG/runtime-quality/delivery-store.mjs" "$PKG/claude-world/context-budget.mjs" aurabot/src/features/
cp "$PKG/dafeiyu-recovery/onebot-client.mjs" aurabot/src/onebot/client.js
cp "$PKG/plugins/aurabot-src/config.js"  aurabot/src/core/config.js
cp "$PKG/plugins/aurabot-src/cordis.patch.yml" aurabot/cordis.patch.yml
node --check aurabot/src/chat/hub.js && node --check aurabot/src/core/config.js
echo "修补已应用"

echo "=== 建 profile ==="
mkdir -p "$DSH_DIR/profiles/web"
cd "$DSH_DIR/profiles/web"
seed_file "$PKG/profile/package.json" package.json
seed_file "$PKG/profile/pnpm-workspace.yaml" pnpm-workspace.yaml
# Existing profiles can carry their own manifest and lock. Seed only a matching pair.
if cmp -s package.json "$PKG/profile/package.json"; then
  seed_file "$PKG/profile/pnpm-lock.yaml" pnpm-lock.yaml
fi
seed_file "$PKG/profile/cordis.patch.yml" cordis.patch.yml
mkdir -p "$DSH_DIR/profiles/headless"
seed_file "$PKG/profile/cordis.patch.headless.yml" "$DSH_DIR/profiles/headless/cordis.patch.yml"

CI=true pnpm install

echo "=== 自定义模块 ==="
mkdir -p "$DSH_DIR/plugins-data/aurabot/modules"
cp -r "$PKG/modules/heybox-share" "$DSH_DIR/plugins-data/aurabot/modules/"
mkdir -p "$DSH_DIR/plugins-data/aurabot/modules/speakup"
cp "$PKG/modules/speakup/index.mjs" "$PKG/modules/speakup/autonomous.mjs" "$DSH_DIR/plugins-data/aurabot/modules/speakup/"
mkdir -p "$DSH_DIR/plugins-data/aurabot/modules/autonomous-experience"
cp "$PKG/autonomous-experience/index.mjs" "$PKG/autonomous-experience/experience.mjs" "$PKG/autonomous-experience/selection.mjs" "$PKG/autonomous-experience/live.mjs" "$DSH_DIR/plugins-data/aurabot/modules/autonomous-experience/"
mkdir -p "$DSH_DIR/plugins-data/aurabot/modules/conversation-followup"
cp "$PKG/conversation-followup/index.mjs" "$PKG/conversation-followup/store.mjs" "$PKG/conversation-followup/policy.mjs" "$PKG/conversation-followup/timeline.mjs" "$PKG/conversation-followup/events.mjs" "$DSH_DIR/plugins-data/aurabot/modules/conversation-followup/"
mkdir -p "$DSH_DIR/plugins-data/aurabot/modules/runtime-quality"
cp "$PKG/runtime-quality/index.mjs" "$DSH_DIR/plugins-data/aurabot/modules/runtime-quality/"

echo "=== 配置 ==="
mkdir -p "$DSH_DIR/plugins-data/aurabot/personas"
seed_file "$PKG/conf/aurabot-config.json" "$DSH_DIR/plugins-data/aurabot/config.json"
seed_file "$PKG/conf/persona-dafeiyu.md" "$DSH_DIR/plugins-data/aurabot/personas/dafeiyu.md"
if [ -f "$PKG/data/aurabot-sessions.json" ]; then
  seed_file "$PKG/data/aurabot-sessions.json" "$DSH_DIR/plugins-data/aurabot/sessions.json"
fi

echo "完成"
