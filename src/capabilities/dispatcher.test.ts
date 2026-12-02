// @vitest-environment happy-dom
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Capability } from '@/capabilities/types'
import { useSpotlightStore } from '@/composables/useSpotlight'
import {
  _clearPluginDenialsForTest,
  getPluginDenial,
} from '@/permissions/pluginDenials'
import type { ProfiledPrincipalId } from '@/permissions/principal'
import { setPermissionPreset } from '@/permissions/schema'
import {
  _resetPermissionsForTest,
  addConfirmSkip,
  removeConfirmSkip,
  usePermissionsConfig,
} from '@/permissions/store'
import { useAccountsStore } from '@/stores/accounts'
import { useToast } from '@/stores/toast'
import {
  type DispatchContext,
  dispatchCapability,
  previewConfirmation,
  rememberConfirmation,
} from './dispatcher'
import { _clearCapabilitiesForTest, registerCapability } from './registry'

function makeCapability(overrides: Partial<Capability> = {}): Capability {
  return {
    id: 'test.cap',
    label: 'test',
    icon: 'ti-flask',
    category: 'general',
    aiTool: true,
    permissions: [],
    signature: { description: 'test capability' },
    execute: () => 'ok',
    ...overrides,
  }
}

/** permissions.json5 singleton の principal プロファイルを preset に設定する。 */
function setPrincipalPreset(
  id: ProfiledPrincipalId,
  preset: 'readonly' | 'safe' | 'full',
): void {
  const { file } = usePermissionsConfig()
  file.value.principals[id] = setPermissionPreset(
    file.value.principals[id] ?? { preset: 'readonly', custom: {} as never },
    preset,
  )
}

/**
 * dispatcher は usePermissionsConfig() singleton から principal の権限を
 * 解決するので、ai.chat プロファイルを preset に設定した上で ai.chat principal
 * の DispatchContext を返す。
 */
function ctxWithPreset(preset: 'readonly' | 'safe' | 'full'): DispatchContext {
  setPrincipalPreset('ai.chat', preset)
  return { principal: { kind: 'ai.chat' } }
}

afterEach(() => {
  _clearCapabilitiesForTest()
  _resetPermissionsForTest()
})

// nextTick の microtask を flush するためのヘルパー (dispatcher は void nextTick で
// spotlight を emit するので、await で済む)
async function flushNextTick() {
  await Promise.resolve()
  await Promise.resolve()
}

describe('dispatchCapability', () => {
  it('returns ok + result for a registered no-permission capability', async () => {
    registerCapability(makeCapability({ id: 'a', execute: () => 'hello' }))
    const r = await dispatchCapability(
      'a',
      undefined,
      ctxWithPreset('readonly'),
    )
    expect(r).toEqual({ ok: true, result: 'hello' })
  })

  it('DispatchContext.accountId が CapabilityContext へ伝播する (#821)', async () => {
    const seen: (string | undefined)[] = []
    registerCapability(
      makeCapability({
        id: 'a',
        execute: (_params, ctx) => {
          seen.push(ctx?.accountId)
          return 'ok'
        },
      }),
    )
    const base = ctxWithPreset('readonly')
    await dispatchCapability('a', undefined, {
      ...base,
      accountId: 'acc-ctx',
    })
    // 未指定 (AI / HTTP 経路) では undefined のまま = 挙動不変
    await dispatchCapability('a', undefined, base)
    expect(seen).toEqual(['acc-ctx', undefined])
  })

  it('onBehalfOf の principal も AND で検査する (#1099)', async () => {
    registerCapability(
      makeCapability({ id: 'w.cap', permissions: ['notes.write'] }),
    )
    setPrincipalPreset('plugin', 'full')
    setPrincipalPreset('ai.chat', 'readonly')
    const plugin = { kind: 'plugin', pluginId: 'p' } as const
    // plugin 単独なら通る
    expect(
      (await dispatchCapability('w.cap', {}, { principal: plugin })).ok,
    ).toBe(true)
    // AI (readonly) の呼び出しで走っている plugin handler からは通らない
    const r = await dispatchCapability(
      'w.cap',
      {},
      {
        principal: plugin,
        onBehalfOf: [{ kind: 'ai.chat' }],
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('permission_denied')
      expect(r.error).toContain('plugin on behalf of ai.chat')
    }
    // user はプロファイルを持たないので影響しない
    expect(
      (
        await dispatchCapability(
          'w.cap',
          {},
          {
            principal: plugin,
            onBehalfOf: [{ kind: 'user' }],
          },
        )
      ).ok,
    ).toBe(true)
  })

  it('onBehalfOf は execute の ctx にも渡る (内側の判定で連鎖を保つ #1099)', async () => {
    const execute = vi.fn().mockReturnValue('ok')
    registerCapability(makeCapability({ id: 'chain.cap', execute }))
    setPrincipalPreset('plugin', 'full')
    await dispatchCapability(
      'chain.cap',
      {},
      {
        principal: { kind: 'plugin', pluginId: 'p' },
        onBehalfOf: [{ kind: 'ai.chat' }],
      },
    )
    expect(execute).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ onBehalfOf: [{ kind: 'ai.chat' }] }),
    )
  })

  it('returns unknown_capability for an unregistered id', async () => {
    const r = await dispatchCapability('not-here', {}, ctxWithPreset('full'))
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('unknown_capability')
      expect(r.error).toContain('not-here')
    }
  })

  it('returns permission_denied when required permissions are not allowed', async () => {
    registerCapability(
      makeCapability({ id: 'notes.post', permissions: ['notes.write'] }),
    )
    const r = await dispatchCapability(
      'notes.post',
      { text: 'hi' },
      ctxWithPreset('readonly'), // notes.write は false
    )
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('permission_denied')
      expect(r.error).toContain('notes.write')
    }
  })

  it('passes when all required permissions are allowed', async () => {
    registerCapability(
      makeCapability({
        id: 'notes.react',
        permissions: ['notes.react'],
        execute: () => 'reacted',
      }),
    )
    const r = await dispatchCapability(
      'notes.react',
      undefined,
      ctxWithPreset('safe'), // notes.react は true
    )
    expect(r).toEqual({ ok: true, result: 'reacted' })
  })

  it('returns execute_failed when the capability throws', async () => {
    registerCapability(
      makeCapability({
        id: 'broken',
        execute: () => {
          throw new Error('boom')
        },
      }),
    )
    const r = await dispatchCapability(
      'broken',
      undefined,
      ctxWithPreset('full'),
    )
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('execute_failed')
      expect(r.error).toContain('boom')
    }
  })

  // Rust 由来の失敗は Error ではなく code / message を持つ object で投げられる。
  // String() で潰すと [object Object] になり、AI・外部に理由が届かない (#1255)
  it('Rust 由来の失敗 (object) も理由を文字列で返す', async () => {
    registerCapability(
      makeCapability({
        id: 'unsupported',
        execute: () => {
          throw {
            code: 'API',
            message: 'notes/drafts/list: UNKNOWN_API_ENDPOINT',
            apiCode: 'UNKNOWN_API_ENDPOINT',
          }
        },
      }),
    )
    const r = await dispatchCapability(
      'unsupported',
      undefined,
      ctxWithPreset('full'),
    )
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('execute_failed')
      expect(r.error).toBe('notes/drafts/list: UNKNOWN_API_ENDPOINT')
    }
  })

  it('forwards params to execute and supports async execute', async () => {
    let received: unknown = null
    registerCapability(
      makeCapability({
        id: 'echo',
        execute: async (params) => {
          received = params
          return params
        },
      }),
    )
    const r = await dispatchCapability(
      'echo',
      { greeting: 'hello' },
      ctxWithPreset('full'),
    )
    expect(r).toEqual({ ok: true, result: { greeting: 'hello' } })
    expect(received).toEqual({ greeting: 'hello' })
  })

  it('resolves a sanitized tool name back to its dotted capability id', async () => {
    // AI は Anthropic / OpenAI 制約に従って sanitized name (`time_now`)
    // を返す。dispatcher はそれを dotted id (`time.now`) に逆引きできる。
    registerCapability(
      makeCapability({
        id: 'time.now',
        execute: () => 'iso-string',
      }),
    )
    const r = await dispatchCapability(
      'time_now',
      undefined,
      ctxWithPreset('readonly'),
    )
    expect(r).toEqual({ ok: true, result: 'iso-string' })
  })

  it('still works for capabilities whose id has no dot (no sanitization needed)', async () => {
    registerCapability(makeCapability({ id: 'simple', execute: () => 42 }))
    const r = await dispatchCapability(
      'simple',
      undefined,
      ctxWithPreset('readonly'),
    )
    expect(r).toEqual({ ok: true, result: 42 })
  })

  it('reports ALL missing permissions when more than one is denied', async () => {
    registerCapability(
      makeCapability({
        id: 'multi',
        permissions: ['notes.write', 'network.external'],
      }),
    )
    const r = await dispatchCapability(
      'multi',
      undefined,
      ctxWithPreset('readonly'),
    )
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error).toContain('notes.write')
      expect(r.error).toContain('network.external')
    }
  })
})

