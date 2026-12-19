import { commands } from '@/utils/tauriInvoke'
import type {
  ChatApi,
  ChatAvailability,
  ChatMessage,
  ChatRoomDetail,
  ChatRoomInvitation,
  ChatRoomMembership,
  PaginationOptions,
} from '../../types'
import { type MisskeyApiContext, unwrapAny } from './context'

export function createChatApi(ctx: MisskeyApiContext): ChatApi {
  return {
    async createChatMessage(params: {
      userId?: string | null
      roomId?: string | null
      text?: string | null
      fileId?: string | null
    }): Promise<ChatMessage> {
      ctx.requireAuth()
      return unwrapAny(
        await commands.apiCreateChatMessage(
          ctx.accountId,
          params.userId ?? null,
          params.roomId ?? null,
          params.text ?? null,
          params.fileId ?? null,
        ),
      )
    },

    async deleteChatMessage(messageId: string): Promise<void> {
      ctx.requireAuth()
      unwrapAny(await commands.apiDeleteChatMessage(ctx.accountId, messageId))
    },

    async reactChatMessage(messageId: string, reaction: string): Promise<void> {
      ctx.requireAuth()
      unwrapAny(
        await commands.apiReactChatMessage(ctx.accountId, messageId, reaction),
      )
    },

    async unreactChatMessage(
      messageId: string,
      reaction: string,
    ): Promise<void> {
      ctx.requireAuth()
      unwrapAny(
        await commands.apiUnreactChatMessage(
          ctx.accountId,
          messageId,
          reaction,
        ),
      )
    },

    async getCachedChatHistory(limit?: number): Promise<ChatMessage[]> {
      return unwrapAny(
        await commands.apiGetCachedChatHistory(ctx.accountId, limit ?? null),
      )
    },

    async getCachedChatThreadMessages(
      threadId: string,
      options: { untilId?: string | null; limit?: number | null } = {},
    ): Promise<ChatMessage[]> {
      return unwrapAny(
        await commands.apiGetCachedChatThreadMessages(
          ctx.accountId,
          threadId,
          options.untilId ?? null,
          options.limit ?? null,
        ),
      )
    },

    async getChatHistory(
      limit?: number,
      cache?: boolean | null,
    ): Promise<ChatMessage[]> {
      return unwrapAny(
        await commands.apiGetChatHistory(
          ctx.accountId,
          limit ?? 100,
          null,
          cache ?? null,
        ),
      )
    },

    async getChatRoomHistory(
      limit?: number,
      cache?: boolean | null,
    ): Promise<ChatMessage[]> {
      return unwrapAny(
        await commands.apiGetChatHistory(
          ctx.accountId,
          limit ?? 100,
          true,
          cache ?? null,
        ),
      )
    },

    async getChatUserMessages(
      userId: string,
      options: PaginationOptions & { cache?: boolean | null } = {},
    ): Promise<ChatMessage[]> {
      return unwrapAny(
        await commands.apiGetChatUserMessages(
          ctx.accountId,
          userId,
          options.limit ?? 30,
          options.sinceId ?? null,
          options.untilId ?? null,
          options.cache ?? null,
        ),
      )
    },

    async getChatRoomMessages(
      roomId: string,
      options: PaginationOptions & { cache?: boolean | null } = {},
    ): Promise<ChatMessage[]> {
      return unwrapAny(
        await commands.apiGetChatRoomMessages(
          ctx.accountId,
          roomId,
          options.limit ?? 30,
          options.sinceId ?? null,
          options.untilId ?? null,
          options.cache ?? null,
        ),
      )
    },

    async getChatRoom(roomId: string): Promise<ChatRoomDetail> {
      ctx.requireAuth()
      return unwrapAny(await commands.apiGetChatRoom(ctx.accountId, roomId))
    },

    async getChatRoomMembers(roomId: string): Promise<ChatRoomMembership[]> {
      ctx.requireAuth()
      return unwrapAny(
        await commands.apiGetChatRoomMembers(ctx.accountId, roomId, null),
      )
    },

    async getChatRoomInvitationsOutbox(
      roomId: string,
    ): Promise<ChatRoomInvitation[]> {
      ctx.requireAuth()
      return unwrapAny(
        await commands.apiGetChatRoomInvitationsOutbox(
          ctx.accountId,
          roomId,
          null,
        ),
      )
    },

    async getChatRoomInvitationsInbox(): Promise<ChatRoomInvitation[]> {
      ctx.requireAuth()
      return unwrapAny(
        await commands.apiGetChatRoomInvitationsInbox(ctx.accountId, null),
      )
    },

    async searchChatMessages(
      query: string,
      scope: { userId?: string | null; roomId?: string | null } = {},
    ): Promise<ChatMessage[]> {
      ctx.requireAuth()
      return unwrapAny(
        await commands.apiSearchChatMessages(
          ctx.accountId,
          query,
          null,
          scope.userId ?? null,
          scope.roomId ?? null,
        ),
      )
    },

    async getChatAvailability(): Promise<ChatAvailability | null> {
      ctx.requireAuth()
      const value = unwrapAny(
        await commands.apiGetChatAvailability(ctx.accountId),
      )
      return value === 'available' ||
        value === 'readonly' ||
        value === 'unavailable'
        ? value
        : null
    },

    async getChatRoomsJoining(): Promise<ChatRoomMembership[]> {
      ctx.requireAuth()
      return unwrapAny(
        await commands.apiGetChatRoomsJoining(ctx.accountId, null),
      )
    },

    async getChatRoomsOwned(): Promise<ChatRoomDetail[]> {
      ctx.requireAuth()
      return unwrapAny(await commands.apiGetChatRoomsOwned(ctx.accountId, null))
    },

    async createChatRoom(name: string): Promise<ChatRoomDetail> {
      ctx.requireAuth()
      return unwrapAny(await commands.apiCreateChatRoom(ctx.accountId, name))
    },

    async inviteToChatRoom(roomId: string, userId: string): Promise<void> {
      ctx.requireAuth()
      unwrapAny(
        await commands.apiInviteToChatRoom(ctx.accountId, roomId, userId),
      )
    },

    async ignoreChatRoomInvitation(roomId: string): Promise<void> {
      ctx.requireAuth()
      unwrapAny(
        await commands.apiIgnoreChatRoomInvitation(ctx.accountId, roomId),
      )
    },

    async joinChatRoom(roomId: string): Promise<void> {
      ctx.requireAuth()
      unwrapAny(await commands.apiJoinChatRoom(ctx.accountId, roomId))
    },

    async leaveChatRoom(roomId: string): Promise<void> {
      ctx.requireAuth()
      unwrapAny(await commands.apiLeaveChatRoom(ctx.accountId, roomId))
    },

    async updateChatRoom(
      roomId: string,
      params: { name: string; description: string },
    ): Promise<void> {
      ctx.requireAuth()
      unwrapAny(
        await commands.apiUpdateChatRoom(
          ctx.accountId,
          roomId,
          params.name,
          params.description,
        ),
      )
    },

    async deleteChatRoom(roomId: string): Promise<void> {
      ctx.requireAuth()
      unwrapAny(await commands.apiDeleteChatRoom(ctx.accountId, roomId))
    },

    async muteChatRoom(roomId: string, mute: boolean): Promise<void> {
      ctx.requireAuth()
      unwrapAny(await commands.apiMuteChatRoom(ctx.accountId, roomId, mute))
    },
  }
}
