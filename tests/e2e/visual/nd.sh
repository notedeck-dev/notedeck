#!/usr/bin/env bash
# 撮影用の操作口 — launch.mjs が起動したアプリを HTTP API と xdotool で動かして撮る。
#
#   nd.sh cap <capability> '<json>'   capability を実行 (例: cap column.add '{"type":"notifications","accountId":"…"}')
#   nd.sh cmd <コマンド id>            コマンドパレットのコマンドを実行
#   nd.sh get <パス>                   GET (例: get /api/deck/columns)
#   nd.sh shot <名前>                  窓を撮って $ND_SHOTS/<名前>.png に保存
#   nd.sh size <W> <H>                 窓の大きさ
#   nd.sh click <X> <Y> [ボタン]       窓の左上からの座標でクリック
#   nd.sh move <X> <Y>                 ポインタを動かす (ホバー)
#   nd.sh wheel <X> <Y> <回数>         下へスクロール (負の数で上へ)
#   nd.sh key <キー>                   キー入力 (xdotool の名前: Tab, Escape, ctrl+k …)
#   nd.sh type <文字列>                文字入力
#   nd.sh mock <n> 'fail=1'            n 台目の mock を失敗させる (fail=0 で戻す。chat=1 で会話に新着。引数なしで要求履歴)
#   nd.sh stop                         アプリ・vite・mock を止める
#
# 要るもの: curl / xdotool / ImageMagick (import)。
set -euo pipefail

state="${ND_STATE:-${TMPDIR:-/tmp}/notedeck-visual.env}"
if [[ ! -f "$state" ]]; then
  echo "state file not found: $state (launch.mjs は起動していますか)" >&2
  exit 1
fi
# shellcheck disable=SC1090
source "$state"
shots="${ND_SHOTS:-e2e-artifacts/visual}"
xdo="${XDOTOOL:-xdotool}"

api() {
  curl -sS -H "Authorization: Bearer $ND_TOKEN" "$@"
}

# 窓は 1 枚目 (メイン) を使う。モニタの外にあるとクリックが届かないので、
# ND_WINDOW_POS (例: "0 540") があればそこへ寄せる
win() {
  local id
  id="$("$xdo" search --onlyvisible --class notedeck | head -1)"
  if [[ -z "$id" ]]; then
    echo "window not found" >&2
    exit 1
  fi
  echo "$id"
}

sub="${1:-}"
shift || true
case "$sub" in
  cap)
    api -X POST -H 'Content-Type: application/json' \
      -d "${2:-{\}}" "$ND_BASE/api/capabilities/$1/execute"
    echo
    ;;
  cmd)
    api -X POST "$ND_BASE/api/e2e/commands/$1"
    echo
    ;;
  get)
    api "$ND_BASE$1"
    echo
    ;;
  shot)
    mkdir -p "$shots"
    import -window "$(win)" "$shots/$1.png"
    echo "$shots/$1.png"
    ;;
  size)
    id="$(win)"
    if [[ -n "${ND_WINDOW_POS:-}" ]]; then
      # shellcheck disable=SC2086
      "$xdo" windowmove "$id" $ND_WINDOW_POS
    fi
    "$xdo" windowsize "$id" "$1" "$2"
    ;;
  click)
    "$xdo" mousemove --window "$(win)" "$1" "$2" click "${3:-1}"
    ;;
  move)
    "$xdo" mousemove --window "$(win)" "$1" "$2"
    ;;
  wheel)
    "$xdo" mousemove --window "$(win)" "$1" "$2"
    if (($3 < 0)); then
      "$xdo" click --repeat "$((-$3))" --delay 40 4
    else
      "$xdo" click --repeat "$3" --delay 40 5
    fi
    ;;
  key)
    # --window 指定 (XSendEvent) は GTK が捨てる。フォーカスを当てて実キーで送る
    "$xdo" windowfocus --sync "$(win)"
    "$xdo" key "$1"
    ;;
  type)
    "$xdo" windowfocus --sync "$(win)"
    "$xdo" type "$1"
    ;;
  mock)
    host_var="ND_MOCK$1"
    curl -sS -X POST "http://${!host_var}/__mock${2:+?$2}"
    echo
    ;;
  stop)
    kill -TERM "$ND_PID"
    ;;
  *)
    sed -n '2,17p' "$0" >&2
    exit 1
    ;;
esac