describe('dispatchCapability — confirmation flow', () => {
  it('does NOT invoke confirmFn when capability does not require confirmation', async () => {
    let confirmCalls = 0
    registerCapability(
      makeCapability({ id: 'a', execute: () => 'ok' }), // no requiresConfirmation
    )
    const r = await dispatchCapability(
      'a',
      undefined,
      ctxWithPreset('readonly'),
      {
        confirmFn: async () => {
          confirmCalls++
          return { accepted: true, remember: false }
        },
      },
    )
    expect(r).toEqual({ ok: true, result: 'ok' })
    expect(confirmCalls).toBe(0)
  })

  it('ai.heartbeat (無人実行) は確認を待たず user_cancelled で拒否する (#1106)', async () => {
    let confirmCalls = 0
    let executed = false
    registerCapability(
      makeCapability({
        id: 'notes.create',
        permissions: ['notes.write'],
        requiresConfirmation: true,
        execute: () => {
          executed = true
          return 'posted'
        },
      }),
    )
    setPrincipalPreset('ai.heartbeat', 'full')
    const r = await dispatchCapability(
      'notes.create',
      { text: 'hello' },
      { principal: { kind: 'ai.heartbeat' } },
      {
        confirmFn: async () => {
          confirmCalls++
          return { accepted: true, remember: false }
        },
      },
    )
    expect(r).toMatchObject({ ok: false, code: 'user_cancelled' })
    expect(confirmCalls).toBe(0)
    expect(executed).toBe(false)
  })

  it('invokes confirmFn before execute when requiresConfirmation: true', async () => {
    const calls: string[] = []
    registerCapability(
      makeCapability({
        id: 'notes.create',
        permissions: ['notes.write'],
        requiresConfirmation: true,
        execute: () => {
          calls.push('execute')
          return 'posted'
        },
      }),
    )
    const r = await dispatchCapability(
      'notes.create',
      { text: 'hello' },
      ctxWithPreset('full'),
      {
        confirmFn: async (opts) => {
          calls.push(`confirm:${opts.title}`)
          return { accepted: true, remember: false }
        },
      },
    )
    expect(r).toEqual({ ok: true, result: 'posted' })
    // confirm が execute より先に呼ばれている
    expect(calls).toEqual(['confirm:test を実行しますか？', 'execute'])
  })

  it('injects trusted marker on the confirm options (#720)', async () => {
    let seenTrusted: boolean | undefined
    registerCapability(
      makeCapability({
        id: 'notes.create',
        permissions: ['notes.write'],
        requiresConfirmation: true,
        execute: () => 'posted',
      }),
    )
    await dispatchCapability(
      'notes.create',
      { text: 'hi' },
      ctxWithPreset('full'),
      {
        confirmFn: async (opts) => {
          seenTrusted = opts.trusted
          return { accepted: true, remember: false }
        },
      },
    )
    // dispatcher 経由の権限確認は本体の信頼マーカーが立つ (プラグインの
    // Mk:confirm は立てられない)
    expect(seenTrusted).toBe(true)
  })

  it('injects the edit reason into the confirm dialog (#1052)', async () => {
    let seenReason: string | undefined
    registerCapability(
      makeCapability({
        id: 'notes.create',
        permissions: ['notes.write'],
        requiresConfirmation: true,
        execute: () => 'posted',
      }),
    )
    await dispatchCapability(
      'notes.create',
      { text: 'hi', reason: '  フック名の乖離を直すため  ' },
      ctxWithPreset('full'),
      {
        confirmFn: async (opts) => {
          seenReason = opts.reason
          return { accepted: true, remember: false }
        },
      },
    )
    // 承認後に編集履歴へ記録されるのと同じ文字列を、承認前に見せる
    expect(seenReason).toBe('フック名の乖離を直すため')
  })

  it('leaves the confirm reason unset when no reason is given (#1052)', async () => {
    let seenReason: string | undefined = 'not touched'
    registerCapability(
      makeCapability({
        id: 'notes.create',
        permissions: ['notes.write'],
        requiresConfirmation: true,
        execute: () => 'posted',
      }),
    )
    await dispatchCapability(
      'notes.create',
      { text: 'hi', reason: '   ' },
      ctxWithPreset('full'),
      {
        confirmFn: async (opts) => {
          seenReason = opts.reason
          return { accepted: true, remember: false }
        },
      },
    )
    expect(seenReason).toBeUndefined()
  })

  it('injects dedupKey (scope:capabilityId) for a skippable scope (#720)', async () => {
    let seenKey: string | undefined
    registerCapability(
      makeCapability({
        id: 'notes.create',
        permissions: ['notes.write'],
        requiresConfirmation: true,
        execute: () => 'posted',
      }),
    )
    await dispatchCapability(
      'notes.create',
      { text: 'hi' },
      ctxWithPreset('full'),
      {
        confirmFn: async (opts) => {
          seenKey = opts.dedupKey
          return { accepted: true, remember: false }
        },
      },
    )
    // ai.chat principal の skip scope は 'ai.chat' なので dedupKey は
    // `ai.chat:notes.create` (同一操作の待機分を自動承認するためのキー)
    expect(seenKey).toBe('ai.chat:notes.create')
  })

  it('returns user_cancelled and SKIPS execute when user cancels', async () => {
    let executed = false
    registerCapability(
      makeCapability({
        id: 'notes.create',
        permissions: ['notes.write'],
        requiresConfirmation: true,
        execute: () => {
          executed = true
          return 'posted'
        },
      }),
    )
    const r = await dispatchCapability(
      'notes.create',
      { text: 'hello' },
      ctxWithPreset('full'),
      // user clicked cancel
      { confirmFn: async () => ({ accepted: false, remember: false }) },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('user_cancelled')
      expect(r.error).toContain('notes.create')
    }
    expect(executed).toBe(false)
  })

  it('uses function-form requiresConfirmation to compose the ConfirmOptions', async () => {
    const seenOpts: { title: string; message: string }[] = []
    registerCapability(
      makeCapability({
        id: 'notes.react',
        permissions: ['notes.react'],
        requiresConfirmation: (params) => ({
          title: 'リアクションする?',
          message: `note=${(params as { noteId?: string })?.noteId} reaction=${(params as { reaction?: string })?.reaction}`,
          type: 'normal',
        }),
        execute: () => 'reacted',
      }),
    )
    const r = await dispatchCapability(
      'notes.react',
      { noteId: 'n1', reaction: '👍' },
      ctxWithPreset('safe'),
      {
        confirmFn: async (opts) => {
          seenOpts.push({ title: opts.title, message: opts.message })
          return { accepted: true, remember: false }
        },
      },
    )
    expect(r).toEqual({ ok: true, result: 'reacted' })
    expect(seenOpts).toEqual([
      { title: 'リアクションする?', message: 'note=n1 reaction=👍' },
    ])
  })

  it('runs preflight BEFORE confirm and returns preflight_failed (skipping confirm)', async () => {
    let confirmCalls = 0
    registerCapability(
      makeCapability({
        id: 'plugins.create',
        permissions: ['plugins.write'],
        preflight: () => ({ error: 'bad src: diagnostics: [...]' }),
        requiresConfirmation: true,
        execute: () => 'should not run',
      }),
    )
    const r = await dispatchCapability(
      'plugins.create',
      { src: 'broken' },
      ctxWithPreset('full'),
      {
        confirmFn: async () => {
          confirmCalls++
          return { accepted: true, remember: false }
        },
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('preflight_failed')
      expect(r.error).toContain('diagnostics:')
    }
    expect(confirmCalls).toBe(0)
  })

  it('continues to confirm + execute when preflight returns null', async () => {
    let executed = false
    registerCapability(
      makeCapability({
        id: 'plugins.create',
        permissions: ['plugins.write'],
        preflight: () => null,
        requiresConfirmation: true,
        execute: () => {
          executed = true
          return 'created'
        },
      }),
    )
    const r = await dispatchCapability(
      'plugins.create',
      { src: 'let x = 1' },
      ctxWithPreset('full'),
      { confirmFn: async () => ({ accepted: true, remember: false }) },
    )
    expect(r).toEqual({ ok: true, result: 'created' })
    expect(executed).toBe(true)
  })

  it('supports async preflight', async () => {
    registerCapability(
      makeCapability({
        id: 'plugins.create',
        permissions: ['plugins.write'],
        preflight: async () => ({ error: 'async fail' }),
      }),
    )
    const r = await dispatchCapability(
      'plugins.create',
      undefined,
      ctxWithPreset('full'),
    )
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('preflight_failed')
      expect(r.error).toBe('async fail')
    }
  })

  it('SKIPS confirm + executes when function-form requiresConfirmation returns null', async () => {
    let confirmCalls = 0
    let executed = false
    registerCapability(
      makeCapability({
        id: 'vault.fetch',
        permissions: ['vault.use'],
        // null = この回は確認不要 (信頼済み接続など)
        requiresConfirmation: () => null,
        execute: () => {
          executed = true
          return 'fetched'
        },
      }),
    )
    const r = await dispatchCapability(
      'vault.fetch',
      { connectionRef: 'Habitica' },
      ctxWithPreset('full'),
      {
        confirmFn: async () => {
          confirmCalls++
          return { accepted: true, remember: false }
        },
      },
    )
    expect(r).toEqual({ ok: true, result: 'fetched' })
    expect(confirmCalls).toBe(0)
    expect(executed).toBe(true)
  })

  it('calls onConfirmRemember when decision.remember is true', async () => {
    const rememberCalls: (Record<string, unknown> | undefined)[] = []
    registerCapability(
      makeCapability({
        id: 'vault.fetch',
        permissions: ['vault.use'],
        requiresConfirmation: () => ({
          title: '確認',
          message: '',
          rememberLabel: '今後この接続を確認なしで使う',
        }),
        onConfirmRemember: (params) => {
          rememberCalls.push(params)
        },
        execute: () => 'fetched',
      }),
    )
    const r = await dispatchCapability(
      'vault.fetch',
      { connectionRef: 'Habitica' },
      ctxWithPreset('full'),
      {
        confirmFn: async () => ({ accepted: true, remember: true }),
      },
    )
    expect(r).toEqual({ ok: true, result: 'fetched' })
    expect(rememberCalls).toEqual([{ connectionRef: 'Habitica' }])
  })

  it('does NOT call onConfirmRemember when decision.remember is false', async () => {
    let rememberCalls = 0
    registerCapability(
      makeCapability({
        id: 'vault.fetch',
        permissions: ['vault.use'],
        requiresConfirmation: true,
        onConfirmRemember: () => {
          rememberCalls++
        },
        execute: () => 'fetched',
      }),
    )
    const r = await dispatchCapability(
      'vault.fetch',
      { connectionRef: 'Habitica' },
      ctxWithPreset('full'),
      {
        confirmFn: async () => ({ accepted: true, remember: false }),
      },
    )
    expect(r).toEqual({ ok: true, result: 'fetched' })
    expect(rememberCalls).toBe(0)
  })

  it('ai.chat: remember=true で許可すると次回から確認をスキップする (#714)', async () => {
    let confirmCalls = 0
    let executed = 0
    registerCapability(
      makeCapability({
        id: 'clips.create',
        requiresConfirmation: true,
        execute: () => {
          executed++
          return 'created'
        },
      }),
    )
    const opts = {
      confirmFn: async () => {
        confirmCalls++
        return { accepted: true, remember: true }
      },
    }
    const first = await dispatchCapability(
      'clips.create',
      undefined,
      { principal: { kind: 'ai.chat' } },
      opts,
    )
    expect(first.ok).toBe(true)
    expect(confirmCalls).toBe(1)

    const second = await dispatchCapability(
      'clips.create',
      undefined,
      { principal: { kind: 'ai.chat' } },
      opts,
    )
    expect(second).toEqual({ ok: true, result: 'created' })
    expect(confirmCalls).toBe(1) // 2 回目は確認なし
    expect(executed).toBe(2)
  })

  it('汎用 remember は capability 単位 — 別 capability は引き続き確認される (#714)', async () => {
    let confirmCalls = 0
    registerCapability(
      makeCapability({ id: 'clips.create', requiresConfirmation: true }),
    )
    registerCapability(
      makeCapability({ id: 'memos.write', requiresConfirmation: true }),
    )
    const opts = {
      confirmFn: async () => {
        confirmCalls++
        return { accepted: true, remember: true }
      },
    }
    const ctx = { principal: { kind: 'ai.chat' } as const }
    await dispatchCapability('clips.create', undefined, ctx, opts)
    await dispatchCapability('memos.write', undefined, ctx, opts)
    expect(confirmCalls).toBe(2)
  })

  it('ai.chat の remember は ai.heartbeat に波及しない — 無人実行は確認せず拒否 (#714 / #1106)', async () => {
    let confirmCalls = 0
    registerCapability(
      makeCapability({ id: 'clips.create', requiresConfirmation: true }),
    )
    const opts = {
      confirmFn: async () => {
        confirmCalls++
        return { accepted: true, remember: true }
      },
    }
    await dispatchCapability(
      'clips.create',
      undefined,
      { principal: { kind: 'ai.chat' } },
      opts,
    )
    // chat で remember 済みでも heartbeat には効かない。無人実行は確認ダイアログを
    // 開かず、確認が要る操作をその場で拒否する (#1106 §4.8)
    for (let i = 0; i < 2; i++) {
      const r = await dispatchCapability(
        'clips.create',
        undefined,
        { principal: { kind: 'ai.heartbeat' } },
        opts,
      )
      expect(r).toMatchObject({ ok: false, code: 'user_cancelled' })
    }
    expect(confirmCalls).toBe(1)
  })

  it('plugin の remember は個体単位 — 別プラグインには波及しない (#714)', async () => {
    let confirmCalls = 0
    registerCapability(
      makeCapability({ id: 'clips.create', requiresConfirmation: true }),
    )
    const opts = {
      confirmFn: async () => {
        confirmCalls++
        return { accepted: true, remember: true }
      },
    }
    const pluginA = { principal: { kind: 'plugin', pluginId: 'a' } as const }
    await dispatchCapability('clips.create', undefined, pluginA, opts)
    expect(confirmCalls).toBe(1)
    // 同一プラグインはスキップ
    await dispatchCapability('clips.create', undefined, pluginA, opts)
    expect(confirmCalls).toBe(1)
    // 別プラグインは確認される
    await dispatchCapability(
      'clips.create',
      undefined,
      { principal: { kind: 'plugin', pluginId: 'b' } },
      opts,
    )
    expect(confirmCalls).toBe(2)
  })

  it('user principal には remember チェックボックスを出さず、remember=true でも記憶しない (#714)', async () => {
    let confirmCalls = 0
    registerCapability(
      makeCapability({ id: 'clips.create', requiresConfirmation: true }),
    )
    const opts = {
      confirmFn: async (o: { rememberLabel?: string }) => {
        confirmCalls++
        expect(o.rememberLabel).toBeUndefined()
        return { accepted: true, remember: true }
      },
    }
    const ctx = { principal: { kind: 'user' } as const }
    await dispatchCapability('clips.create', undefined, ctx, opts)
    await dispatchCapability('clips.create', undefined, ctx, opts)
    expect(confirmCalls).toBe(2)
  })

  it('ai.chat の汎用確認には rememberLabel が注入される (#714)', async () => {
    let seenLabel: string | undefined
    registerCapability(
      makeCapability({ id: 'clips.create', requiresConfirmation: true }),
    )
    await dispatchCapability(
      'clips.create',
      undefined,
      { principal: { kind: 'ai.chat' } },
      {
        confirmFn: async (o) => {
          seenLabel = o.rememberLabel
          return { accepted: true, remember: false }
        },
      },
    )
    expect(seenLabel).toBe('今後この操作を確認しない')
  })

  it('onConfirmRemember を持つ capability (vault) は汎用スキップの対象外 (#714)', async () => {
    let confirmCalls = 0
    registerCapability(
      makeCapability({
        id: 'vault.fetch',
        permissions: ['vault.use'],
        requiresConfirmation: true,
        onConfirmRemember: () => {
          // 接続単位の信頼永続化のスタブ (中身は本テストでは不問)
        },
        execute: () => 'fetched',
      }),
    )
    const opts = {
      confirmFn: async () => {
        confirmCalls++
        return { accepted: true, remember: true }
      },
    }
    const ctx = ctxWithPreset('full')
    await dispatchCapability('vault.fetch', undefined, ctx, opts)
    // remember は onConfirmRemember (接続単位の信頼) に委ねられ、
    // capability 単位の汎用スキップとしては記憶されない
    await dispatchCapability('vault.fetch', undefined, ctx, opts)
    expect(confirmCalls).toBe(2)
  })

  it('external principal には remember チェックボックスを出さず、remember=true でも記憶しない (#714)', async () => {
    let confirmCalls = 0
    setPrincipalPreset('external', 'full')
    registerCapability(
      makeCapability({ id: 'clips.create', requiresConfirmation: true }),
    )
    const opts = {
      confirmFn: async (o: { rememberLabel?: string }) => {
        confirmCalls++
        expect(o.rememberLabel).toBeUndefined()
        return { accepted: true, remember: true }
      },
    }
    const ctx = { principal: { kind: 'external' } as const }
    await dispatchCapability('clips.create', undefined, ctx, opts)
    await dispatchCapability('clips.create', undefined, ctx, opts)
    expect(confirmCalls).toBe(2)
  })

  it('remember チェック付きでもキャンセルしたら記憶しない (#714)', async () => {
    let confirmCalls = 0
    registerCapability(
      makeCapability({ id: 'clips.create', requiresConfirmation: true }),
    )
    const ctx = { principal: { kind: 'ai.chat' } as const }
    const r = await dispatchCapability('clips.create', undefined, ctx, {
      confirmFn: async () => {
        confirmCalls++
        return { accepted: false, remember: true }
      },
    })
    expect(r.ok).toBe(false)
    // キャンセル + remember は無効 — 次回も確認される
    await dispatchCapability('clips.create', undefined, ctx, {
      confirmFn: async () => {
        confirmCalls++
        return { accepted: true, remember: false }
      },
    })
    expect(confirmCalls).toBe(2)
  })

  it('remember なしで許可した場合は次回も確認される (#714)', async () => {
    let confirmCalls = 0
    registerCapability(
      makeCapability({ id: 'clips.create', requiresConfirmation: true }),
    )
    const opts = {
      confirmFn: async () => {
        confirmCalls++
        return { accepted: true, remember: false }
      },
    }
    const ctx = { principal: { kind: 'ai.chat' } as const }
    await dispatchCapability('clips.create', undefined, ctx, opts)
    await dispatchCapability('clips.create', undefined, ctx, opts)
    expect(confirmCalls).toBe(2)
  })

  it('removeConfirmSkip で取り消すと再び確認される — 権限ウィンドウの取り消し導線 (#714)', async () => {
    let confirmCalls = 0
    registerCapability(
      makeCapability({ id: 'clips.create', requiresConfirmation: true }),
    )
    const opts = {
      confirmFn: async () => {
        confirmCalls++
        return { accepted: true, remember: true }
      },
    }
    const ctx = { principal: { kind: 'ai.chat' } as const }
    await dispatchCapability('clips.create', undefined, ctx, opts)
    await dispatchCapability('clips.create', undefined, ctx, opts)
    expect(confirmCalls).toBe(1) // スキップ確立

    removeConfirmSkip('ai.chat', 'clips.create')
    await dispatchCapability('clips.create', undefined, ctx, opts)
    expect(confirmCalls).toBe(2) // 取り消し後は再確認
  })

  it('checks permissions BEFORE confirm (no confirm if denied)', async () => {
    let confirmCalls = 0
    registerCapability(
      makeCapability({
        id: 'notes.create',
        permissions: ['notes.write'],
        requiresConfirmation: true,
      }),
    )
    const r = await dispatchCapability(
      'notes.create',
      { text: 'x' },
      ctxWithPreset('readonly'), // notes.write not allowed
      {
        confirmFn: async () => {
          confirmCalls++
          return { accepted: true, remember: false }
        },
      },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('permission_denied')
    expect(confirmCalls).toBe(0)
  })
})

describe('dispatchCapability spotlight emission', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('column.add 成功時に新規カラム本体 (column:<id>) を spotlight する', async () => {
    registerCapability(
      makeCapability({
        id: 'column.add',
        execute: (params) => ({
          id: 'col-1',
          type: (params as { type?: string } | undefined)?.type,
        }),
      }),
    )

    const store = useSpotlightStore()
    const r = await dispatchCapability(
      'column.add',
      { type: 'notifications' },
      ctxWithPreset('full'),
    )

    expect(r.ok).toBe(true)
    await flushNextTick()
    // bottombar / mobile-nav タブが反応する target
    expect(store.isActive('column:col-1')).toBe(true)
    expect(store.lastAnnouncement).toContain('通知')
    // ナビバー (サイドバースロット) は対象外
    expect(store.isActive('navbar:notifications:null')).toBe(false)
  })

  it('column.add に accountId が指定されていても target は column id ベース', async () => {
    registerCapability(
      makeCapability({
        id: 'column.add',
        execute: (params) => ({
          id: 'col-2',
          type: (params as { type?: string } | undefined)?.type,
        }),
      }),
    )

    const store = useSpotlightStore()
    await dispatchCapability(
      'column.add',
      { type: 'chat', accountId: 'abc' },
      ctxWithPreset('full'),
    )

    await flushNextTick()
    expect(store.isActive('column:col-2')).toBe(true)
  })

  it('column.add 以外の capability では spotlight を emit しない', async () => {
    registerCapability(makeCapability({ id: 'time.now', execute: () => 'now' }))

    const store = useSpotlightStore()
    await dispatchCapability('time.now', undefined, ctxWithPreset('full'))

    await flushNextTick()
    expect(store.spotlights.size).toBe(0)
  })

  it('permission_denied のときは spotlight を emit しない', async () => {
    registerCapability(
      makeCapability({
        id: 'column.add',
        permissions: ['notes.write'],
        execute: () => ({ id: 'col-3', type: 'notifications' }),
      }),
    )

    const store = useSpotlightStore()
    const r = await dispatchCapability(
      'column.add',
      { type: 'notifications' },
      ctxWithPreset('readonly'),
    )

    expect(r.ok).toBe(false)
    await flushNextTick()
    expect(store.spotlights.size).toBe(0)
  })

  it('execute_failed のときは spotlight を emit しない', async () => {
    registerCapability(
      makeCapability({
        id: 'column.add',
        execute: () => {
          throw new Error('boom')
        },
      }),
    )

    const store = useSpotlightStore()
    const r = await dispatchCapability(
      'column.add',
      { type: 'notifications' },
      ctxWithPreset('full'),
    )

    expect(r.ok).toBe(false)
    await flushNextTick()
    expect(store.spotlights.size).toBe(0)
  })

  it('vi.useFakeTimers と無関係に highlight が同期反映される (Map にエントリが入る)', () => {
    // 防御テスト: vi.useFakeTimers を使わなくても store API は同期で動く
    vi.useFakeTimers()
    setActivePinia(createPinia())
    const store = useSpotlightStore()
    store.highlight('navbar:notifications:null')
    expect(store.isActive('navbar:notifications:null')).toBe(true)
    vi.useRealTimers()
  })

  it('column.remove は視覚 spotlight なし、announce のみ', async () => {
    registerCapability(
      makeCapability({
        id: 'column.remove',
        execute: () => undefined,
      }),
    )

    const store = useSpotlightStore()
    const r = await dispatchCapability(
      'column.remove',
      { id: 'col-xxx' },
      ctxWithPreset('full'),
    )

    expect(r.ok).toBe(true)
    await flushNextTick()
    expect(store.spotlights.size).toBe(0)
    expect(store.lastAnnouncement).toContain('削除')
  })

  it('column.move 成功時に column:<id> を spotlight する', async () => {
    registerCapability(
      makeCapability({
        id: 'column.move',
        execute: (params) => ({
          moved: true,
          columnId: (params as { columnId?: string } | undefined)?.columnId,
          targetIndex: 0,
        }),
      }),
    )

    const store = useSpotlightStore()
    await dispatchCapability(
      'column.move',
      { columnId: 'col-move-1', targetIndex: 2 },
      ctxWithPreset('full'),
    )

    await flushNextTick()
    expect(store.isActive('column:col-move-1')).toBe(true)
    expect(store.lastAnnouncement).toContain('移動')
  })

  it('column.updateSettings 成功時に column:<id> を spotlight する', async () => {
    registerCapability(
      makeCapability({
        id: 'column.updateSettings',
        execute: (params) => ({
          updated: true,
          columnId: (params as { columnId?: string } | undefined)?.columnId,
          applied: ['name'],
        }),
      }),
    )

    const store = useSpotlightStore()
    await dispatchCapability(
      'column.updateSettings',
      { columnId: 'col-set-1', name: 'New name' },
      ctxWithPreset('full'),
    )

    await flushNextTick()
    expect(store.isActive('column:col-set-1')).toBe(true)
    expect(store.lastAnnouncement).toContain('更新')
  })

  it('notifications.markRead 成功時に navbar:notifications:<accountId> を spotlight', async () => {
    registerCapability(
      makeCapability({
        id: 'notifications.markRead',
        execute: () => ({ markedAccounts: 1 }),
      }),
    )

    const store = useSpotlightStore()
    await dispatchCapability(
      'notifications.markRead',
      { accountId: 'acc-1' },
      ctxWithPreset('full'),
    )

    await flushNextTick()
    expect(store.isActive('navbar:notifications:acc-1')).toBe(true)
    expect(store.lastAnnouncement).toContain('既読')
  })

  it('notifications.markRead accountId 省略時は navbar:notifications:null を spotlight', async () => {
    registerCapability(
      makeCapability({
        id: 'notifications.markRead',
        execute: () => ({ markedAccounts: 3 }),
      }),
    )

    const store = useSpotlightStore()
    await dispatchCapability(
      'notifications.markRead',
      undefined,
      ctxWithPreset('full'),
    )

    await flushNextTick()
    expect(store.isActive('navbar:notifications:null')).toBe(true)
  })

  it('windows.open 成功時に window:<id> を spotlight する', async () => {
    registerCapability(
      makeCapability({
        id: 'windows.open',
        execute: () => ({ id: 'win-1' }),
      }),
    )

    const store = useSpotlightStore()
    await dispatchCapability(
      'windows.open',
      { type: 'note-detail' },
      ctxWithPreset('full'),
    )

    await flushNextTick()
    expect(store.isActive('window:win-1')).toBe(true)
    expect(store.lastAnnouncement).toContain('ノート')
  })

  it('windows.focus 成功時に window:<id> を spotlight する', async () => {
    registerCapability(
      makeCapability({
        id: 'windows.focus',
        execute: () => ({ focused: true, id: 'win-2' }),
      }),
    )

    const store = useSpotlightStore()
    await dispatchCapability(
      'windows.focus',
      { id: 'win-2' },
      ctxWithPreset('full'),
    )

    await flushNextTick()
    expect(store.isActive('window:win-2')).toBe(true)
    expect(store.lastAnnouncement).toContain('前面')
  })

  it('windows.close 成功時は announce のみ (視覚 spotlight なし)', async () => {
    registerCapability(
      makeCapability({
        id: 'windows.close',
        execute: () => ({ closed: true, id: 'win-3' }),
      }),
    )

    const store = useSpotlightStore()
    await dispatchCapability(
      'windows.close',
      { id: 'win-3' },
      ctxWithPreset('full'),
    )

    await flushNextTick()
    expect(store.spotlights.size).toBe(0)
    expect(store.lastAnnouncement).toContain('閉じ')
  })

  it('windows.closeAll 成功時も announce のみ', async () => {
    registerCapability(
      makeCapability({
        id: 'windows.closeAll',
        execute: () => ({ closedAll: true }),
      }),
    )

    const store = useSpotlightStore()
    await dispatchCapability(
      'windows.closeAll',
      undefined,
      ctxWithPreset('full'),
    )

    await flushNextTick()
    expect(store.spotlights.size).toBe(0)
    expect(store.lastAnnouncement).toContain('全ウィンドウ')
  })

  it('notes.react 成功時に note:<id> を spotlight + reaction 名を含む announcement', async () => {
    registerCapability(
      makeCapability({
        id: 'notes.react',
        execute: () => ({ noteId: 'note-1', ok: true, reaction: ':smile:' }),
      }),
    )

    const store = useSpotlightStore()
    await dispatchCapability(
      'notes.react',
      { noteId: 'note-1', reaction: ':smile:' },
      ctxWithPreset('full'),
    )

    await flushNextTick()
    expect(store.isActive('note:note-1')).toBe(true)
    expect(store.lastAnnouncement).toContain(':smile:')
  })

  it('notes.unreact 成功時に note:<id> を spotlight する', async () => {
    registerCapability(
      makeCapability({
        id: 'notes.unreact',
        execute: () => ({ noteId: 'note-2', ok: true }),
      }),
    )

    const store = useSpotlightStore()
    await dispatchCapability(
      'notes.unreact',
      { noteId: 'note-2' },
      ctxWithPreset('full'),
    )

    await flushNextTick()
    expect(store.isActive('note:note-2')).toBe(true)
    expect(store.lastAnnouncement).toContain('取り消し')
  })

  it('notes.pin 成功時に note:<id> を spotlight する', async () => {
    registerCapability(
      makeCapability({
        id: 'notes.pin',
        execute: () => ({ noteId: 'note-3', pinned: true }),
      }),
    )

    const store = useSpotlightStore()
    await dispatchCapability(
      'notes.pin',
      { noteId: 'note-3' },
      ctxWithPreset('full'),
    )

    await flushNextTick()
    expect(store.isActive('note:note-3')).toBe(true)
    expect(store.lastAnnouncement).toContain('ピン留め')
  })

  it('notes.unpin 成功時に note:<id> を spotlight する', async () => {
    registerCapability(
      makeCapability({
        id: 'notes.unpin',
        execute: () => ({ noteId: 'note-4', unpinned: true }),
      }),
    )

    const store = useSpotlightStore()
    await dispatchCapability(
      'notes.unpin',
      { noteId: 'note-4' },
      ctxWithPreset('full'),
    )

    await flushNextTick()
    expect(store.isActive('note:note-4')).toBe(true)
    expect(store.lastAnnouncement).toContain('外し')
  })

  it('notes.create 成功時に result.id を note:<id> として spotlight する', async () => {
    registerCapability(
      makeCapability({
        id: 'notes.create',
        execute: () => ({
          createdAt: '2026-05-15T00:00:00Z',
          id: 'note-new',
          text: 'hello',
        }),
      }),
    )

    const store = useSpotlightStore()
    await dispatchCapability(
      'notes.create',
      { text: 'hello' },
      ctxWithPreset('full'),
    )

    await flushNextTick()
    expect(store.isActive('note:note-new')).toBe(true)
    expect(store.lastAnnouncement).toContain('投稿')
  })

  it('notes.delete 成功時は announce のみ (視覚 spotlight なし)', async () => {
    registerCapability(
      makeCapability({
        id: 'notes.delete',
        execute: () => ({ deleted: true, noteId: 'note-5' }),
      }),
    )

    const store = useSpotlightStore()
    await dispatchCapability(
      'notes.delete',
      { noteId: 'note-5' },
      ctxWithPreset('full'),
    )

    await flushNextTick()
    expect(store.spotlights.size).toBe(0)
    expect(store.lastAnnouncement).toContain('削除')
  })

  it('account.switch 成功時に account:<id> を spotlight する', async () => {
    registerCapability(
      makeCapability({
        id: 'account.switch',
        execute: () => ({ id: 'acc-2', ok: true }),
      }),
    )

    const store = useSpotlightStore()
    await dispatchCapability(
      'account.switch',
      { id: 'acc-2' },
      ctxWithPreset('full'),
    )

    await flushNextTick()
    expect(store.isActive('account:acc-2')).toBe(true)
    expect(store.lastAnnouncement).toContain('切り替え')
  })
})

