<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AccountAvatar from '@/components/common/AccountAvatar.vue'
import CodeDiffView from '@/components/common/CodeDiffView.vue'
import SystemIcon from '@/components/common/SystemIcon.vue'
import { useNativeDialog } from '@/composables/useNativeDialog'
import { useVaporTransition } from '@/composables/useVaporTransition'
import { i18n } from '@/i18n'
import { misskeyPermissionLabel } from '@/permissions/misskeyPermissionLabel'
import { type ConfirmIcon, useConfirm } from '@/stores/confirm'
import { highlightCode, highlightRevision } from '@/utils/highlight'

const INSTALL_PREVIEW_ICON = {
  plugin: 'ti-puzzle',
  widget: 'ti-layout-grid-add',
  theme: 'ti-palette',
  skill: 'ti-book',
} as const

const { visible: show, options, resolve } = useConfirm()

const iconType = computed<Exclude<ConfirmIcon, 'none'> | null>(() => {
  if (options.value.icon === 'none') return null
  if (options.value.icon) return options.value.icon
  switch (options.value.type) {
    case 'danger':
    case 'warning':
      return 'warn'
    case 'info':
      return 'info'
    case 'success':
      return 'success'
    case 'error':
      return 'error'
    case 'question':
      return 'question'
    case 'waiting':
      return 'waiting'
    default:
      return null
  }
})

// 退場は popup.scss の .leave / .contentLeave (--nd-duration-base = 150ms)
const { visible, entering, leaving } = useVaporTransition(show, {
  enterDuration: 200,
  leaveDuration: 150,
})

const dialogRef = ref<HTMLDialogElement | null>(null)

/** アバター付き選択肢 (アカウント選択 #1018) を含むか */
const hasAvatarActions = computed(() =>
  (options.value?.actions ?? []).some((a) => a.avatar),
)

// `rememberLabel` 付きダイアログのチェックボックス状態。ダイアログを開くたび
// (新しい options がセットされるたび) に false へリセットする。
const remember = ref(false)
watch(show, (v) => {
  if (v) remember.value = false
})

function accept() {
  resolve({ accepted: true, remember: remember.value })
}
function cancel() {
  resolve({ accepted: false, remember: false })
}
function resolveAction(value: string) {
  resolve({ accepted: true, remember: false, action: value })
}

useNativeDialog(dialogRef, visible, {
  // 既定のボタンは OK が先頭、キャンセルが末尾: 危険な操作はキャンセルに、
  // それ以外は OK に当てる。actions を渡す呼び出しの当て先はこれまでどおり
  // (危険な操作は先頭、それ以外は末尾)
  get initialFocus() {
    const danger = options.value.type === 'danger'
    return danger === !!options.value.actions
      ? '._button:first-child'
      : '._button:last-child'
  },
  onCancel: cancel,
  leaveDuration: 150,
})
</script>

