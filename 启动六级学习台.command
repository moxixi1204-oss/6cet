#!/bin/zsh
set -eu
cd -- "${0:A:h}"
exec python3 cet6_server.py --open-browser