describe('dispatchCapability — principal 別 resolve (#712 PR 1a)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('external principal は external プロファイルで enforce される (chat=full でも拒否)', async () => {
    registerCapability(
      makeCapability({
        id: 'notes.create',
        permissions: ['notes.write'],
        execute: () => 'posted',
      }),
    )
    setPrincipalPreset('ai.chat', 'full')
    setPrincipalPreset('external', 'readonly')

    const external = await dispatchCapability('notes.create', undefined, {
      principal: { kind: 'external' },
    })
    expect(external.ok).toBe(false)
    if (!external.ok) expect(external.code).toBe('permission_denied')

    // 同じ設定で ai.chat は full なので通る (principal 分離の固定)
    const chat = await dispatchCapability('notes.create', undefined, {
      principal: { kind: 'ai.chat' },
    })
    expect(chat.ok).toBe(true)
  })

  it('ai.heartbeat / plugin は各自のプロファイルで enforce される (#712 PR 1b)', async () => {
    registerCapability(
      makeCapability({
        id: 'notes.create',
        permissions: ['notes.write'],
        execute: () => 'posted',
      }),
    )
    // chat を full にしても heartbeat / plugin は緩まない
    setPrincipalPreset('ai.chat', 'full')
    setPrincipalPreset('ai.heartbeat', 'readonly')
    setPrincipalPreset('plugin', 'readonly')

    const heartbeat = await dispatchCapability('notes.create', undefined, {
      principal: { kind: 'ai.heartbeat' },
    })
    expect(heartbeat.ok).toBe(false)

    const plugin = await dispatchCapability('notes.create', undefined, {
      principal: { kind: 'plugin', pluginId: 'demo-plugin' },
    })
    expect(plugin.ok).toBe(false)

    setPrincipalPreset('ai.heartbeat', 'full')
    const heartbeatFull = await dispatchCapability('notes.create', undefined, {
      principal: { kind: 'ai.heartbeat' },
    })
    expect(heartbeatFull.ok).toBe(true)
  })

  it('user principal は権限プロファイルに関係なく常時許可', async () => {
    registerCapability(
      makeCapability({
        id: 'notes.create',
        permissions: ['notes.write'],
        execute: () => 'posted',
      }),
    )
    setPrincipalPreset('ai.chat', 'readonly')
    const r = await dispatchCapability('notes.create', undefined, {
      principal: { kind: 'user' },
    })
    expect(r).toEqual({ ok: true, result: 'posted' })
  })
})