<template>
    <dialog
      v-if="visible"
      ref="dialogRef"
      class="_nativeDialog"
      :class="[entering && $style.enter, leaving && $style.leave]"
    >
      <div
        class="_dialog nd-popup-content"
        :class="[entering && $style.contentEnter, leaving && $style.contentLeave]"
      >
        <div :class="$style.header">
          <div v-if="options.trusted" :class="$style.trusted">
            <i class="ti ti-shield-lock" />
            <span>{{ i18n.ts._appConfirm.trustedHeader }}</span>
          </div>
          <div v-if="iconType" :class="$style.icon">
            <SystemIcon :type="iconType" />
          </div>
          <div v-if="options.attribution" :class="$style.attribution">
            {{ options.attribution }}
          </div>
          <div :class="$style.title">{{ options.title }}</div>
        </div>
        <div :class="$style.body">
          <p v-if="options.message" :class="$style.message">{{ options.message }}</p>
          <div v-if="options.reason" :class="$style.reason">
            <i class="ti ti-quote" />
            <span>{{ options.reason }}</span>
          </div>
          <div v-if="options.installPreview" :class="$style.installPreview">
            <div :class="$style.installIcon">
              <i :class="['ti', INSTALL_PREVIEW_ICON[options.installPreview.kind]]" />
            </div>
            <div :class="$style.installBody">
              <div :class="$style.installRow1">
                <span :class="$style.installName">{{ options.installPreview.name }}</span>
                <span v-if="options.installPreview.version" :class="$style.installVersion">v{{ options.installPreview.version }}</span>
              </div>
              <div v-if="options.installPreview.author" :class="$style.installAuthor">
                {{ options.installPreview.author }}
              </div>
              <div v-if="options.installPreview.description" :class="$style.installDesc">
                {{ options.installPreview.description }}
              </div>
              <div v-if="options.installPreview.permissions?.length" :class="$style.installPerms">
                <span
                  v-for="p in options.installPreview.permissions"
                  :key="p"
                  :class="$style.installPermChip"
                  :title="p"
                >{{ misskeyPermissionLabel(p) }}</span>
              </div>
            </div>
          </div>
          <!-- diff 指定時はコードブロックの代わりに全文 diff を描画 (#981)。
               code と併用時は diff 優先 -->
          <div v-if="options.diff" :class="$style.diffBlock">
            <CodeDiffView
              :old-text="options.diff.old"
              :new-text="options.diff.new"
              :language="options.diff.language ?? 'text'"
            />
          </div>
          <div
            v-else-if="options.code"
            :key="`code-${highlightRevision}`"
            :class="[$style.codeBlock, options.codeLanguage === 'plaintext' && $style.quoteBlock]"
            v-html="highlightCode(options.code, options.codeLanguage ?? 'json')"
          />
        </div>
        <label v-if="options.rememberLabel" :class="$style.remember">
          <input v-model="remember" type="checkbox" />
          <span>{{ options.rememberLabel }}</span>
        </label>
        <div :class="[$style.actions, hasAvatarActions && $style.actionsList]">
          <template v-if="options.actions">
            <!-- アバター付き (アカウント選択 #1018): 横並びのボタンだと label が
                 溢れるので、アイコン + 2 行テキストの縦積みリストにする -->
            <template v-if="hasAvatarActions">
              <button
                v-for="action in options.actions"
                :key="action.value"
                class="_button"
                :class="action.cancel ? $style.btnCancel : $style.optionRow"
                @click="action.cancel ? cancel() : resolveAction(action.value)"
              >
                <AccountAvatar
                  v-if="action.avatar"
                  :src="action.avatar.src"
                  :host="action.avatar.host"
                  :size="32"
                  show-server
                  badge-background="var(--nd-panel)"
                />
                <span :class="$style.optionText">
                  <span :class="$style.optionLabel">{{ action.label }}</span>
                  <span v-if="action.description" :class="$style.optionDesc">{{ action.description }}</span>
                </span>
              </button>
            </template>
            <template v-else>
              <button
                v-for="action in options.actions"
                :key="action.value"
                class="_button"
                :class="action.primary ? (options.type === 'danger' ? $style.btnDanger : $style.btnOk) : $style.btnCancel"
                @click="action.cancel ? cancel() : resolveAction(action.value)"
              >
                {{ action.label }}
              </button>
            </template>
          </template>
          <!-- 並びは本家 MkDialog と同じ: OK が先、キャンセルが後 (#1045) -->
          <template v-else>
            <button
              class="_button"
              :class="options.type === 'danger' ? $style.btnDanger : $style.btnOk"
              @click="accept"
            >
              {{ options.okLabel || i18n.ts._common.ok }}
            </button>
            <button v-if="!options.hideCancel" class="_button" :class="$style.btnCancel" @click="cancel">
              {{ options.cancelLabel || i18n.ts._common.cancel }}
            </button>
          </template>
        </div>
      </div>
    </dialog>
</template>

<style lang="scss" module>
@use '@/styles/buttons' as *;
@use '@/styles/popup';

/* 余白と字の大きさは本家 MkDialog (外周 32px / アイコン 45px / 題 1.1em /
   題と本文の間 8px / ボタンの上 16px・間 8px) */
.header {
  padding: 32px 32px 0;
  text-align: center;
}

// 信頼マーカー (#720): NoteDeck 本体の権限確認であることを示す。プラグインの
// Mk:confirm はこのバッジを出せないので、システム確認となりすませない。
.trusted {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 10px;
  padding: 2px 10px;
  border-radius: var(--nd-radius-full);
  font-size: var(--nd-font-2xs);
  font-weight: var(--nd-weight-bold);
  color: var(--nd-accentText);
  background: color-mix(in srgb, var(--nd-accent) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--nd-accent) 35%, transparent);

  i {
    font-size: var(--nd-font-lg);
    line-height: 1;
  }
}

.icon {
  display: flex;
  justify-content: center;
  margin-bottom: 8px;

  svg {
    width: 45px;
    height: 45px;
  }
}

.title {
  font-size: var(--nd-font-lg);
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fg);
}

// 帰属表示 (#712): 誰の操作要求かをタイトルより先に示す
.attribution {
  margin-bottom: 8px;
  font-size: var(--nd-font-sm);
  font-weight: var(--nd-weight-bold);
  color: var(--nd-accentText);
}

.body {
  padding: 8px 32px 0;
  text-align: center;
  // 長文 message (e.g. AI capability の params JSON) で
  // ダイアログが viewport を超えないようスクロール可能にする
  max-height: 60vh;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.message {
  margin: 0;
  color: var(--nd-fg);
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  text-wrap: pretty;
  // 小書きの仮名と長音の前で折り返さない (「キャッシ / ュ」を避ける)
  line-break: strict;
}

// 編集の理由 (#1052): diff が示す「何を」に対する「なぜ」。承認後そのまま
// 編集履歴に残るので、message の補足ではなく独立した引用として見せる
.reason {
  display: flex;
  gap: 6px;
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: var(--nd-radius-sm);
  background: var(--nd-buttonBg);
  color: var(--nd-fg);
  font-size: var(--nd-font-md);
  line-height: 1.5;
  text-align: left;
  white-space: pre-wrap;
  word-break: break-word;

  i {
    flex-shrink: 0;
    opacity: 0.5;
  }
}

// install preview — plugin / widget のインストール確認時に MisStore カード風の
// 構造化レイアウトを表示する。タイトルは中央寄せだが、ここは情報密度のため
// 左寄せでまとめる。
.installPreview {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  margin-top: 8px;
  padding: 12px;
  text-align: left;
  background: color-mix(in srgb, var(--nd-fg) 4%, transparent);
  border: 1px solid color-mix(in srgb, var(--nd-divider) 60%, transparent);
  border-radius: var(--nd-radius-md);
}

.installIcon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  flex-shrink: 0;
  color: var(--nd-accentText);
  font-size: 24px;
}

.installBody {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.installRow1 {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.installName {
  font-size: 13px;
  font-weight: var(--nd-weight-bold);
  color: var(--nd-fgHighlighted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.installVersion {
  font-size: 11px;
  color: var(--nd-fg);
  opacity: 0.5;
  font-variant-numeric: tabular-nums;
}

.installAuthor {
  font-size: 11px;
  color: var(--nd-fg);
  opacity: 0.6;
}

.installDesc {
  font-size: 12px;
  color: var(--nd-fg);
  opacity: 0.8;
  line-height: 1.4;
  margin-top: 2px;
  white-space: pre-wrap;
  word-break: break-word;
}

.installPerms {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 6px;
}

.installPermChip {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: var(--nd-radius-md);
  background: color-mix(in srgb, var(--nd-accent) 14%, transparent);
  color: var(--nd-fg);
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}

// diff block — 適用前の全文 diff (#981)。ダイアログ内は最大高さを制限して
// diff 側に内部スクロールを持たせる。
.diffBlock {
  margin-top: 8px;
  text-align: left;
  font-size: var(--nd-font-md);

  > [data-nd-code-diff] {
    max-height: 40vh;
  }
}

// code block — capability の引数 JSON / コード片用。タイトルは中央寄せだが
// コードは左寄せで読みやすく。
.codeBlock {
  margin-top: 8px;
  text-align: left;
  font-size: var(--nd-font-xs);
  line-height: 1.5;
  border-radius: var(--nd-radius-sm);
  overflow: hidden;

  // 面はハイライトの有無とテーマに関係なく揃える (トークン色がダーク固定)
  :global(pre) {
    margin: 0;
    padding: 10px 12px;
    background: var(--nd-codeEditorBg);
    color: var(--nd-codeEditorFg);
    overflow-x: auto;
  }

  :global(code) {
    font-family: var(--nd-font-mono);
    white-space: pre;
    word-break: normal;
  }
}

/* 文章の引用 (ストアの説明文 / 他人のノートの冒頭)。コードと違って折り返し、
   アプリの文と見分けがつくよう枠で囲む */
.quoteBlock {
  border: 1px solid var(--nd-divider);

  :global(code) {
    font-family: inherit;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
}

// rememberLabel 付きダイアログのチェックボックス行。body と actions の間に
// 置き、ダイアログ本体に合わせて中央揃えにする。
.remember {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 12px 32px 0;
  font-size: var(--nd-font-sm);
  color: var(--nd-fg);
  opacity: 0.85;
  cursor: pointer;

  input {
    flex-shrink: 0;
    cursor: pointer;
  }
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 16px 32px 32px;
  justify-content: center;
}

/* アバター付き選択肢 (アカウント選択 #1018) の縦積みリスト */
.actionsList {
  flex-direction: column;
  align-items: stretch;
  max-height: 50vh;
  overflow-y: auto;
}

.optionRow {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 10px;
  border-radius: var(--nd-radius-md);
  text-align: left;
  color: var(--nd-fg);

  &:hover {
    background: var(--nd-buttonHoverBg);
  }
}

.optionText {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.3;
}

.optionLabel {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.optionDesc {
  font-size: var(--nd-font-sm);
  opacity: 0.7;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.btnCancel { @include btn-secondary; }
.btnOk { @include btn-primary; }
.btnDanger { @include btn-danger; }

.btnCancel,
.btnOk,
.btnDanger {
  @include btn-dialog-shape;
}

</style>
