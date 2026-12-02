import { reactive } from 'vue'
import { exposedColumnGroups } from '@/columns/exposure'
import {
  ACCOUNT_INDEPENDENT_TYPES,
  ACCOUNT_OPTIONAL_TYPES,
  buildColumnDefaults,
  COLUMN_ICONS,
  COLUMN_LABELS,
  COLUMN_REGISTRY,
  CROSS_ACCOUNT_TYPES,
  GUEST_ALLOWED_TYPES,
  type SelectableItem,
  type SelectableSpec,
} from '@/columns/registry'
import { refreshProfileCommands } from '@/commands/definitions'
import { switchProfileWithWindows } from '@/composables/useDeckWindow'
import { showLoginPrompt } from '@/composables/useLoginPrompt'
import { formatUserHandle, searchUsers } from '@/composables/useUserSearch'
import { i18n } from '@/i18n'
import type { ColumnSource } from '@/services/columnSource'
import { isSectionAvailable, SETTINGS_SECTIONS } from '@/settings/sections'
import {
  getAccountAvatarUrl,
  getAccountLabel,
  isGuestAccount,
  useAccountsStore,
} from '@/stores/accounts'
import { useConfirm } from '@/stores/confirm'
import type { ColumnType, DeckColumn } from '@/stores/deck'
import { useDeckStore } from '@/stores/deck'
import { useDeckProfileStore } from '@/stores/deckProfile'
import { usePrompt } from '@/stores/prompt'
import { useToast } from '@/stores/toast'
import { useWindowsStore } from '@/stores/windows'
import { proxyThumbUrl } from '@/utils/mediaProxy'
import { commands, unwrap } from '@/utils/tauriInvoke'
import { isWindowExposed } from '@/windows/exposure'
import { WINDOW_ICONS, WINDOW_LABELS } from '@/windows/registry'
import type { QuickPickItem, QuickPickStep } from './quickPick'
import { useCommandStore } from './registry'

// ============================================================
// Settings (Phase 2)
// ============================================================

export function getSettingsItems(): QuickPickItem[] {
  // 定義元は SETTINGS_SECTIONS 1 本 (#1035)。表示名とアイコンはウィンドウ
  // レジストリから引くので、メニューとパレットで名前がずれない
  return SETTINGS_SECTIONS.filter(
    (section) => isWindowExposed(section.window) && isSectionAvailable(section),
  ).map((section) => ({
    id: section.window,
    label: WINDOW_LABELS[section.window] ?? section.window,
    icon: (WINDOW_ICONS[section.window] ?? 'ti ti-settings').replace(
      /^ti ti-/,
      '',
    ),
    action: () => useWindowsStore().open(section.window),
  }))
}

// ============================================================
// Profiles (Phase 3)
// ============================================================

export function getProfileItems(): QuickPickItem[] {
  const profileStore = useDeckProfileStore()
  const deckStore = useDeckStore()
  const profiles = profileStore.getProfiles()
  const activeId = deckStore.activeProfileId

  const items: QuickPickItem[] = profiles.map((p) => ({
    id: `profile-${p.id}`,
    label: p.name,
    icon: 'layout',
    description:
      p.id === activeId
        ? i18n.ts._quickPickProviders.currentProfile
        : undefined,
    children: () => getProfileActions(p.id, p.id === activeId),
  }))

  items.push({
    id: 'profile-new',
    label: i18n.ts._quickPickProviders.newProfile,
    icon: 'plus',
    action: () => {
      deckStore.saveAsProfile()
      refreshProfileCommands()
    },
  })

  return items
}

function getProfileActions(
  profileId: string,
  isActive: boolean,
): QuickPickItem[] {
  const items: QuickPickItem[] = []

  if (!isActive) {
    items.push({
      id: `profile-switch-${profileId}`,
      label: i18n.ts._common.switch,
      icon: 'switch-horizontal',
      action: () => switchProfileWithWindows(profileId),
    })
  }

  items.push({
    id: `profile-edit-${profileId}`,
    label: i18n.ts._common.edit,
    icon: 'edit',
    action: () => useWindowsStore().open('profileEditor', { profileId }),
  })

  if (!isActive) {
    items.push({
      id: `profile-delete-${profileId}`,
      label: i18n.ts._common.delete,
      icon: 'trash',
      action: async () => {
        const { confirm } = useConfirm()
        const ok = await confirm({
          title: i18n.ts._quickPickProviders.deleteProfileTitle,
          message: i18n.ts._quickPickProviders.deleteProfileMessage,
          okLabel: i18n.ts._common.delete,
          type: 'danger',
        })
        if (!ok) return
        useDeckStore().deleteProfile(profileId)
        refreshProfileCommands()
      },
    })
  }

  return items
}

