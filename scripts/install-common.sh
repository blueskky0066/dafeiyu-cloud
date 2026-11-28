#!/bin/bash
# Shared by the installers. DAFEIYU_ROOT permits an isolated filesystem fixture.
seed_file() {
  local source="$1" target="$2"
  if [ -e "$target" ] || [ -L "$target" ]; then
    echo "Preserving existing configuration: $target"
  else
    cp -- "$source" "$target"
  fi
}

install_node_runtime() {
  local root="$1" prefix="$1/usr/local" version=22.20.0 stage previous
  mkdir -p "$prefix" "$root/tmp" "$root/etc/profile.d"
  # A system Node on PATH says nothing about the fixed paths used by systemd.
  if ! "$prefix/nodejs22/bin/node" -e 'const [major,minor]=process.versions.node.split(".").map(Number);process.exit(major===22&&minor>=20?0:1)' 2>/dev/null || [ ! -x "$prefix/nodejs22/bin/npm" ] || [ ! -x "$prefix/nodejs22/bin/npx" ]; then
    stage=$(mktemp -d "$root/tmp/dafeiyu-node.XXXXXX")
    if ! curl -fsSL --retry 3 -o "$stage/node.tar.xz" "https://nodejs.org/dist/v$version/node-v$version-linux-x64.tar.xz"; then
      rm -rf "$stage"; return 1
    fi
    if ! tar -xJf "$stage/node.tar.xz" -C "$stage"; then rm -rf "$stage"; return 1; fi
    if ! "$stage/node-v$version-linux-x64/bin/node" -e 'const [major,minor]=process.versions.node.split(".").map(Number);process.exit(major===22&&minor>=20?0:1)'; then
      rm -rf "$stage"; return 1
    fi
    if [ -e "$prefix/nodejs22" ] || [ -L "$prefix/nodejs22" ]; then
      previous=$(mktemp -d "$prefix/nodejs22.previous.XXXXXX")
      mv "$prefix/nodejs22" "$previous/runtime"
    fi
    mv "$stage/node-v$version-linux-x64" "$prefix/nodejs22"
    rm -rf "$stage"
  fi
  mkdir -p "$prefix/node22bin" "$prefix/bin"
  local binary
  for binary in node npm npx; do
    test -x "$prefix/nodejs22/bin/$binary"
    ln -sfn "$prefix/nodejs22/bin/$binary" "$prefix/node22bin/$binary"
  done
  printf 'export PATH=%q:$PATH\n' "$prefix/node22bin" > "$root/etc/profile.d/node22.sh"
  export PATH="$prefix/node22bin:$PATH"
  if [ ! -x "$prefix/nodejs22/lib/node_modules/pnpm/bin/pnpm.mjs" ] || [ ! -x "$prefix/nodejs22/bin/pnpm" ]; then
    npm install --global --prefix "$prefix/nodejs22" pnpm@11.28.8
  fi
  # npm installs a pnpm executable in this fixed prefix; no guessed global path.
  test -x "$prefix/nodejs22/bin/pnpm"
  ln -sfn "$prefix/nodejs22/bin/pnpm" "$prefix/bin/pnpm"
  node -v
  "$prefix/bin/pnpm" -v
}