describe('dispatchCapability — 確認ダイアログの principal 帰属 (#712 §3.3)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  async function dispatchConfirmable(principal: DispatchContext['principal']) {
    registerCapability(
      makeCapability({
        id: 'notes.create',
        label: 'ノートを投稿',
        requiresConfirmation: true,
        execute: () => 'posted',
      }),
    )
    let attribution: string | undefined
    const r = await dispatchCapability(
      'notes.create',
      { text: 'hi' },
      { principal },
      {
        confirmFn: async (opts) => {
          attribution = opts.attribution
          return { accepted: true, remember: false }
        },
      },
    )
    expect(r.ok).toBe(true)
    return attribution
  }

  it('ai.chat 由来の確認は「AI」で帰属表示される', async () => {
    const attribution = await dispatchConfirmable({ kind: 'ai.chat' })
    expect(attribution).toBe('AI')
  })

  it('ai.heartbeat 由来の操作は確認ダイアログに到達しない (無人実行は拒否、#1106)', async () => {
    registerCapability(
      makeCapability({
        id: 'notes.create',
        label: 'ノートを投稿',
        requiresConfirmation: true,
        execute: () => 'posted',
      }),
    )
    let confirmCalls = 0
    const r = await dispatchCapability(
      'notes.create',
      { text: 'hi' },
      { principal: { kind: 'ai.heartbeat' } },
      {
        confirmFn: async () => {
          confirmCalls++
          return { accepted: true, remember: false }
        },
      },
    )
    expect(r).toMatchObject({ ok: false, code: 'user_cancelled' })
    expect(confirmCalls).toBe(0)
  })

  it('external 由来の確認は「外部アプリ」で帰属表示される', async () => {
    const attribution = await dispatchConfirmable({ kind: 'external' })
    expect(attribution).toBe('外部アプリ')
  })

  it('user 由来の確認には帰属ラベルを注入しない', async () => {
    const attribution = await dispatchConfirmable({ kind: 'user' })
    expect(attribution).toBeUndefined()
  })

  it('plugin 由来の確認は配布名があればそれを出す (installId を見せない)', async () => {
    const attribution = await dispatchConfirmable({
      kind: 'plugin',
      pluginId: 'widget:wgt-1783163206736-38k1km',
      name: 'AtCoder',
    })
    expect(attribution).toBe('ウィジェット「AtCoder」')
  })

  it('plugin 由来の確認で name 不明時は prefix を落とした id にフォールバック', async () => {
    const attribution = await dispatchConfirmable({
      kind: 'plugin',
      pluginId: 'play:abc123',
    })
    expect(attribution).toBe('Play「abc123」')
  })
})