// ============================================================
// Add Column (Phase 4)
// ============================================================

export function getColumnTypeItems(): QuickPickItem[] {
  return exposedColumnGroups().flatMap(({ label: group, types }) =>
    types.map((type) => ({
      id: `col-${type}`,
      label: COLUMN_LABELS[type] ?? type,
      icon: COLUMN_ICONS[type] ?? 'dots',
      group,
      children: () => buildAccountStep(type),
    })),
  )
}

async function buildAccountStep(type: ColumnType): Promise<QuickPickItem[]> {
  const accountsStore = useAccountsStore()

  // Account-independent types: skip account selection
  if (ACCOUNT_INDEPENDENT_TYPES.has(type)) {
    finalizeAddColumn(type, null)
    return []
  }

  const authRequired = !GUEST_ALLOWED_TYPES.has(type)
  const accounts = accountsStore.accounts.filter(
    (a) => !(authRequired && isGuestAccount(a)),
  )

  // Account-optional types: always show selection so user can choose "no account"
  const forceShowSelection = ACCOUNT_OPTIONAL_TYPES.has(type)

  // 選べるアカウントが無い (アカウント 0 件 / auth 必須型でゲストのみ):
  // 空のピッカーを出して無言で終わらず、ログイン誘導を返す (#693 と同原則)。
  // cross-account 型は「全アカウント」で 0 件でも開ける (ナビバーのデフォルト
  // 項目がトグルで開けることとの整合)
  if (
    accounts.length === 0 &&
    !forceShowSelection &&
    !CROSS_ACCOUNT_TYPES.has(type)
  ) {
    useToast().show(i18n.ts._quickPickProviders.loginRequired, 'info')
    return []
  }

  // Single account: auto-select (unless account-optional)
  const account = accounts[0]
  if (!forceShowSelection && accounts.length === 1 && account) {
    if (!account.hasToken && authRequired) {
      showLoginPrompt()
      return []
    }
    return buildDetailStep(type, account.id)
  }

  // Multiple accounts (or account-optional): show selection
  const items: QuickPickItem[] = []

  if (CROSS_ACCOUNT_TYPES.has(type)) {
    items.push({
      id: 'account-all',
      label: i18n.ts._common.allAccounts,
      icon: 'users',
      children: () => buildDetailStep(type, null),
    })
  }

  if (ACCOUNT_OPTIONAL_TYPES.has(type)) {
    items.push({
      id: 'account-none',
      label: i18n.ts._quickPickProviders.noAccount,
      icon: 'circle-off',
      children: () => buildDetailStep(type, null),
    })
  }

  for (const account of accounts) {
    items.push({
      id: `account-${account.id}`,
      label: getAccountLabel(account),
      icon: 'user',
      // プロキシは表示側 (AccountAvatar) が寸法に合わせて掛ける
      avatarUrl: getAccountAvatarUrl(account),
      serverHost: account.host,
      children: () => {
        if (!account.hasToken && authRequired) {
          showLoginPrompt()
          return []
        }
        return buildDetailStep(type, account.id)
      },
    })
  }

  return items
}

interface QPSelectable {
  type: ColumnType
  spec: SelectableSpec
}

function getSelectable(type: ColumnType): QPSelectable | null {
  const spec = COLUMN_REGISTRY[type]
  return spec?.selectable ? { type, spec: spec.selectable } : null
}

async function buildDetailStep(
  type: ColumnType,
  accountId: string | null,
): Promise<QuickPickItem[]> {
  // User type: server-side search via onQueryChange (keeps avatar-rich UX)
  if (type === 'user' && accountId) {
    buildUserSearchStep(accountId)
    return []
  }

  const selectable = getSelectable(type)
  // 全アカウント × 選択式 (#1017 案 2): アカウントごとに選んで束ねる
  if (selectable && accountId === null) {
    buildSourcesStep(selectable)
    return []
  }
  if (selectable && accountId) {
    // Searchable config: build step with search input + initial items
    if (selectable.spec.search) {
      buildSearchableStep(selectable, accountId)
      return []
    }
    const items = await selectable.spec.fetch(accountId)
    const icon = COLUMN_ICONS[type] ?? 'dots'
    const label = COLUMN_LABELS[type] ?? type
    const result: QuickPickItem[] = []

    // Add "create new" option if supported
    if (selectable.spec.createEndpoint) {
      result.push({
        id: `create-new-${type}`,
        label: i18n.tsx._quickPickProviders.createNew({ label }),
        icon: 'plus',
        action: () => createNewItem(selectable, accountId),
      })
    }

    for (const item of items) {
      result.push({
        id: `select-${item.id}`,
        label: item.name,
        icon,
        avatarUrl: item.avatarUrl,
        description: item.description,
        group: item.group,
        action: () => {
          useDeckStore().addColumn({
            type,
            name: item.name,
            width: 360,
            accountId,
            [selectable.spec.idKey]: item.id,
            active: true,
          } as Omit<DeckColumn, 'id'>)
        },
      })
    }
    return result
  }

  finalizeAddColumn(type, accountId)
  return []
}

