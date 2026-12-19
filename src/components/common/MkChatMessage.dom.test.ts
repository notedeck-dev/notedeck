import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from 'vue'
import type { ChatMessage } from '@/adapters/types'
import MkChatMessage from './MkChatMessage.vue'

let app: App | null = null
let container: HTMLElement | null = null
let pinia: ReturnType<typeof createPinia>

function mountMessage(message: ChatMessage) {
  container = document.createElement('div')
  document.body.appendChild(container)
  app = createApp(MkChatMessage, { message, serverHost: 'example.com' })
  app.use(pinia)
  app.mount(container)
}

function message(...reactions: string[]): ChatMessage {
  return {
    id: 'm1',
    _accountId: 'a1',
    createdAt: '2026-12-19T00:00:00.000Z',
    fromUserId: 'u1',
    toUserId: 'u2',
    reactions: reactions.map((reaction, i) => ({
      user: { id: `r${i}`, username: `user${i}` },
      reaction,
    })),
  }
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
})

afterEach(() => {
  app?.unmount()
  container?.remove()
  app = null
  container = null
})

describe('MkChatMessage のリアクション', () => {
  it('Unicode 絵文字は Twemoji の画像で描画する (#1481)', () => {
    mountMessage(message('❤'))
    const img = container?.querySelector('button img.twemoji')
    expect(img?.getAttribute('src')).toContain('2764.svg')
  })

  it('同じ絵文字でも 1 人ぶんずつ別のピルで並べる (本家と同じ)', () => {
    mountMessage(message('❤', '❤'))
    expect(container?.querySelectorAll('button img.twemoji')).toHaveLength(2)
  })
})
