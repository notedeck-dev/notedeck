/**
 * 合成 — raw/ の画面に文言と枠を載せ、ストアの要求サイズで out/<言語>/ に書き出す。
 * ランディングと README が使う素の画面は site/public/img/screenshots/ に縮めて置く。
 *
 *   node marketing/screenshots/render.mjs
 *
 * 描画はヘッドレスの Chromium を直接呼ぶ (依存は足さない)。CHROME_BIN か PATH の
 * chromium / google-chrome、無ければ Playwright のキャッシュにあるものを使う。
 */
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const here = import.meta.dirname
const root = path.join(here, '../..')
const raw = (name) => path.join(here, 'raw', `${name}.png`)

/** 出力の大きさ。phone は Google Play のスマホ、wide は Play のタブレットと Microsoft Store */
const TARGETS = { phone: [1080, 1920], wide: [1920, 1080] }
const FEATURE = [1024, 500]

function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN
  for (const name of ['chromium', 'chromium-browser', 'google-chrome']) {
    try {
      return execFileSync('which', [name], { encoding: 'utf8' }).trim()
    } catch {
      // 次の候補へ
    }
  }
  const cached = globSync(
    path.join(homedir(), '.cache/ms-playwright/chromium-*/chrome-linux*/chrome'),
  ).sort()
  if (cached.length) return cached[cached.length - 1]
  throw new Error('Chromium が見つかりません (CHROME_BIN で指定してください)')
}
const chrome = findChrome()

async function render(page, params, [width, height], out) {
  const url = new URL(pathToFileURL(path.join(here, page)))
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  await mkdir(path.dirname(out), { recursive: true })
  await run(chrome, [
    '--headless=new',
    '--no-sandbox',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--allow-file-access-from-files',
    `--window-size=${width},${height}`,
    '--virtual-time-budget=5000',
    `--screenshot=${out}`,
    url.href,
  ])
  console.log(`[render] ${path.relative(root, out)}`)
}

const captions = JSON.parse(readFileSync(path.join(here, 'captions.json'), 'utf8'))
const fileUrl = (file) => pathToFileURL(file).href

for (const lang of ['ja', 'en']) {
  const outDir = path.join(here, 'out', lang)
  for (const [i, scene] of captions.scenes.entries()) {
    for (const [target, shot] of Object.entries(scene.shots)) {
      if (!existsSync(raw(shot))) throw new Error(`raw/${shot}.png がありません (先に capture.sh)`)
      await render(
        'template.html',
        { target, lang, shot: fileUrl(raw(shot)), ...scene[lang] },
        TARGETS[target],
        path.join(outDir, `${target}-${i + 1}-${scene.id}.png`),
      )
    }
  }
  await render(
    'feature-graphic.html',
    {
      lang,
      shot: fileUrl(raw('desktop-light')),
      icon: fileUrl(path.join(root, 'site/public/icon-512.png')),
      ...captions.feature[lang],
    },
    FEATURE,
    path.join(outDir, 'feature-graphic.png'),
  )
}

// ランディングと README 用: 素の画面を配信向けの幅に縮める
const SITE = { 'desktop-light': 1920, 'desktop-dark': 1920, 'phone-light': 800, 'phone-dark': 800 }
const siteDir = path.join(root, 'site/public/img/screenshots')
await mkdir(siteDir, { recursive: true })
for (const [name, width] of Object.entries(SITE)) {
  const out = path.join(siteDir, `${name}.png`)
  await run('convert', [raw(name), '-resize', `${width}x`, '-strip', '-define', 'png:compression-level=9', out])
  console.log(`[render] ${path.relative(root, out)}`)
}
