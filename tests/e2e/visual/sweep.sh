#!/usr/bin/env bash
# 一巡撮影 — launch.mjs が起動したアプリの面を順に開いて撮る (崩れは撮った PNG を人が見て探す)。
#
#   sweep.sh [接頭辞]          例: sweep.sh light → $ND_SHOTS/light-10-deck-1.png …
#   ND_SWEEP_DARK=1 sweep.sh dark    ダークに切り替えて撮り、終わったら戻す
#   ND_SWEEP_SIZE="400 800" sweep.sh phone   窓の大きさ (既定 1440 860)
#
# 前提と壊れやすい所:
# - キー入力 (Escape / Tab) は窓に X のフォーカスが要る。WSLg では他の窓を触っていると
#   届かないので、専用の X サーバーで起動すると確実:
#     Xvfb :77 -screen 0 1600x1000x24 &   DISPLAY=:77 node tests/e2e/visual/launch.mjs &
#     DISPLAY=:77 ND_WINDOW_POS="0 0" tests/e2e/visual/sweep.sh light
# - 「座標」と書いた所は 1440x860・96dpi (Xvfb の既定)・サイドバー開・カラム幅既定での
#   位置。外れたら何も開かない絵が撮れるだけで、後続は止まらない
# - 外へ画像を取りに行く aboutMisskey カラムは撮らない
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
nd="$here/nd.sh"
state="${ND_STATE:-${TMPDIR:-/tmp}/notedeck-visual.env}"
# shellcheck disable=SC1090
source "$state"
prefix="${1:-sweep}"
read -r width height <<<"${ND_SWEEP_SIZE:-1440 860}"
wide=$((width >= 1000))

shot() {
  "$nd" shot "$prefix-$1" >/dev/null
}
ids() {
  grep -o "\"id\":\"$1-[^\"]*\"" | cut -d'"' -f4
}
# cols <type[:1|2]>… — いまのカラムを全部外して並べ直す (:1 / :2 は seed アカウント)
cols() {
  local id spec type account
  for id in $("$nd" cap column.list '{}' | ids col); do
    "$nd" cap column.remove "{\"id\":\"$id\"}" >/dev/null
  done
  for spec in "$@"; do
    type="${spec%%:*}"
    account=""
    if [[ "$spec" == *:1 ]]; then account=",\"accountId\":\"$ND_ACCOUNT1\""; fi
    if [[ "$spec" == *:2 ]]; then account=",\"accountId\":\"$ND_ACCOUNT2\""; fi
    "$nd" cap column.add "{\"type\":\"$type\"$account}" >/dev/null
  done
  sleep 4
}
# windows.closeAll は確認待ちで止まるので 1 枚ずつ閉じる
close_windows() {
  local id
  for id in $("$nd" cap windows.list '{}' | ids win); do
    "$nd" cap windows.close "{\"id\":\"$id\"}" >/dev/null
  done
}
window() {
  "$nd" cap windows.open "{\"type\":\"$1\"${2:+,\"props\":$2}}" >/dev/null
  sleep 2.5
}
escape() {
  "$nd" key Escape
  sleep 0.6
}

"$nd" size "$width" "$height"
if [[ -n "${ND_SWEEP_DARK:-}" ]]; then "$nd" cmd toggle-dark-mode >/dev/null; fi
close_windows

# --- デッキ: カラムを 3 本ずつ (狭い窓では 1 本目だけが写る) ---
n=0
for set in \
  "timeline:1 notifications:1 mentions:1" \
  "drive:1 ai streamInspector" \
  "pluginManager themeManager taskRunner" \
  "memos skill queryManager" \
  "apiConsole:1 apiDocs:1 serverInfo:1" \
  "emoji:1 explore:1 followRequests:1" \
  "favorites:1 search:1 chat:1" \
  "announcements:1 gallery:1 achievements:1" \
  "widget lookup charts:1" \
  "federation:1 mfmEditor specified:1" \
  "ads:1 clientSearch"; do
  n=$((n + 1))
  # shellcheck disable=SC2086
  cols $set
  "$nd" move $((width / 2)) 5
  shot "10-deck-$n"
