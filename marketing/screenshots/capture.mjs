/**
 * 撮影 — 架空のサーバー 2 つ (showcase.mjs) を相手に実アプリを起動し、決まった画面を
 * raw/<名前>.png に撮る。capture.sh から呼ぶ (名前空間・X サーバー・倍率はそちらが用意する)。
 */
import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { launchApp } from '../../tests/e2e/harness.ts'
import { startVisualMock } from '../../tests/e2e/visual/mock.mjs'
import { hoshi, images, kumo } from './showcase.mjs'

const run = promisify(execFile)
const scale = Number(process.env.GDK_SCALE ?? 1)
const outDir = path.join(import.meta.dirname, 'raw')

/** 画面に出る名前。capture.sh が同じ名前を loopback に向ける */
const servers = [
  { host: 'kumo.example', ip: '127.0.0.11', name: 'くもノート', shortName: 'くも', themeColor: '#86b300', username: 'mio', displayName: 'みお', avatar: 'cat_face', content: kumo },
  { host: 'hoshi.example', ip: '127.0.0.12', name: 'ほしぞら', shortName: 'ほし', themeColor: '#3f7fd9', username: 'mio', displayName: 'みお', avatar: 'frog', content: hoshi },
]

const mocks = []
for (const s of servers) {
  mocks.push(
    await startVisualMock({
      ...s,
      images,
      iconUrl: `http://${s.host}/files/icon-${s.host.split('.')[0]}.png`,
      listen: { host: s.ip, port: 80 },
      publicHost: s.host,
    }),
  )
}
const hosts = servers.map((s) => s.host).join(',')
const accounts = mocks.map((m, i) => ({
  id: `e2e-showcase-00000000-0000-0000-0000-00000000000${i + 1}`,
  host: m.host,
  token: m.account.token,
  userId: m.account.id,
  username: m.account.username,
  displayName: servers[i].displayName,
  avatarUrl: `http://${m.host}/files/avatar-${servers[i].avatar}.png`,
}))
const [one, two] = accounts.map((a) => a.id)

const app = await launchApp({
  seedAccounts: accounts,
  externalPermissions: { preset: 'full' },
  env: {
    NOTECLI_INSECURE_HOSTS: hosts,
    NOTEDECK_E2E_ALLOW_HOSTS: hosts,
    GDK_BACKEND: 'x11',
    WEBKIT_DISABLE_COMPOSITING_MODE: '1',
  },
})

const cap = async (id, args = {}) => {
  const res = await app.post(`/api/capabilities/${id}/execute`, args)
  const body = await res.json()
  if (!body.ok) throw new Error(`${id}: ${JSON.stringify(body)}`)
  return body.result
}
const windowId = async () =>
  (await run('xdotool', ['search', '--onlyvisible', '--class', 'notedeck'])).stdout.split('\n')[0]

/** カラムを全部外して並べ直す */
async function columns(list) {
  for (const col of await cap('column.list')) await cap('column.remove', { id: col.id })
  for (const col of list) await cap('column.add', col)
}

/** 論理ピクセルで窓の大きさを決めて撮る。chopTop は上から落とす高さ (デスクトップ用のタイトルバー) */
async function shot(name, [width, height], chopTop = 0) {
  const id = await windowId()
  await run('xdotool', ['windowmove', id, '0', '0'])
  await run('xdotool', ['windowsize', id, String(width * scale), String(height * scale)])
  // ポインタが窓の上にあるとツールチップが写る
  await run('xdotool', ['mousemove', '3199', '1999'])
  // 画像の読み込みとレイアウトの落ち着きを待つ
  await sleep(6000)
  const file = path.join(outDir, `${name}.png`)
  await run('import', ['-window', id, file])
  if (chopTop) await run('mogrify', ['-chop', `0x${chopTop * scale}`, file])
  console.log(`[capture] ${file}`)
}

// 横に長すぎない絵にする。これより狭いとアプリがナビバーを自動で畳む
const DESKTOP = [1280, 900]
// スマホの絵にはタイトルバーを写さない (その高さだけ窓を高くして、撮ってから落とす)
const TITLEBAR = 32
const PHONE = [400, 800 + TITLEBAR]
// 開いたナビバーの横に 3 本が収まる太さ
const width = 320
const deck = [
  { type: 'timeline', tl: 'home', accountId: one, width },
  { type: 'notifications', accountId: one, width },
  { type: 'timeline', tl: 'local', accountId: two, width },
]

try {
  await mkdir(outDir, { recursive: true })
  await columns(deck)
  // 起動直後のトースト (X サーバーに無い OS ホットキーの登録失敗) が消えるのを待つ
  await sleep(12_000)
  await shot('desktop-light', DESKTOP)
  await app.runCommand('toggle-dark-mode')
  await shot('desktop-dark', DESKTOP)
  await columns([deck[0]])
  await shot('phone-dark', PHONE, TITLEBAR)
  await app.runCommand('toggle-dark-mode')
  await shot('phone-light', PHONE, TITLEBAR)
  await columns([deck[1]])
  await shot('phone-notifications', PHONE, TITLEBAR)
} finally {
  await app.stop()
  await Promise.all(mocks.map((m) => m.close()))
}
process.exit(0)
