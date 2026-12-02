<script setup lang="ts">
import DOMPurify from 'dompurify'
import { computed, onMounted, ref, useTemplateRef } from 'vue'
import ColumnEmptyState from '@/components/common/ColumnEmptyState.vue'
import EditorTabs from '@/components/common/EditorTabs.vue'
import I18n from '@/components/common/I18n.vue'
import LoadingSpinner from '@/components/common/LoadingSpinner.vue'
import RawJsonView from '@/components/common/RawJsonView.vue'
import { useColumnPullScroller } from '@/composables/useColumnPullScroller'
import { useColumnSetup } from '@/composables/useColumnSetup'
import { useTabSlide } from '@/composables/useTabSlide'
import { i18n } from '@/i18n'
import { isExposed } from '@/settings/exposure'
import type { DeckColumn as DeckColumnType } from '@/stores/deck'
import { proxyThumbUrl, proxyUrl } from '@/utils/mediaProxy'
import DeckColumn from './DeckColumn.vue'

interface ServerMeta {
  uri: string
  name: string | null
  description: string | null
  version: string
  maintainerName: string | null
  maintainerEmail: string | null
  inquiryUrl: string | null
  iconUrl: string | null
  bannerUrl: string | null
  tosUrl: string | null
  repositoryUrl: string | null
  impressumUrl: string | null
  privacyPolicyUrl: string | null
  feedbackUrl: string | null
  langs: string[]
  serverRules: string[]
}

interface ServerStats {
  notesCount: number
  originalNotesCount: number
  usersCount: number
  originalUsersCount: number
  instances: number
  reactionsCount?: number
}

const props = defineProps<{
  column: DeckColumnType
}>()

const {
  account,
  columnThemeVars,
  serverIconUrl,
  serverInfoImageUrl,
  serverErrorImageUrl,
  error,
  isLoading,
  withLoading,
  scroller,
  scrollToTop,
  initAdapter,
} = useColumnSetup(() => props.column)
useColumnPullScroller(scroller)

const meta = ref<ServerMeta | null>(null)
const stats = ref<ServerStats | null>(null)
const rulesOpen = ref(false)

type ServerTab = 'info' | 'meta' | 'stats'
// meta / stats は API の生レスポンスを見る面 (#1034)
const TAB_DEFS = computed<{ value: ServerTab; icon: string; label: string }[]>(
  () => [
    {
      value: 'info',
      icon: 'info-circle',
      label: i18n.ts._deckServerInfoColumn.info,
    },
    ...(isExposed('developer')
      ? [
          { value: 'meta' as const, icon: 'code', label: 'meta' },
          { value: 'stats' as const, icon: 'chart-bar', label: 'stats' },
        ]
      : []),
  ],
)
const tab = ref<ServerTab>('info')
const tabContentRef = useTemplateRef<HTMLElement>('tabContent')
useTabSlide(
  computed(() => TAB_DEFS.value.findIndex((t) => t.value === tab.value)),
  tabContentRef,
)

const metaJson = computed(() =>
  meta.value ? JSON.stringify(meta.value, null, 2) : '',
)
const statsJson = computed(() =>
  stats.value ? JSON.stringify(stats.value, null, 2) : '',
)
const currentRawJson = computed(() =>
  tab.value === 'meta' ? metaJson.value : statsJson.value,
)

function formatNumber(n: number | undefined): string {
  if (n == null) return '-'
  return n.toLocaleString(i18n.lang)
}

const sanitizedDescription = computed(() => {
  if (!meta.value?.description) return null
  return DOMPurify.sanitize(meta.value.description, {
    ALLOWED_TAGS: [
      'b',
      'i',
      'em',
      'strong',
      'a',
      'br',
      'p',
      'ul',
      'ol',
      'li',
      'blockquote',
      'code',
      'pre',
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'hr',
      'img',
      'span',
      'div',
      'small',
      'center',
    ],
    ALLOWED_ATTR: ['href', 'target', 'rel', 'src', 'alt', 'class', 'style'],
  })
})