done

# --- 取得失敗 (1 台目の mock を 500 にする) ---
"$nd" mock 1 'fail=1' >/dev/null
n=0
for set in \
  "timeline:1 notifications:1 drive:1" \
  "gallery:1 achievements:1 favorites:1" \
  "explore:1 followRequests:1 announcements:1" \
  "serverInfo:1 chat:1 federation:1"; do
  n=$((n + 1))
  # shellcheck disable=SC2086
  cols $set
  shot "20-fail-$n"
done
"$nd" mock 1 'fail=0' >/dev/null

# --- ウィンドウ ---
cols timeline:1 notifications:1
for type in appearanceEditor aiSettings permissions keybinds connections plugins about \
  navEditor performanceEditor backup cacheEditor; do
  window "$type"
  shot "30-window-$type"
  close_windows
done
note_id="$(curl -sS -X POST -H 'Content-Type: application/json' -d '{}' \
  "http://$ND_MOCK1/api/notes/timeline" | ids vnote | head -1 || true)"
window note-detail "{\"noteId\":\"$note_id\",\"accountId\":\"$ND_ACCOUNT1\"}"
shot 31-window-note-detail
close_windows
window user-profile "{\"userId\":\"user0003\",\"accountId\":\"$ND_ACCOUNT1\"}"
shot 31-window-user-profile
close_windows

if ((wide)); then
  # AI 設定の各節。座標: ウィンドウは既定の位置、節の見出しは上から 42px おき。
  # 開いた節は同じ見出しをもう一度押して畳んでから次へ進む
  window aiSettings
  y=162
  for section in connection acp persona memory datasource heartbeat generation; do
    "$nd" click 700 "$y"
    sleep 1.2
    shot "32-ai-$section"
    "$nd" click 700 "$y"
    sleep 0.6
    y=$((y + 42))
  done
  close_windows
fi

# --- メニュー (閉じるのは Escape) ---
if ((wide)); then
  # 座標: 1 本目のカラムの先頭ノート (リアクションつきの短いノート) の操作列と、カラムのヘッダー
  "$nd" click 577 250
  sleep 1.2
  shot 40-menu-note
  escape
  "$nd" click 448 250
  sleep 1.2
  shot 40-menu-renote
  escape
  "$nd" click 646 59
  sleep 1.2
  shot 40-menu-column
  escape
  # 座標: サイドバーの「もっと」
  "$nd" click 90 506
  sleep 1.2
  shot 40-menu-more
  escape
fi
for command in settings-menu profile-menu account-menu add-column; do
  "$nd" cmd "$command" >/dev/null
  sleep 1.2
  shot "41-palette-$command"
  escape
done

# --- 投稿フォームとダイアログ ---
"$nd" cmd compose >/dev/null
sleep 2.5
shot 42-postform
"$nd" key Tab
shot 42-postform-focus
escape

# 確認ダイアログ。押すまで応答が返らないので裏で投げ、撮ってから Escape で取り消す
(timeout 20 "$nd" cmd clear-all-cache >/dev/null 2>&1 &)
sleep 2
shot 43-dialog-confirm
escape
(timeout 20 "$nd" cap notes.create \
  "{\"accountId\":\"$ND_ACCOUNT1\",\"text\":\"外部アプリからの投稿 (撮影用。実行しない)\"}" >/dev/null 2>&1 &)
sleep 2.5
shot 43-dialog-permission
escape

# --- Tab の一巡 (フォーカスリングの見え方) ---
"$nd" key ctrl+k
escape
for i in $(seq 1 30); do
  "$nd" key Tab
  sleep 0.3
  shot "50-tab-$(printf '%02d' "$i")"
done

if [[ -n "${ND_SWEEP_DARK:-}" ]]; then "$nd" cmd toggle-dark-mode >/dev/null; fi
echo "done: ${ND_SHOTS:-e2e-artifacts/visual}/$prefix-*.png"
