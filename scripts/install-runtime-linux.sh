# Receives an archive on stdin from 01-runtime.sh.
set -euo pipefail
test "$(uname -s)/$(uname -m)" = Linux/x86_64
export PATH=/usr/local/node22bin:/usr/local/bin:$PATH
runtime=/opt/dsh-runtime
stage=$(mktemp -d /opt/.dsh-runtime.XXXXXX)
trap 'rm -rf -- "$stage"' EXIT
exec 9>/run/lock/dsh-runtime-install.lock
flock -n 9
packs=('@img/sharp-linux-x64@0.35.5' '@img/sharp-libvips-linux-x64@1.3.4' '@koromix/koffi-linux-x64@3.3.4' '@deepseek-ai/node-addon-system-linux-x64@0.1.2' 'node-addon-require-builtin-linux-x64-gnu@0.1.9')
check_package() {
  node -e 'const m=require(process.argv[1]);if(m.name!==process.argv[2]||m.version!==process.argv[3])process.exit(1)' "$1/package.json" "$2" "$3"
}
if [[ -e "$runtime" || -L "$runtime" ]]; then
  check_package "$runtime/node_modules/@deepseek-ai/dsh" '@deepseek-ai/dsh' '0.2.1-rc.3'
  for spec in "${packs[@]}"; do check_package "$runtime/node_modules/${spec%@*}" "${spec%@*}" "${spec##*@}"; done
else
  mkdir "$stage/runtime" "$stage/packs"
  tar -xzf - -C "$stage/runtime"
  check_package "$stage/runtime/node_modules/@deepseek-ai/dsh" '@deepseek-ai/dsh' '0.2.1-rc.3'
  for spec in "${packs[@]}"; do
    archive=$(cd "$stage/packs" && npm pack --silent --ignore-scripts "$spec")
    dest="$stage/runtime/node_modules/${spec%@*}"
    rm -rf -- "$dest"
    mkdir -p "$dest"
    tar -xzf "$stage/packs/$archive" --strip-components=1 -C "$dest"
    check_package "$dest" "${spec%@*}" "${spec##*@}"
  done
  node "$stage/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js" --version
fi
cat > "$stage/dsh" <<'EOF'
#!/bin/sh
export PATH=/usr/local/node22bin:$PATH
exec /usr/local/nodejs22/bin/node /opt/dsh-runtime/node_modules/@deepseek-ai/dsh/lib/bin.js "$@"
EOF
if [[ -e /usr/local/bin/dsh || -L /usr/local/bin/dsh ]]; then
  cmp -s "$stage/dsh" /usr/local/bin/dsh || { echo 'Existing launcher differs; review it first' >&2; exit 1; }
fi
if [[ -d "$stage/runtime" ]]; then mv -T "$stage/runtime" "$runtime"; fi
if [[ ! -e /usr/local/bin/dsh ]]; then install -m 755 "$stage/dsh" /usr/local/bin/dsh; fi
/usr/local/bin/dsh --version
