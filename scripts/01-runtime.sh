#!/bin/bash
# Run on the Mac that owns the matching DSH runtime.
set -euo pipefail
server=${1:?Usage: 01-runtime.sh user@server}
[[ "$server" != -* ]] || exit 2
source_dir=${DSH_RUNTIME_SOURCE:-/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh}
package="$source_dir/node_modules/@deepseek-ai/dsh/package.json"
test -r "$package" || { echo "Set DSH_RUNTIME_SOURCE to the directory containing the DSH node_modules tree" >&2; exit 1; }
node -e 'if(require(process.argv[1]).version!=="0.2.1-rc.3")process.exit(1)' "$package"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
COPYFILE_DISABLE=1 tar -C "$source_dir" --exclude='*darwin*' --exclude='*.node' -czf "$work/runtime.tgz" node_modules
ssh "$server" "bash -c $(python3 -c 'import shlex,sys; print(shlex.quote(open(sys.argv[1]).read()))' "$(dirname "$0")/install-runtime-linux.sh")" < "$work/runtime.tgz"