async function fetchServerInfo() {
  const acc = account.value
  if (!acc) return
  await withLoading(async () => {
    const adapter = await initAdapter()
    if (!adapter) return
    const [metaResult, statsResult] = await Promise.all([
      adapter.api.getMetaDetail(),
      adapter.api.getServerStats(),
    ])
    meta.value = metaResult as ServerMeta
    stats.value = statsResult as ServerStats
  })
}

onMounted(() => {
  fetchServerInfo()
})
</script>

<template>
  <DeckColumn
    :column-id="column.id"
    :title="column.name ?? i18n.ts._columns.serverInfo"
    :theme-vars="columnThemeVars"
    require-account
    @header-click="scrollToTop"
    :pull-refresh="fetchServerInfo"
    @refresh="fetchServerInfo"
  >
    <template #header-icon>
      <i class="ti ti-server" :class="$style.tlHeaderIcon" />
    </template>

    <template #header-meta>
    </template>

    <ColumnEmptyState
      v-if="error"
      :error="error"
      :account-id="column.accountId"
      is-error
      :image-url="serverErrorImageUrl"
      :cta-label="i18n.ts._common.retry"
      cta-icon="ti-refresh"
      @cta="fetchServerInfo"
    />

    <div v-else-if="meta && account" :class="$style.tabWrapper">
      <EditorTabs
        :tabs="TAB_DEFS"
        :model-value="tab"
        @update:model-value="(v) => (tab = v as ServerTab)"
      />

      <div ref="tabContent" :class="$style.tabContent">
      <div v-if="tab === 'info'" ref="scroller" :class="$style.serverInfoBody">
      <!-- Banner (Misskey style: bg image + icon overlay + gradient name) -->
      <div
        :class="$style.banner"
        :style="meta.bannerUrl ? { backgroundImage: `url(${proxyUrl(meta.bannerUrl)})` } : undefined"
      >
        <div :class="$style.bannerInner">
          <img
            :src="proxyThumbUrl(meta.iconUrl, 28) || serverIconUrl || proxyThumbUrl(`https://${account.host}/favicon.ico`, 28)"
            alt=""
            :class="$style.bannerIcon"
          />
          <div :class="$style.bannerName">
            <b>{{ meta.name || account.host }}</b>
          </div>
        </div>
      </div>

      <!-- Description -->
      <div :class="$style.formSection">
        <div :class="$style.formKvRow">
          <div :class="$style.formKvKey">{{ i18n.ts._common.overview }}</div>
          <div v-if="sanitizedDescription" :class="$style.description" v-html="sanitizedDescription" />
          <div v-else :class="$style.muted">{{ i18n.ts._deckServerInfoColumn.noDescription }}</div>
        </div>
      </div>

      <!-- Server info -->
      <div :class="$style.formSection">
        <div :class="$style.sectionContent">
          <div :class="$style.formKvRow">
            <div :class="$style.formKvKey">Misskey</div>
            <div :class="$style.formKvValue">{{ meta.version }}</div>
          </div>
          <a
            v-if="meta.repositoryUrl"
            :href="meta.repositoryUrl"
            target="_blank"
            rel="noopener"
            :class="$style.formLink"
          >
            <i class="ti ti-code" :class="$style.formLinkIcon" />
            <span>{{ i18n.ts._deckServerInfoColumn.sourceCode }}</span>
            <span :class="$style.formLinkSuffix">
              <i class="ti ti-external-link" />
            </span>
          </a>
        </div>
      </div>

      <!-- Administrator -->
      <div :class="$style.formSection">
        <div :class="$style.sectionContent">
          <div :class="$style.formSplit">
            <div :class="$style.formKvRow">
              <div :class="$style.formKvKey">{{ i18n.ts._deckServerInfoColumn.maintainer }}</div>
              <div :class="$style.formKvValue">
                <template v-if="meta.maintainerName">{{ meta.maintainerName }}</template>
                <span v-else :class="$style.muted">{{ i18n.ts._deckServerInfoColumn.none }}</span>
              </div>
            </div>
            <div :class="$style.formKvRow">
              <div :class="$style.formKvKey">{{ i18n.ts._deckServerInfoColumn.contact }}</div>
              <div :class="$style.formKvValue">
                <template v-if="meta.maintainerEmail">{{ meta.maintainerEmail }}</template>
                <span v-else :class="$style.muted">{{ i18n.ts._deckServerInfoColumn.none }}</span>
              </div>
            </div>
            <div :class="$style.formKvRow">
              <div :class="$style.formKvKey">{{ i18n.ts._deckServerInfoColumn.inquiry }}</div>
              <div :class="$style.formKvValue">
                <a v-if="meta.inquiryUrl" :href="meta.inquiryUrl" target="_blank" rel="noopener" :class="$style.kvLink">{{ meta.inquiryUrl }}</a>
                <span v-else :class="$style.muted">{{ i18n.ts._deckServerInfoColumn.none }}</span>
              </div>
            </div>
          </div>
          <a
            v-if="meta.impressumUrl"
            :href="meta.impressumUrl"
            target="_blank"
            rel="noopener"
            :class="$style.formLink"
          >
            <i class="ti ti-user-shield" :class="$style.formLinkIcon" />
            <span>{{ i18n.ts._deckServerInfoColumn.impressum }}</span>
            <span :class="$style.formLinkSuffix"><i class="ti ti-external-link" /></span>
          </a>

          <!-- Server Rules -->
          <div v-if="meta.serverRules && meta.serverRules.length > 0" :class="[$style.rulesContainer, { [$style.rulesOpen]: rulesOpen }]">
            <button type="button" class="_button" :class="[$style.formLink, $style.rulesToggle]" :aria-expanded="rulesOpen" @click="rulesOpen = !rulesOpen">
              <i class="ti ti-checkup-list" :class="$style.formLinkIcon" />
              <span>{{ i18n.ts._deckServerInfoColumn.serverRules }}</span>
              <span :class="$style.formLinkSuffix"><i class="ti ti-chevron-down" :class="$style.rulesChevron" /></span>
            </button>
            <ol :class="$style.rulesList">
              <li v-for="(rule, i) in meta.serverRules" :key="i" :class="$style.ruleItem">
                <span :class="$style.ruleNumber">{{ i + 1 }}</span>
                <div :class="$style.ruleText" v-html="DOMPurify.sanitize(rule, {
                  ALLOWED_TAGS: ['b', 'i', 'em', 'strong', 'a', 'br', 'p', 'ul', 'ol', 'li', 'code'],
                  ALLOWED_ATTR: ['href', 'target', 'rel'],
                })" />
              </li>
            </ol>
          </div>

          <a
            v-if="meta.tosUrl"
            :href="meta.tosUrl"
            target="_blank"
            rel="noopener"
            :class="$style.formLink"
          >
            <i class="ti ti-license" :class="$style.formLinkIcon" />
            <span>{{ i18n.ts._deckServerInfoColumn.tos }}</span>
            <span :class="$style.formLinkSuffix"><i class="ti ti-external-link" /></span>
          </a>
          <a
            v-if="meta.privacyPolicyUrl"
            :href="meta.privacyPolicyUrl"
            target="_blank"
            rel="noopener"
            :class="$style.formLink"
          >
            <i class="ti ti-shield-lock" :class="$style.formLinkIcon" />
            <span>{{ i18n.ts._deckServerInfoColumn.privacyPolicy }}</span>
            <span :class="$style.formLinkSuffix"><i class="ti ti-external-link" /></span>
          </a>
          <a
            v-if="meta.feedbackUrl"
            :href="meta.feedbackUrl"
            target="_blank"
            rel="noopener"
            :class="$style.formLink"
          >
            <i class="ti ti-message" :class="$style.formLinkIcon" />
            <span>{{ i18n.ts._deckServerInfoColumn.feedback }}</span>
            <span :class="$style.formLinkSuffix"><i class="ti ti-external-link" /></span>
          </a>
        </div>
      </div>

      <!-- Statistics -->
      <div v-if="stats" :class="$style.formSection">
        <div :class="$style.formSectionLabel">{{ i18n.ts._deckServerInfoColumn.stats }}</div>
        <div :class="$style.sectionContent">
          <div :class="$style.statsSplit">
            <div :class="$style.formKvRow">
              <div :class="$style.formKvKey">{{ i18n.ts._common.users }}</div>
              <div :class="$style.formKvValue">{{ formatNumber(stats.originalUsersCount) }}</div>
            </div>
            <div :class="$style.formKvRow">
              <div :class="$style.formKvKey">{{ i18n.ts._common.notes }}</div>
              <div :class="$style.formKvValue">{{ formatNumber(stats.originalNotesCount) }}</div>
            </div>
          </div>
        </div>
      </div>

      <!-- Well-known resources -->
      <div :class="$style.formSection">
        <div :class="$style.formSectionLabel">Well-known resources</div>
        <div :class="$style.sectionContent">
          <a :href="`https://${account.host}/.well-known/host-meta`" target="_blank" rel="noopener" :class="$style.formLink">
            <span>host-meta</span>
            <span :class="$style.formLinkSuffix"><i class="ti ti-external-link" /></span>
          </a>
          <a :href="`https://${account.host}/.well-known/host-meta.json`" target="_blank" rel="noopener" :class="$style.formLink">
            <span>host-meta.json</span>
            <span :class="$style.formLinkSuffix"><i class="ti ti-external-link" /></span>
          </a>
          <a :href="`https://${account.host}/.well-known/nodeinfo`" target="_blank" rel="noopener" :class="$style.formLink">
            <span>nodeinfo</span>
            <span :class="$style.formLinkSuffix"><i class="ti ti-external-link" /></span>
          </a>
          <a :href="`https://${account.host}/robots.txt`" target="_blank" rel="noopener" :class="$style.formLink">
            <span>robots.txt</span>
            <span :class="$style.formLinkSuffix"><i class="ti ti-external-link" /></span>
          </a>
          <a :href="`https://${account.host}/manifest.json`" target="_blank" rel="noopener" :class="$style.formLink">
            <span>manifest.json</span>
            <span :class="$style.formLinkSuffix"><i class="ti ti-external-link" /></span>
          </a>
        </div>
      </div>
      </div>

      <RawJsonView
        v-else
        :json="currentRawJson"
        :loading="false"
        :error="null"
      >
        <template #hint>
          <i class="ti ti-info-circle" />
          <template v-if="tab === 'meta'">
            <I18n :src="i18n.ts._common.rawResponse"><template #endpoint><code>/api/meta</code></template></I18n>
          </template>
          <template v-else>
            <I18n :src="i18n.ts._common.rawResponse"><template #endpoint><code>/api/stats</code></template></I18n>
          </template>
        </template>
      </RawJsonView>
      </div>
    </div>

    <div v-else-if="isLoading" :class="$style.columnLoading"><LoadingSpinner /></div>

    <ColumnEmptyState v-else :message="i18n.ts._deckServerInfoColumn.fetchFailed" :image-url="serverInfoImageUrl" />
  </DeckColumn>