/**
 * 全アカウント × 選択式 (#1017 案 2): アカウントごとに項目を選んで 1 つのカラムに
 * 束ねる。項目を選ぶとアカウント一覧に戻り (パレットは閉じない)、先頭の
 * 「N 件で追加」で確定する。AddColumnDialog の同じステップと対
 */
function buildSourcesStep(config: QPSelectable) {
  const commandStore = useCommandStore()
  const accountsStore = useAccountsStore()
  const authRequired = !GUEST_ALLOWED_TYPES.has(config.type)
  const accounts = accountsStore.accounts.filter(
    (a) => a.hasToken && !(authRequired && isGuestAccount(a)),
  )
  const label = COLUMN_LABELS[config.type] ?? config.type
  const icon = COLUMN_ICONS[config.type] ?? 'dots'
  const selected: ColumnSource[] = []

  const step = reactive<QuickPickStep>({
    title: i18n.tsx._quickPickProviders.selectSources({ label }),
    placeholder: i18n.tsx._common.searchItem({ label }),
    items: [],
  })

  function refresh() {
    const items: QuickPickItem[] = []
    if (selected.length > 0) {
      items.push({
        id: 'add-sources',
        label: i18n.tsx._quickPickProviders.addSelected({
          count: selected.length,
        }),
        icon: 'plus',
        action: () => {
          // 名前は ID にならない写し。1 つだけなら per-account と同じくその名前
          const only = selected.length === 1 ? selected[0] : undefined
          useDeckStore().addColumn({
            type: config.type,
            name: only?.name ?? null,
            width: 360,
            accountId: null,
            sources: [...selected],
            active: true,
          } as Omit<DeckColumn, 'id'>)
        },
      })
    }
    for (const account of accounts) {
      const count = selected.filter((s) => s.accountId === account.id).length
      items.push({
        id: `account-${account.id}`,
        label: getAccountLabel(account),
        description:
          count > 0
            ? i18n.tsx._quickPickProviders.selectedCount({ count })
            : undefined,
        icon: 'user',
        avatarUrl: getAccountAvatarUrl(account),
        serverHost: account.host,
        children: () => buildSourceItems(account.id),
      })
    }
    step.items = items
  }

  function toggle(accountId: string, item: SelectableItem) {
    const idx = selected.findIndex(
      (s) => s.accountId === accountId && s.id === item.id,
    )
    if (idx >= 0) selected.splice(idx, 1)
    else {
      const name = config.spec.formatName
        ? config.spec.formatName(item)
        : item.name
      selected.push({ accountId, id: item.id, name })
    }
    refresh()
  }

  function itemToQuickPick(accountId: string, item: SelectableItem) {
    const picked = selected.some(
      (s) => s.accountId === accountId && s.id === item.id,
    )
    return {
      id: `source-${accountId}-${item.id}`,
      label: picked ? `✓ ${item.name}` : item.name,
      icon,
      avatarUrl: item.avatarUrl,
      description: item.description,
      group: item.group,
      // action はパレットを閉じるので、children で選択を切り替えて項目のステップを
      // 自分で閉じる (空を返すとパレットは何も積まない)
      children: () => {
        toggle(accountId, item)
        commandStore.popQuickPick()
        return []
      },
    } satisfies QuickPickItem
  }

  async function buildSourceItems(accountId: string): Promise<QuickPickItem[]> {
    if (config.spec.search) {
      let debounceTimer: ReturnType<typeof setTimeout> | undefined
      const itemsStep = reactive<QuickPickStep>({
        title: i18n.tsx._quickPickProviders.selectItem({ label }),
        placeholder: i18n.tsx._common.searchItem({ label }),
        items: [],
        loading: true,
        onQueryChange(q: string) {
          if (debounceTimer) clearTimeout(debounceTimer)
          debounceTimer = setTimeout(() => fetchItems(q), 300)
        },
      })
      async function fetchItems(query: string) {
        itemsStep.loading = true
        try {
          const q = query.trim()
          const items =
            q && config.spec.search
              ? await config.spec.search(accountId, q)
              : config.type === 'user'
                ? []
                : await config.spec.fetch(accountId)
          itemsStep.items = items.map((i) => itemToQuickPick(accountId, i))
        } catch {
          itemsStep.items = []
        } finally {
          itemsStep.loading = false
        }
      }
      commandStore.pushQuickPick(itemsStep)
      void fetchItems('')
      return []
    }
    const items = await config.spec.fetch(accountId)
    return items.map((i) => itemToQuickPick(accountId, i))
  }

  refresh()
  commandStore.pushQuickPick(step)
}

