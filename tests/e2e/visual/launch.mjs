/**
 * 撮影用の常駐起動 — 隔離プロファイル + 中身のある mock Misskey 2 台 + seed アカウント
 * 2 つで実アプリを起動し、`[visual] READY` を出して SIGTERM まで待つ。
 *
 *   node tests/e2e/visual/launch.mjs &     # 起動 (Node の型除去で harness.ts を直接読む)
 *   tests/e2e/visual/nd.sh shot deck       # 操作と撮影は nd.sh
 *
 * 接続先 (API の base / トークン / mock の host) は state ファイル
 * (`ND_STATE`、既定は一時ディレクトリの notedeck-visual.env) に書く。
 */
import { rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { launchApp } from '../harness.ts'
import { startVisualMock } from './mock.mjs'

const statePath =
  process.env.ND_STATE ?? path.join(tmpdir(), 'notedeck-visual.env')

const mocks = [
  await startVisualMock({
    name: 'Visual Mock One',
    shortName: 'one',
    themeColor: '#86b300',
    username: 'taro',
    displayName: 'たろう',
  }),
  await startVisualMock({
    name: 'Visual Mock Two — a rather long server name',
    shortName: 'two',
    themeColor: '#3f7fd9',
    username: 'hanako',
    displayName: 'はなこ',
  }),
]
const hosts = mocks.map((m) => m.host).join(',')
const accounts = mocks.map((m, i) => ({
  id: `e2e-visual-00000000-0000-0000-0000-00000000000${i + 1}`,
  host: m.host,
  token: m.account.token,
  userId: m.account.id,
  username: m.account.username,
}))

const app = await launchApp({
  seedAccounts: accounts,
  // 撮影では確認ダイアログや設定変更も外部 API から起こす
  externalPermissions: { preset: 'full' },
  env: {
    NOTECLI_INSECURE_HOSTS: hosts,
    NOTEDECK_E2E_ALLOW_HOSTS: hosts,
    // WSLg などで Wayland 側に描くと X の窓として撮れない。合成を切るのは
    // GPU なしの環境でも同じ絵にするため (backdrop-filter のぼかしは描かれない)
    GDK_BACKEND: 'x11',
    WEBKIT_DISABLE_COMPOSITING_MODE: '1',
  },
})

await writeFile(
  statePath,
  [
    `ND_PID=${process.pid}`,
    `ND_BASE=${app.base}`,
    `ND_TOKEN=${app.token}`,
    `ND_PROFILE=${app.profileDir}`,
    ...mocks.map((m, i) => `ND_MOCK${i + 1}=${m.host}`),
    ...accounts.map((a, i) => `ND_ACCOUNT${i + 1}=${a.id}`),
    '',
  ].join('\n'),
)
console.log(`[visual] READY state=${statePath}`)

let stopping = false
const stop = async () => {
  if (stopping) return
  stopping = true
  await app.stop()
  await Promise.all(mocks.map((m) => m.close()))
  await rm(statePath, { force: true })
  process.exit(0)
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
// イベントループを生かしておく
setInterval(() => {}, 60_000)
