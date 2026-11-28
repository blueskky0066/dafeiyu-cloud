#!/bin/bash
# Install a new host, or upgrade a reviewed set of installed files.
set -euo pipefail
exec python3 "$(dirname "$0")/service-release.py" "$@"