/** Build a searchable Quick Pick step with initial items + server-side search */
function buildSearchableStep(config: QPSelectable, accountId: string) {
  const commandStore = useCommandStore()
  const icon = COLUMN_ICONS[config.type] ?? 'dots'
  let debounceTimer: ReturnType<typeof setTimeout> | undefined

  function itemToQuickPick(item: SelectableItem): QuickPickItem {
    return {
      id: `select-${item.id}`,
      label: item.name,
      icon,
      avatarUrl: item.avatarUrl,
      description: item.description,
      group: item.group,
      action: () => {
        useDeckStore().addColumn({
          type: config.type,
          name: item.name,
          width: 360,
          accountId,
          [config.spec.idKey]: item.id,
          active: true,
        } as Omit<DeckColumn, 'id'>)
        useCommandStore().close()
      },
    }
  }

  const step = reactive({
    title: i18n.tsx._quickPickProviders.selectItem({
      label: COLUMN_LABELS[config.type] ?? config.type,
    }),
    placeholder: i18n.tsx._common.searchItem({
      label: COLUMN_LABELS[config.type] ?? config.type,
    }),
    items: [] as QuickPickItem[],
    loading: true,
    onQueryChange(q: string) {
      if (debounceTimer) clearTimeout(debounceTimer)
      if (!q.trim()) {
        // Restore initial items
        fetchItems()
        return
      }
      debounceTimer = setTimeout(() => fetchItems(q), 300)
    },
  })

  async function fetchItems(query?: string) {
    step.loading = true
    try {
      const items =
        query && config.spec.search
          ? await config.spec.search(accountId, query)
          : await config.spec.fetch(accountId)
      step.items = items.map(itemToQuickPick)
    } catch {
      step.items = []
    } finally {
      step.loading = false
    }
  }

  commandStore.pushQuickPick(step)
  // Fetch initial items
  fetchItems()
}

function buildUserSearchStep(accountId: string) {
  const commandStore = useCommandStore()
  let debounceTimer: ReturnType<typeof setTimeout> | undefined

  const step = reactive({
    title: i18n.ts._quickPickProviders.selectUser,
    placeholder: i18n.ts._quickPickProviders.searchUser,
    items: [] as QuickPickItem[],
    loading: false,
    onQueryChange(q: string) {
      if (debounceTimer) clearTimeout(debounceTimer)
      if (!q.trim()) {
        step.items = []
        return
      }
      debounceTimer = setTimeout(async () => {
        step.loading = true
        try {
          const users = await searchUsers(accountId, q)
          step.items = users.map((u) => {
            const handle = formatUserHandle(u)
            return {
              id: `user-${u.id}`,
              label: u.name || handle,
              description: u.name ? handle : undefined,
              icon: 'user',
              avatarUrl: u.avatarUrl
                ? proxyThumbUrl(u.avatarUrl, 28)
                : undefined,
              action: () => {
                useDeckStore().addColumn({
                  type: 'user',
                  name: handle,
                  width: 360,
                  accountId,
                  userId: u.id,
                  active: true,
                } as Omit<DeckColumn, 'id'>)
                useCommandStore().close()
              },
            }
          })
        } catch {
          step.items = []
        } finally {
          step.loading = false
        }
      }, 300)
    },
  })

  commandStore.pushQuickPick(step)
}

async function createNewItem(config: QPSelectable, accountId: string) {
  if (!config.spec.createEndpoint) return
  const commandStore = useCommandStore()
  commandStore.close()
  const label = COLUMN_LABELS[config.type] ?? config.type
  const { prompt } = usePrompt()
  const name = await prompt({
    title: i18n.tsx._quickPickProviders.createNew({ label }),
    placeholder: i18n.tsx._quickPickProviders.namePlaceholder({ label }),
    okLabel: i18n.ts._common.create,
  })
  if (!name) return
  try {
    const created = unwrap(
      await commands.apiRequest(accountId, config.spec.createEndpoint, {
        name,
        ...config.spec.createDefaults,
      }),
    ) as { id: string; name: string }
    useDeckStore().addColumn({
      type: config.type,
      name: created.name,
      width: 360,
      accountId,
      [config.spec.idKey]: created.id,
      active: true,
    } as Omit<DeckColumn, 'id'>)
  } catch (e) {
    console.error(`[command] failed to create ${config.type}:`, e)
  }
}

function finalizeAddColumn(type: ColumnType, accountId: string | null) {
  useDeckStore().addColumn({
    type,
    ...buildColumnDefaults(type, accountId),
  } as Omit<DeckColumn, 'id'>)
  useCommandStore().close()
}