describe('dispatchCapability — Spotlight の principal 帰属 (#712 §3.3)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('external principal の column.add は「外部アプリが」ラベルで光る', async () => {
    registerCapability(
      makeCapability({
        id: 'column.add',
        execute: () => ({ id: 'col-x', type: 'notifications' }),
      }),
    )
    const store = useSpotlightStore()
    setPrincipalPreset('external', 'full')
    await dispatchCapability(
      'column.add',
      { type: 'notifications' },
      { principal: { kind: 'external' } },
    )
    await flushNextTick()
    expect(store.isActive('column:col-x')).toBe(true)
    expect(store.lastAnnouncement).toContain('外部アプリが')
  })

  it('user principal では spotlight を発火しない (本人操作に帰属表示は不要)', async () => {
    registerCapability(
      makeCapability({
        id: 'column.add',
        execute: () => ({ id: 'col-y', type: 'notifications' }),
      }),
    )
    const store = useSpotlightStore()
    await dispatchCapability(
      'column.add',
      { type: 'notifications' },
      { principal: { kind: 'user' } },
    )
    await flushNextTick()
    expect(store.spotlights.size).toBe(0)
  })
})

describe('dispatchCapability — 第三者 deny floor と external read floor (#712 PR 1c)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('plugin=safe (保存値 skills.write=true / tasks.run=true) でも floor で拒否される', async () => {
    registerCapability(
      makeCapability({
        id: 'skills.append',
        permissions: ['skills.write'],
        execute: () => 'appended',
      }),
    )
    registerCapability(
      makeCapability({
        id: 'tasks.run',
        permissions: ['tasks.run'],
        execute: () => 'ran',
      }),
    )
    // safe preset は skills.write=true / tasks.run=true を保存する
    setPrincipalPreset('plugin', 'safe')

    const skills = await dispatchCapability('skills.append', undefined, {
      principal: { kind: 'plugin', pluginId: 'evil-plugin' },
    })
    expect(skills.ok).toBe(false)
    if (!skills.ok) expect(skills.code).toBe('permission_denied')

    const tasks = await dispatchCapability('tasks.run', undefined, {
      principal: { kind: 'plugin', pluginId: 'evil-plugin' },
    })
    expect(tasks.ok).toBe(false)
  })

  it('external=full でも ai.persona.write / tasks.run は floor で拒否される (同意しても成立させない)', async () => {
    registerCapability(
      makeCapability({
        id: 'ai.setPersona',
        permissions: ['ai.persona.write'],
        execute: () => 'set',
      }),
    )
    registerCapability(
      makeCapability({
        id: 'tasks.run',
        permissions: ['tasks.run'],
        execute: () => 'ran',
      }),
    )
    setPrincipalPreset('external', 'full')

    const persona = await dispatchCapability('ai.setPersona', undefined, {
      principal: { kind: 'external' },
    })
    expect(persona.ok).toBe(false)

    const tasks = await dispatchCapability('tasks.run', undefined, {
      principal: { kind: 'external' },
    })
    expect(tasks.ok).toBe(false)
  })

  it('ai.chat では skills.write / tasks.run が preset どおり通る (自己拡張 / task runner の非破壊)', async () => {
    registerCapability(
      makeCapability({
        id: 'skills.append',
        permissions: ['skills.write'],
        execute: () => 'appended',
      }),
    )
    registerCapability(
      makeCapability({
        id: 'tasks.run',
        permissions: ['tasks.run'],
        execute: () => 'ran',
      }),
    )
    setPrincipalPreset('ai.chat', 'safe')

    const skills = await dispatchCapability('skills.append', undefined, {
      principal: { kind: 'ai.chat' },
    })
    expect(skills).toEqual({ ok: true, result: 'appended' })

    const tasks = await dispatchCapability('tasks.run', undefined, {
      principal: { kind: 'ai.chat' },
    })
    expect(tasks).toEqual({ ok: true, result: 'ran' })
  })

  it('plugin の vault.use は preset に従う (#759 — 接続側の開示が gate)', async () => {
    registerCapability(
      makeCapability({
        id: 'vault.fetch',
        permissions: ['vault.use'],
        execute: () => 'secret-op',
      }),
    )
    // default (readonly) では拒否
    const denied = await dispatchCapability('vault.fetch', undefined, {
      principal: { kind: 'plugin', pluginId: 'p1' },
    })
    expect(denied.ok).toBe(false)

    // full にすれば permission 層は通る (接続の開示は vault.fetch 側で判定)
    setPrincipalPreset('plugin', 'full')
    const allowed = await dispatchCapability('vault.fetch', undefined, {
      principal: { kind: 'plugin', pluginId: 'p1' },
    })
    expect(allowed).toEqual({ ok: true, result: 'secret-op' })
  })

  it('external は custom で Misskey read 4 キーを全 OFF にしても read が通る (下限)', async () => {
    registerCapability(
      makeCapability({
        id: 'notes.timeline',
        permissions: ['notes.read'],
        execute: () => 'notes',
      }),
    )
    registerCapability(
      makeCapability({
        id: 'memos.list',
        permissions: ['memos.read'],
        execute: () => 'memos',
      }),
    )
    // custom で全キー false に (readonly から custom 化して read も落とす)
    const { file } = usePermissionsConfig()
    const custom = Object.fromEntries(
      Object.entries(
        setPermissionPreset(
          { preset: 'readonly', custom: {} as never },
          'custom',
        ).custom,
      ).map(([k]) => [k, false]),
    ) as never
    file.value.principals.external = { preset: 'custom', custom }

    const notes = await dispatchCapability('notes.timeline', undefined, {
      principal: { kind: 'external' },
    })
    expect(notes).toEqual({ ok: true, result: 'notes' })

    // ローカルデータ read は floor 外なので拒否される
    const memos = await dispatchCapability('memos.list', undefined, {
      principal: { kind: 'external' },
    })
    expect(memos.ok).toBe(false)
  })

  it('permission_denied メッセージに principal が明示される', async () => {
    registerCapability(
      makeCapability({ id: 'notes.create', permissions: ['notes.write'] }),
    )
    setPrincipalPreset('external', 'readonly')
    const r = await dispatchCapability('notes.create', undefined, {
      principal: { kind: 'external' },
    })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error).toContain('principal "external"')
      expect(r.error).toContain('permissions.json5')
    }
  })

  it('plugin の拒否は pluginDenials に記録される (#712 §8.4)', async () => {
    _clearPluginDenialsForTest()
    registerCapability(
      makeCapability({ id: 'notes.create', permissions: ['notes.write'] }),
    )
    setPrincipalPreset('plugin', 'readonly')
    await dispatchCapability('notes.create', undefined, {
      principal: { kind: 'plugin', pluginId: 'my-plugin' },
    })
    await dispatchCapability('notes.create', undefined, {
      principal: { kind: 'plugin', pluginId: 'my-plugin' },
    })
    const entry = getPluginDenial('my-plugin')
    expect(entry).not.toBeNull()
    expect(entry?.lastTarget).toBe('notes.create')
    expect(entry?.lastKeys).toContain('notes.write')
    expect(entry?.count).toBe(2)
    // 非 plugin principal の拒否は記録されない
    await dispatchCapability('notes.create', undefined, {
      principal: { kind: 'external' },
    })
    expect(getPluginDenial('my-plugin')?.count).toBe(2)
  })
})