</template>

<style lang="scss" module>
@use "./column-common.module.scss";

.tabWrapper {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.tabContent {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.serverInfoBody {
  composes: columnScroller from './column-common.module.scss';
}

/* ---- Banner (Misskey style) ---- */
.banner {
  text-align: center;
  border-radius: var(--nd-radius-lg);
  overflow: clip;
  background-color: var(--nd-panelBg, var(--nd-bg));
  background-size: cover;
  background-position: center center;
  margin: 12px;
}

.bannerInner {
  overflow: clip;
}

.bannerIcon {
  display: block;
  margin: 16px auto 0 auto;
  height: 48px;
  border-radius: var(--nd-radius-md);
}

.bannerName {
  display: block;
  padding: 12px 16px;
  color: #fff;
  text-shadow: 0 0 8px #000;
  background: linear-gradient(transparent, rgba(0, 0, 0, 0.7));
  font-size: var(--nd-font-lg);
}

/* ---- Form sections (Misskey FormSection style) ---- */
.formSection {
  border-top: solid 0.5px var(--nd-divider);

  &:first-child {
    border-top: none;
  }
}

.formSectionLabel {
  font-weight: var(--nd-weight-bold);
  padding: 1.5em 16px 0;
  margin-bottom: 8px;
  font-size: var(--nd-font-md);
}

.sectionContent {
  margin-top: 1em;
  padding-bottom: 4px;
}

/* ---- Key-Value rows (Misskey MkKeyValue style) ---- */
.formKvRow {
  padding: 12px 16px;

  & + & {
    border-top: 1px solid var(--nd-divider);
  }
}

.formKvKey {
  font-size: var(--nd-font-md);
  opacity: 0.75;
  padding-bottom: 0.25em;
}

.formKvValue {
  color: var(--nd-fgHighlighted);
  word-break: break-word;
}

.muted {
  opacity: 0.7;
}

.kvLink {
  color: var(--nd-accentText);
  text-decoration: none;
  word-break: break-all;

  &:hover {
    text-decoration: underline;
  }
}

/* ---- FormSplit (Misskey style side by side grid) ---- */
.formSplit {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 12px;
  padding: 0 16px 12px;

  > .formKvRow {
    padding: 0;

    & + .formKvRow {
      border-top: none;
    }
  }
}

.statsSplit {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  padding: 0 16px 12px;

  > .formKvRow {
    padding: 0;

    & + .formKvRow {
      border-top: none;
    }
  }
}

/* ---- FormLink (Misskey style) ---- */
.formLink {
  display: flex;
  align-items: center;
  width: calc(100% - 32px);
  box-sizing: border-box;
  padding: 10px 14px;
  margin: 0 16px 8px;
  background: var(--nd-buttonBg);
  border-radius: var(--nd-radius-sm);
  font-size: var(--nd-font-body);
  color: var(--nd-fg);
  text-decoration: none;
  transition: background var(--nd-duration-base);
  cursor: pointer;

  &:hover {
    background: var(--nd-buttonHoverBg);
    text-decoration: none;
  }
}

.formLinkIcon {
  margin-right: 0.75em;
  flex-shrink: 0;
  opacity: 0.75;
}

.formLinkSuffix {
  margin-left: auto;
  opacity: 0.7;
  white-space: nowrap;
  flex-shrink: 0;
}

/* ---- Description ---- */
.description {
  font-size: var(--nd-font-body);
  line-height: 1.7;
  color: var(--nd-fg);
  word-break: break-word;

  :global(a) {
    color: var(--nd-accentText);
    text-decoration: none;

    &:hover {
      text-decoration: underline;
    }
  }

  :global(img) {
    max-width: 100%;
    border-radius: var(--nd-radius-md);
  }

  :global(h1),
  :global(h2),
  :global(h3) {
    color: var(--nd-fgHighlighted);
    margin: 0.8em 0 0.4em;
    font-size: var(--nd-font-lg);
  }

  :global(p) {
    margin: 0.5em 0;
  }

  :global(ul),
  :global(ol) {
    padding-left: 1.5em;
    margin: 0.5em 0;
  }

  :global(blockquote) {
    border-left: 3px solid var(--nd-accent);
    padding-left: 12px;
    margin: 0.5em 0;
    opacity: 0.8;
  }
}

/* ---- Server Rules (Misskey MkFolder style) ---- */
.rulesContainer {
  margin: 0 16px 8px;

  .rulesList {
    display: none;
  }

  &.rulesOpen .rulesList {
    display: block;
  }

  &.rulesOpen .rulesChevron {
    transform: rotate(180deg);
  }
}

.rulesToggle {
  margin: 0;
  width: 100%;
  border-radius: var(--nd-radius-sm);
}

.rulesChevron {
  transition: transform var(--nd-duration-slow);
}

.rulesList {
  list-style: none;
  padding: 8px 0 4px;
  margin: 0;
}

.ruleItem {
  display: flex;
  gap: 8px;
  padding: 6px 0;
  word-break: break-word;
}

.ruleNumber {
  flex-shrink: 0;
  display: flex;
  position: sticky;
  top: 8px;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: var(--nd-radius-full);
  background: var(--nd-accentedBg);
  color: var(--nd-accentText);
  font-size: 13px;
  font-weight: var(--nd-weight-bold);
}

.ruleText {
  padding-top: 6px;
  font-size: var(--nd-font-body);
  line-height: 1.5;
  color: var(--nd-fg);
}
</style>
