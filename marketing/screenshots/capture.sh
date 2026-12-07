#!/usr/bin/env bash
# 撮影の入口 (Linux)。画面に 127.0.0.1:<port> を出さないために、ユーザー名前空間の中で
# 架空のホスト名を loopback に向け、専用の X サーバーに 2 倍で描いて撮る。
#
#   marketing/screenshots/capture.sh     → marketing/screenshots/raw/*.png
#
# 要るもの: デバッグビルド (cargo build -p notedeck) / Xvfb / xdotool / ImageMagick (import) /
# unshare (util-linux)。Xvfb と xdotool は `nix shell nixpkgs#xorg.xorgserver nixpkgs#xdotool` で揃う。
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
if [[ "${1:-}" != "--inside" ]]; then
  exec unshare --map-root-user --net --mount "$0" --inside
fi

ip link set lo up
# 既定経路が無いとアプリが「オフライン (回線なし)」と判定する。どこにも繋がらない回線を 1 本置く
ip link add dummy0 type dummy
ip addr add 10.99.0.1/24 dev dummy0
ip link set dummy0 up
ip route add default via 10.99.0.2 dev dummy0
hosts="$(mktemp)"
{
  cat /etc/hosts
  echo "127.0.0.11 kumo.example"
  echo "127.0.0.12 hoshi.example"
} >"$hosts"
mount --bind "$hosts" /etc/hosts

display=":${ND_SHOWCASE_DISPLAY:-78}"
Xvfb "$display" -screen 0 3200x2000x24 -dpi 96 >/dev/null 2>&1 &
xvfb=$!
trap 'kill "$xvfb" 2>/dev/null; rm -f "$hosts"' EXIT
sleep 1

cd "$here/../.."
DISPLAY="$display" WAYLAND_DISPLAY="" GDK_SCALE=2 node "$here/capture.mjs"
