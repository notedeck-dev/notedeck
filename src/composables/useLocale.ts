/**
 * 表示言語の決定と切り替え (#135)。
 *
 * 起動時に locale.json5 を読んで言語を決め、その 1 言語分の辞書を読む
 * (main.ts の起動待ちに相乗り)。切り替えはその場で辞書を差し替える (辞書は
 * リアクティブなので、辞書を読んだ描画が描き直される)。サブデッキ / PiP も
 * 同じ言語で揃える必要があるので、全ウィンドウに変更を知らせる。
 */

import { computed, readonly, ref } from 'vue'
import { useDeveloperMode } from '@/composables/useDeveloperMode'
import { LANGUAGES, loadLocale } from '@/i18n'
import {
  initialLocaleSetting,
  type LocalePreference,
  type LocaleSetting,
  parseLocaleSetting,
  resolveLanguage,
  serializeLocaleSetting,
} from '@/services/localeSetting'
import {
  isTauri,
  readLocaleSettingFile,
  writeLocaleSettingFile,
} from '@/utils/settingsFs'
import { markStartupDetail } from '@/utils/startupTrace'
import { emitTauri, listenTauri } from '@/utils/tauriEvents'
import { commands, unwrap } from '@/utils/tauriInvoke'
import { isRepresentativeNow } from '@/windows/roles'

const WINDOW_SOURCE_ID = crypto.randomUUID()
const preference = ref<LocalePreference>('auto')

function systemLanguages(): readonly string[] {
  return navigator.languages?.length
    ? navigator.languages
    : [navigator.language]
}

async function readSetting(): Promise<LocaleSetting> {
  const existing = parseLocaleSetting(await readLocaleSettingFile())
  if (existing) return existing

  // locale.json5 が無い = このバージョンを初めて起動した。settings.json5 が
  // あれば i18n 導入前から使っているインストール (開発者モードの初期値判定
  // #1034 はアカウントのロードを待つが、言語は mount 前に要るので使えない)
  const hasSettings = unwrap(await commands.readNotedeckJson()).trim() !== ''
  const initial = initialLocaleSetting(hasSettings)
  // seed を書くのは代表窓だけ (#1131)。他の窓は書かれた後に開く
  if (await isRepresentativeNow())
    await writeLocaleSettingFile(serializeLocaleSetting(initial))
  return initial
}

/** 表示言語を決めて辞書を読む。mount 前に await する */
export async function initLocale(): Promise<void> {
  let setting: LocaleSetting = { locale: 'auto' }
  if (isTauri) {
    try {
      setting = await readSetting()
      markStartupDetail('locale:file-read')
    } catch (e) {
      console.warn('[i18n] locale.json5 unavailable, using auto:', e)
    }
    void listenTauri('nd:locale-changed', ({ sourceId, preference }) => {
      if (sourceId !== WINDOW_SOURCE_ID)
        void applyPreference(preference as LocalePreference)
    })
  }
  await applyPreference(setting.locale)
}

async function applyPreference(value: LocalePreference): Promise<void> {
  preference.value = value
  const lang = resolveLanguage(value, systemLanguages(), LANGUAGES)
  await loadLocale(lang)
  // 端末側 (OS 通知・トレイ・Android の通知チャネル) にも知らせる
  if (isTauri)
    void commands
      .setUiLanguage(lang)
      .catch((e) => console.warn('[i18n] setUiLanguage failed:', e))
}

export function useLocale() {
  const developerMode = useDeveloperMode()

  /** 言語選択に出す言語。未公開の言語は開発者モードでだけ選べる */
  const choices = computed(() =>
    LANGUAGES.filter(
      (l) =>
        l.published ||
        developerMode.enabled.value ||
        l.code === preference.value,
    ),
  )

  async function setPreference(value: LocalePreference): Promise<void> {
    // web ビルドには設定ファイルが無い
    if (!isTauri || value === preference.value) return
    // 自分で選んだので、移行由来の印 (migrated) は外す
    await writeLocaleSettingFile(serializeLocaleSetting({ locale: value }))
    await applyPreference(value)
    await emitTauri('nd:locale-changed', {
      sourceId: WINDOW_SOURCE_ID,
      preference: value,
    })
  }

  return { preference: readonly(preference), choices, setPreference }
}