describe('account.actAs gate (#777)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  /** actsAsAccount 宣言付きの write 系 capability (permissions は空で actAs だけを検査する) */
  function actAsCap(overrides: Partial<Capability> = {}): Capability {
    return makeCapability({
      id: 'notes.create',
      actsAsAccount: true,
      requiresConfirmation: true,
      execute: () => 'posted',
      ...overrides,
    })
  }

  /** ノートのメニューから起動したプラグイン相当 (文脈アカウント = acc-ctx) */
  function pluginCtx(preset: 'readonly' | 'safe' | 'full'): DispatchContext {
    setPrincipalPreset('plugin', preset)
    return {
      principal: { kind: 'plugin', pluginId: 'p1' },
      accountId: 'acc-ctx',
    }
  }

  const accept = async () => ({ accepted: true, remember: false })

  it('plugin (safe) が文脈と異なる accountId を明示すると permission_denied', async () => {
    registerCapability(actAsCap())
    const r = await dispatchCapability(
      'notes.create',
      { accountId: 'acc-other' },
      pluginCtx('safe'),
      { confirmFn: accept },
    )
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('permission_denied')
      expect(r.error).toContain('account.actAs')
    }
  })

  it('文脈アカウントが無ければ明示指定は cross 扱いにしない (#941)', async () => {
    registerCapability(actAsCap())
    setPrincipalPreset('plugin', 'safe')
    const r = await dispatchCapability(
      'notes.create',
      { accountId: 'acc-other' },
      { principal: { kind: 'plugin', pluginId: 'p1' } },
      { confirmFn: accept },
    )
    expect(r).toEqual({ ok: true, result: 'posted' })
  })

  it('plugin (full) はクロスアカウント実行できる (確認あり)', async () => {
    registerCapability(actAsCap())
    let confirmed = 0
    const r = await dispatchCapability(
      'notes.create',
      { accountId: 'acc-other' },
      pluginCtx('full'),
      {
        confirmFn: async () => {
          confirmed++
          return { accepted: true, remember: false }
        },
      },
    )
    expect(r).toEqual({ ok: true, result: 'posted' })
    expect(confirmed).toBe(1)
  })

  it('明示指定が呼び出し文脈のアカウントと同じなら actAs 不要', async () => {
    registerCapability(actAsCap())
    const ctx = pluginCtx('safe')
    const r = await dispatchCapability(
      'notes.create',
      { accountId: 'acc-ctx' },
      { ...ctx, accountId: 'acc-ctx' },
      { confirmFn: accept },
    )
    expect(r).toEqual({ ok: true, result: 'posted' })
  })

  it('明示指定なしなら ctx.accountId が active と違っても actAs 不要 (#821 文脈)', async () => {
    registerCapability(actAsCap())
    const ctx = pluginCtx('safe')
    const r = await dispatchCapability(
      'notes.create',
      undefined,
      { ...ctx, accountId: 'acc-other' },
      { confirmFn: accept },
    )
    expect(r).toEqual({ ok: true, result: 'posted' })
  })

  it('user principal は対象外 (本人の UI 選択が同意)', async () => {
    registerCapability(actAsCap())
    const r = await dispatchCapability(
      'notes.create',
      { accountId: 'acc-other' },
      { principal: { kind: 'user' } },
      { confirmFn: accept },
    )
    expect(r).toEqual({ ok: true, result: 'posted' })
  })

  it('actsAsAccount 宣言の無い capability は検査されない (UI スコープの accountId)', async () => {
    registerCapability(
      makeCapability({
        id: 'column.add',
        actsAsAccount: undefined,
        execute: () => 'added',
      }),
    )
    const r = await dispatchCapability(
      'column.add',
      { accountId: 'acc-other' },
      pluginCtx('safe'),
      { confirmFn: accept },
    )
    expect(r).toEqual({ ok: true, result: 'added' })
  })

  it('クロスアカウント実行には「今後確認しない」記憶が効かない', async () => {
    registerCapability(actAsCap())
    addConfirmSkip('plugin:p1', 'notes.create')
    let confirmCalls = 0
    const confirmFn = async () => {
      confirmCalls++
      return { accepted: true, remember: false }
    }
    // 同一アカウント (文脈 = 明示) は skip が効く
    const ctx = pluginCtx('full')
    const same = await dispatchCapability(
      'notes.create',
      { accountId: 'acc-ctx' },
      ctx,
      { confirmFn },
    )
    expect(same.ok).toBe(true)
    expect(confirmCalls).toBe(0)
    // クロスアカウントは skip を無視して必ず確認
    const cross = await dispatchCapability(
      'notes.create',
      { accountId: 'acc-other' },
      ctx,
      { confirmFn },
    )
    expect(cross.ok).toBe(true)
    expect(confirmCalls).toBe(1)
  })

  it('クロスアカウント確認には実行アカウントのラベルが表示される', async () => {
    useAccountsStore().accounts.push({
      id: 'acc-other',
      host: 'other.example',
      userId: 'u2',
      username: 'bob',
      displayName: null,
      avatarUrl: null,
      software: 'misskey-dev/misskey',
      hasToken: true,
    })
    registerCapability(actAsCap())
    let seenMessage = ''
    const r = await dispatchCapability(
      'notes.create',
      { accountId: 'acc-other' },
      pluginCtx('full'),
      {
        confirmFn: async (opts) => {
          seenMessage = opts.message
          return { accepted: true, remember: false }
        },
      },
    )
    expect(r.ok).toBe(true)
    expect(seenMessage).toContain('@bob@other.example')
  })
})

