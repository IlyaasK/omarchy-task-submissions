#!/bin/bash
set -eu
here=$(cd -- "$(dirname -- "$0")" && pwd)
install -m 0644 "$here/files/Osd.qml" /app/shell/plugins/osd/Osd.qml