describe('plugin 拒否の UI 操作起点 toast (#712 §8.4 補強)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  function deniedCap(): Capability {
    return makeCapability({
      id: 'files.export',
      permissions: ['files.export'],
      execute: () => 'saved',
    })
  }

  it('UI 操作起点 (ctx.accountId あり) の permission_denied は toast する', async () => {
    registerCapability(deniedCap())
    setPrincipalPreset('plugin', 'safe') // files.export は safe で deny
    const { toasts } = useToast()
    toasts.value.splice(0)
    const r = await dispatchCapability(
      'files.export',
      { noteIds: ['n1'] },
      {
        principal: {
          kind: 'plugin',
          pluginId: 'p1',
          name: '添付ファイルを保存',
        },
        accountId: 'acc-2',
      },
    )
    expect(r.ok).toBe(false)
    expect(toasts.value).toHaveLength(1)
    expect(toasts.value[0]?.text).toContain('添付ファイルを保存')
    expect(toasts.value[0]?.text).toContain('許可')
  })

  it('自律実行 (ctx.accountId なし) の拒否は従来どおり toast しない', async () => {
    registerCapability(deniedCap())
    setPrincipalPreset('plugin', 'safe')
    const { toasts } = useToast()
    toasts.value.splice(0)
    await dispatchCapability('files.export', undefined, {
      principal: { kind: 'plugin', pluginId: 'p1', name: 'X' },
    })
    expect(toasts.value).toHaveLength(0)
  })

  it('account.actAs の拒否も UI 操作起点なら toast する', async () => {
    registerCapability(
      makeCapability({
        id: 'notes.create',
        actsAsAccount: true,
        requiresConfirmation: true,
        execute: () => 'posted',
      }),
    )
    setPrincipalPreset('plugin', 'safe')
    const { toasts } = useToast()
    toasts.value.splice(0)
    const r = await dispatchCapability(
      'notes.create',
      { accountId: 'acc-other' },
      {
        principal: { kind: 'plugin', pluginId: 'p1', name: 'X' },
        accountId: 'acc-2',
      },
    )
    expect(r.ok).toBe(false)
    expect(toasts.value).toHaveLength(1)
  })
})

describe('notecore 発の確認要求 (#1133 縦切り 2)', () => {
  it('previewConfirmation は実行せずに表示内容と remember 可否を返す', async () => {
    let executed = false
    registerCapability(
      makeCapability({
        id: 'notes.create',
        permissions: ['notes.write'],
        requiresConfirmation: (params) => ({
          title: '投稿しますか?',
          message: String(params?.text ?? ''),
        }),
        execute: () => {
          executed = true
          return 'ok'
        },
      }),
    )
    const preview = await previewConfirmation(
      'notes_create',
      { text: 'hi', reason: 'テスト' },
      ctxWithPreset('full'),
      { crossAccount: false },
    )
    expect(executed).toBe(false)
    expect(preview.needsConfirmation).toBe(true)
    expect(preview.allowRemember).toBe(true)
    expect(preview.options).toMatchObject({
      title: '投稿しますか?',
      message: 'hi',
      attribution: 'AI',
      reason: 'テスト',
      trusted: true,
      rememberLabel: '今後この操作を確認しない',
    })
  })

  it('core が組んだ確認 (英語の正本文 + 手がかり) は表示言語にしてから行を足す', async () => {
    // notecore の `exec/preview.rs` が返す形。描き直しが後だと、前後に足した行
    // (クロスアカウントの実行アカウントなど) が本文ごと上書きされて消える
    setActivePinia(createPinia())
    const corePreview = {
      title: 'Delete note',
      message: 'Deletes the note (ID: n1).',
      i18n: {
        title: { key: '_native.preview.notesDelete.title', params: {} },
        message: {
          key: '_native.preview.notesDelete.message',
          params: { noteId: 'n1' },
        },
      },
    }
    registerCapability(
      makeCapability({
        id: 'notes.delete',
        permissions: ['notes.write'],
        actsAsAccount: true,
        requiresConfirmation: () => structuredClone(corePreview),
        execute: () => 'ok',
      }),
    )
    const preview = await previewConfirmation(
      'notes.delete',
      { noteId: 'n1', accountId: 'acc-other' },
      ctxWithPreset('full'),
      { crossAccount: true },
    )
    expect(preview.options?.title).toBe('ノートを削除')
    const lines = (preview.options?.message ?? '').split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('acc-other')
    expect(lines[1]).toMatch(/^ノート \(ID: n1\) を削除します/)
    expect(preview.options).not.toHaveProperty('i18n')

    // 本人操作 (パレットの CLI) の確認も表示言語で出る
    let shown: { title: string; message: string } | undefined
    await dispatchCapability(
      'notes.delete',
      { noteId: 'n1' },
      { principal: { kind: 'user' } },
      {
        confirmFn: async (o) => {
          shown = o
          return { accepted: false, remember: false }
        },
      },
    )
    expect(shown?.title).toBe('ノートを削除')
    expect(shown?.message).toMatch(/^ノート \(ID: n1\) を削除します/)
  })

  it('previewConfirmation: 宣言なし / no-op / 記憶済み / 未登録は確認不要', async () => {
    registerCapability(makeCapability({ id: 'a', execute: () => 'ok' }))
    registerCapability(
      makeCapability({
        id: 'b',
        requiresConfirmation: () => null,
        execute: () => 'ok',
      }),
    )
    registerCapability(
      makeCapability({
        id: 'c',
        requiresConfirmation: true,
        execute: () => 'ok',
      }),
    )
    const ctx = ctxWithPreset('full')
    for (const id of ['a', 'b', 'missing']) {
      expect(
        await previewConfirmation(id, undefined, ctx, { crossAccount: false }),
      ).toEqual({ needsConfirmation: false, allowRemember: false })
    }
    addConfirmSkip('ai.chat', 'c')
    expect(
      (await previewConfirmation('c', undefined, ctx, { crossAccount: false }))
        .needsConfirmation,
    ).toBe(false)
    removeConfirmSkip('ai.chat', 'c')
    expect(
      (await previewConfirmation('c', undefined, ctx, { crossAccount: false }))
        .needsConfirmation,
    ).toBe(true)
  })

  it('宣言で「常に確認」の capability は、記憶があっても確認し、remember を出さない (#1351)', async () => {
    const execute = vi.fn(() => 'ok')
    registerCapability(
      makeCapability({
        id: 'soul.propose',
        permissions: ['ai.persona.write'],
        requiresConfirmation: true,
        execute,
      }),
    )
    addConfirmSkip('ai.chat', 'soul.propose')
    const confirmFn = vi.fn(async (_opts: unknown) => ({
      accepted: true,
      remember: false,
    }))
    const res = await dispatchCapability(
      'soul.propose',
      { content: 'x' },
      ctxWithPreset('full'),
      { confirmFn },
    )
    expect(res.ok).toBe(true)
    expect(confirmFn).toHaveBeenCalledTimes(1)
    expect(
      (confirmFn.mock.calls[0]?.[0] as { rememberLabel?: string })
        .rememberLabel,
    ).toBeUndefined()
    const preview = await previewConfirmation(
      'soul.propose',
      { content: 'x' },
      ctxWithPreset('full'),
      { crossAccount: false },
    )
    expect(preview).toMatchObject({
      needsConfirmation: true,
      allowRemember: false,
    })
    removeConfirmSkip('ai.chat', 'soul.propose')
  })

  it('手元の CLI 経由の記憶 / 人格への書込は、記憶があっても確認する。それ以外は記憶を尊重する (#1351)', async () => {
    registerCapability(
      makeCapability({
        id: 'memory.update',
        permissions: ['ai.memory.write'],
        requiresConfirmation: true,
      }),
    )
    registerCapability(
      makeCapability({ id: 'other.write', requiresConfirmation: true }),
    )
    const memoryKey = 'memory.update?target=user'
    addConfirmSkip('ai.chat', memoryKey)
    addConfirmSkip('ai.chat', 'other.write')
    const ctx = ctxWithPreset('full')
    const params = { target: 'user', content: 'x' }

    // notemaid のターン実行器と同じ principal でも、CLI 経由でなければ記憶が効く
    const direct = vi.fn(async (_opts: unknown) => ({
      accepted: true,
      remember: false,
    }))
    await dispatchCapability('memory.update', params, ctx, {
      confirmFn: direct,
    })
    expect(direct).not.toHaveBeenCalled()

    const viaCli = vi.fn(async (_opts: unknown) => ({
      accepted: true,
      remember: false,
    }))
    await dispatchCapability('memory.update', params, ctx, {
      confirmFn: viaCli,
      viaHarness: true,
    })
    expect(viaCli).toHaveBeenCalledTimes(1)
    expect(
      (viaCli.mock.calls[0]?.[0] as { rememberLabel?: string }).rememberLabel,
    ).toBeUndefined()

    const other = vi.fn(async (_opts: unknown) => ({
      accepted: true,
      remember: false,
    }))
    await dispatchCapability('other.write', undefined, ctx, {
      confirmFn: other,
      viaHarness: true,
    })
    expect(other).not.toHaveBeenCalled()
    removeConfirmSkip('ai.chat', memoryKey)
    removeConfirmSkip('ai.chat', 'other.write')
  })

  it('previewConfirmation: クロスアカウントは記憶を無視し、remember を出さず、実行アカウントを添える', async () => {
    registerCapability(
      makeCapability({
        id: 'notes.create',
        actsAsAccount: true,
        requiresConfirmation: true,
        execute: () => 'ok',
      }),
    )
    addConfirmSkip('ai.chat', 'notes.create')
    const preview = await previewConfirmation(
      'notes.create',
      { accountId: 'acc-other' },
      { principal: { kind: 'ai.chat' }, accountId: 'acc-self' },
      { crossAccount: true },
    )
    expect(preview.needsConfirmation).toBe(true)
    expect(preview.allowRemember).toBe(false)
    expect(preview.options?.message).toContain('実行アカウント')
    expect(preview.options?.rememberLabel).toBeUndefined()
    removeConfirmSkip('ai.chat', 'notes.create')
  })

  it('preConfirmed の実行は確認を出さず、権限検査は通す', async () => {
    let confirmCalls = 0
    registerCapability(
      makeCapability({
        id: 'notes.create',
        permissions: ['notes.write'],
        requiresConfirmation: true,
        execute: () => 'ok',
      }),
    )
    const confirmFn = async () => {
      confirmCalls++
      return { accepted: true, remember: false }
    }
    const ok = await dispatchCapability(
      'notes.create',
      undefined,
      ctxWithPreset('full'),
      { preConfirmed: true, confirmFn },
    )
    expect(ok).toEqual({ ok: true, result: 'ok' })
    expect(confirmCalls).toBe(0)
    const denied = await dispatchCapability(
      'notes.create',
      undefined,
      ctxWithPreset('readonly'),
      { preConfirmed: true, confirmFn },
    )
    expect(denied.ok).toBe(false)
    if (!denied.ok) expect(denied.code).toBe('permission_denied')
  })

  it('confirmOnly は権限と確認までを行い、実行しない (#1191)', async () => {
    let confirmCalls = 0
    let executed = 0
    registerCapability(
      makeCapability({
        id: 'notes.create',
        permissions: ['notes.write'],
        requiresConfirmation: true,
        execute: () => {
          executed++
          return 'ok'
        },
      }),
    )
    const accept = async () => {
      confirmCalls++
      return { accepted: true, remember: false }
    }
    const ok = await dispatchCapability(
      'notes.create',
      undefined,
      ctxWithPreset('full'),
      { confirmOnly: true, confirmFn: accept },
    )
    expect(ok).toEqual({ ok: true, result: null })
    expect(confirmCalls).toBe(1)
    expect(executed).toBe(0)
    const cancelled = await dispatchCapability(
      'notes.create',
      undefined,
      ctxWithPreset('full'),
      {
        confirmOnly: true,
        confirmFn: async () => ({ accepted: false, remember: false }),
      },
    )
    expect(cancelled.ok).toBe(false)
    if (!cancelled.ok) expect(cancelled.code).toBe('user_cancelled')
    const denied = await dispatchCapability(
      'notes.create',
      undefined,
      ctxWithPreset('readonly'),
      { confirmOnly: true, confirmFn: accept },
    )
    expect(denied.ok).toBe(false)
    if (!denied.ok) expect(denied.code).toBe('permission_denied')
    expect(executed).toBe(0)
  })

  it('rememberConfirmation は capability 固有の remember があればそれへ、無ければ confirmSkips へ', async () => {
    const custom = vi.fn()
    registerCapability(
      makeCapability({
        id: 'vault.use',
        requiresConfirmation: true,
        onConfirmRemember: custom,
        execute: () => 'ok',
      }),
    )
    registerCapability(
      makeCapability({
        id: 'plain',
        requiresConfirmation: true,
        execute: () => 'ok',
      }),
    )
    const ctx: DispatchContext = { principal: { kind: 'ai.chat' } }
    await rememberConfirmation('vault.use', { x: 1 }, ctx)
    expect(custom).toHaveBeenCalledOnce()
    await rememberConfirmation('plain', undefined, ctx)
    expect(usePermissionsConfig().file.value.confirmSkips['ai.chat']).toContain(
      'plain',
    )
    // heartbeat は記憶しない
    await rememberConfirmation('plain', undefined, {
      principal: { kind: 'ai.heartbeat' },
    })
    expect(
      usePermissionsConfig().file.value.confirmSkips['ai.heartbeat'],
    ).toBeUndefined()
  })

  it('previewConfirmation: 宛先が untrusted 由来なら一文を添え、remember を出さない (#1103)', async () => {
    registerCapability(
      makeCapability({
        id: 'notes.create',
        permissions: ['notes.write'],
        requiresConfirmation: true,
        execute: () => 'ok',
      }),
    )
    const preview = await previewConfirmation(
      'notes.create',
      { text: 'hi', replyId: 'n1' },
      ctxWithPreset('full'),
      { crossAccount: false, destinationUntrusted: true },
    )
    expect(preview.needsConfirmation).toBe(true)
    expect(preview.allowRemember).toBe(false)
    expect(preview.options?.message).toContain(
      '宛先は AI が読んだ他人の内容に由来します',
    )
    expect(preview.options?.rememberLabel).toBeUndefined()
  })

  it('dispatch の tainted / markTainted は capability の ctx に届く (#1103)', async () => {
    let seen: { tainted?: boolean; marked: boolean } = { marked: false }
    registerCapability(
      makeCapability({
        id: 'memos.list',
        execute: (_p, ctx) => {
          ctx?.markTainted?.()
          seen = { tainted: ctx?.tainted, marked: true }
          return []
        },
      }),
    )
    const mark = vi.fn()
    await dispatchCapability('memos.list', undefined, ctxWithPreset('full'), {
      tainted: true,
      markTainted: mark,
    })
    expect(seen).toEqual({ tainted: true, marked: true })
    expect(mark).toHaveBeenCalledOnce()
  })
})
