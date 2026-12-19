/**
 * Misskey 系フォークの識別子。owner/repo 形式で一意に特定する。
 * nodeinfo の software.name から resolveSoftware() で解決されるが、
 * "misskey" と名乗りつつ独自改変しているフォークは自動検出できないため、
 * デフォルトは 'misskey-dev/misskey' にフォールバックする。
 *
 * 未対応のフォーク (#853) も識別だけはして、UI で「未対応」と名指しできる
 * ようにする。対応可否は registry.ts の isSupportedSoftware() が持つ。
 *
 * 新しいフォークを追加する場合:
 * 1. ここにリテラルを追加
 * 2. registry.ts の FORKS テーブルに検出ルールと表示名を追加
 * 3. server.ts の detectFeatures() にフォーク固有の capability を設定
 */
export type ServerSoftware =
  | 'misskey-dev/misskey'
  // Misskey を名乗り続けるフォーク
  | 'misskeyio/misskey'
  | 'yamisskey-dev/yamisskey'
  | 'lqvp/misskey-tempura'
  | 'hanamisskey/misskey'
  // 名前が Misskey から乖離したフォーク。識別のみで未対応 (STRATEGY.md)
  | 'iceshrimp/iceshrimp'
  | 'kokonect-link/cherrypick'
  | 'sharkey/sharkey'
  | 'unknown'

export interface ServerInfo {
  host: string
  software: ServerSoftware
  version: string
  features: ServerFeatures
  iconUrl?: string
  themeColor?: string | null
  /** Misskey /api/meta から取得するカスタム画像 URL（サーバーごとに異なる） */
  infoImageUrl?: string
  notFoundImageUrl?: string
  serverErrorImageUrl?: string
}

export interface ServerFeatures {
  mastodonApi: boolean
  reactions: boolean
  customEmoji: boolean
  drive: boolean
  channels: boolean
  antennas: boolean
  quotes: boolean
  groupedNotifications: boolean
  /** リモート絵文字 (`:name@host:`) でリアクションできるか (#630) */
  remoteEmojiReactions: boolean
  /** 公開範囲「プライベート」(ダイレクト + 宛先なし) を投稿フォームで選べるか (yamisskey、#1265) */
  privateNote: boolean
  [key: string]: boolean
}

export type NoteVisibility = 'public' | 'home' | 'followers' | 'specified'
/**
 * 投稿時に送れる公開範囲。受信側 (`NoteVisibility`) との差は tempura のセミパブリック
 * `public_non_ltl` で、応答では `public` + `dontShowOnLtl` に書き換わって返る (#936)
 */
export type PostVisibility = NoteVisibility | 'public_non_ltl'
/**
 * 投稿フォームの選択値。`private` は yamisskey の「プライベート」で、送信時に
 * `specified` + ローカルのみへ落とす (公開範囲の値ではない、#1265)
 */
export type FormVisibility = PostVisibility | 'private'

/** Standard timeline types. Custom forks may add more (e.g., 'bubble', 'recommended'). */
export type TimelineType =
  | 'home'
  | 'local'
  | 'social'
  | 'global'
  | (string & {})

export interface TimelineFilter {
  withRenotes?: boolean
  withReplies?: boolean
  withFiles?: boolean
  withBots?: boolean
  withSensitive?: boolean
}

/** Standard Misskey filter keys per timeline type */
export const TIMELINE_FILTER_KEYS: Record<
  TimelineType,
  (keyof TimelineFilter)[]
> = {
  home: ['withRenotes', 'withFiles'],
  local: ['withRenotes', 'withReplies', 'withFiles'],
  social: ['withRenotes', 'withReplies', 'withFiles'],
  global: ['withRenotes', 'withFiles'],
}

/** Fork-specific extra filter keys (merged with standard keys) */
export const FORK_EXTRA_FILTERS: Partial<
  Record<ServerSoftware, (keyof TimelineFilter)[]>
> = {}

export interface TimelineOptions {
  limit?: number
  sinceId?: string
  untilId?: string
  filters?: TimelineFilter
  listId?: string
}

export interface PaginationOptions {
  limit?: number
  sinceId?: string
  untilId?: string
}

export interface UserNotesOptions extends PaginationOptions {
  withReplies?: boolean
  withFiles?: boolean
  withChannelNotes?: boolean
}

export interface SearchOptions {
  limit?: number
  sinceId?: string
  untilId?: string
  sinceDate?: number
  untilDate?: number
  /** 指定ユーザーのノートのみに絞る (notes/search の userId) */
  userId?: string
  /** 検索範囲のサーバー (notes/search の host。`.` = ローカルのみ、未指定 = 全体) */
  host?: string
}

// `UserList` は specta 経由で Rust 側から自動生成される正規化型 (notecli の
// notecli::models::UserList)。重複定義を避けるため bindings から re-export。
import type { UserList } from '@/bindings'
import type { MutedUser } from '@/services/muteExpiry'

export type { UserList }

// `Antenna` は specta 経由で Rust 側から自動生成される正規化型 (notecli の
// notecli::models::Antenna)。src/users/keywords 等の full entity を扱うため
// bindings から re-export する。
import type { Antenna } from '@/bindings'

export type { Antenna }

// `Clip` は specta 経由で Rust 側から自動生成される正規化型 (notecli の
// notecli::models::Clip)。重複定義を避けるため bindings から re-export。
import type { Clip } from '@/bindings'

export type { Clip }

export interface CreateAntennaParams {
  name: string
  src?: string
  keywords?: string[][]
  excludeKeywords?: string[][]
  users?: string[]
  caseSensitive?: boolean
  withReplies?: boolean
  withFile?: boolean
}

export interface Channel {
  id: string
  name: string
  color?: string | null
}

export interface ServerAd {
  id: string
  url: string
  imageUrl: string
  ratio: number
  place: string
  memo: string
  dayOfWeek: number
  startsAt: string | null
  expiresAt: string | null
}

export interface ChatMessageReaction {
  user?: {
    id: string
    name?: string
    username: string
    host?: string
    avatarUrl?: string
  } | null
  reaction: string
}

export interface ChatMessage {
  id: string
  /** 取得元アカウント (#1270)。ストアのキーは (accountId, id) の `VariantKey` */
  _accountId: string
  createdAt: string
  fromUserId: string
  fromUser?: ChatUser
  toUserId?: string
  toUser?: ChatUser
  toRoomId?: string
  toRoom?: ChatRoom
  text?: string
  fileId?: string
  file?: NormalizedDriveFile
  isRead?: boolean
  reactions?: ChatMessageReaction[]
}

export interface ChatUser {
  id: string
  name?: string
  username: string
  host?: string
  avatarUrl?: string
  isCat?: boolean
  avatarDecorations?: AvatarDecoration[]
  emojis?: Record<string, string>
}

export interface ChatRoom {
  id: string
  name?: string
  description?: string
}

export interface NormalizedNote {
  id: string
  _accountId: string
  _serverHost: string
  /**
   * 同一性キー (正規化 AP object id)。複数サーバーで観測した同じノートを束ねる
   * ためのキーで、導出は notecli 側の 1 か所 (#1058)。TS では組み立てない。
   * Rust 側は serde default 付き非 Option なので JSON に常に存在する (localOnly と同じ扱い)
   */
  _identity: string
  /** identity の host == 取得元サーバー (このビューが origin か)。比較は Rust 側 */
  _isOrigin: boolean
  /** 整合検査: リモート投稿者の host と identity の host が一致するか。不一致なら束ねない */
  _identityTrusted: boolean
  /**
   * お気に入り一覧の行だけが持つお気に入り ID。お気に入りのページング (untilId) は
   * ノート ID ではなくこの ID で進む (本家は NoteFavorite の id で解く)
   */
  _favoriteId?: string
  /** サーバーが本文を隠した状態 (packed の isHidden)。ミュート由来の非表示とは別概念 */
  contentHidden: boolean
  createdAt: string
  text: string | null
  cw: string | null
  user: NormalizedUser
  visibility: NoteVisibility
  emojis: Record<string, string>
  reactionEmojis: Record<string, string>
  reactions: Record<string, number>
  myReaction?: string | null
  renoteCount: number
  repliesCount: number
  files: NormalizedDriveFile[]
  poll?: NormalizedPoll
  replyId?: string | null
  renoteId?: string | null
  channelId?: string | null
  channel?: Channel | null
  reactionAcceptance?: string | null
  uri?: string
  url?: string
  updatedAt?: string
  /**
   * Rust 側 NormalizedNote は `local_only: bool` (serde default 付き非 Option)
   * のため JSON に常に存在する。optional にすると `?? null` 経由で null に
   * 化けて Rust 面 (常に bool) と食い違う (#783 レビュー修正 2)
   */
  localOnly: boolean
  /** tempura のセミパブリック (public だが LTL に載らない)。本家では常に false (#936) */
  dontShowOnLtl?: boolean
  visibleUserIds?: string[]
  isFavorited?: boolean
  /** Fork-specific mode flags (e.g., isNoteInYamiMode) */
  modeFlags?: Record<string, boolean>
  reply?: NormalizedNote
  renote?: NormalizedNote
}

export interface AvatarDecoration {
  id: string
  url: string
  angle?: number
  flipH?: boolean
  offsetX?: number
  offsetY?: number
}

export interface UserInstance {
  name: string | null
  faviconUrl: string | null
  iconUrl: string | null
  themeColor: string | null
}

export interface NormalizedUser {
  id: string
  username: string
  host: string | null
  name: string | null
  avatarUrl: string | null
  isBot?: boolean
  isCat?: boolean
  avatarDecorations?: AvatarDecoration[]
  emojis?: Record<string, string>
  instance?: UserInstance
}

export interface UserRole {
  id: string
  name: string
  color?: string | null
  iconUrl?: string | null
  description?: string | null
  displayOrder: number
}

export interface UserField {
  name: string
  value: string
}

export type ChatAvailability = 'available' | 'readonly' | 'unavailable'

export interface NormalizedUserDetail extends NormalizedUser {
  bannerUrl: string | null
  description: string | null
  followersCount: number
  followingCount: number
  notesCount: number
  isBot: boolean
  isCat: boolean
  isFollowing: boolean
  isFollowed: boolean
  /** 鍵アカウント (フォローに承認が必要) かどうか */
  isLocked?: boolean
  /** 鍵アカウントへフォローリクエスト送信済みで未承認の状態 */
  hasPendingFollowRequestFromYou?: boolean
  /** 自分からこの相手にチャットを送れるか (チャット非対応のサーバーでは無い) */
  canChat?: boolean | null
  /** 相手がチャットを受け付ける範囲 */
  chatScope?: string | null
  createdAt: string
  roles: UserRole[]
  fields: UserField[]
  url?: string | null
  birthday?: string | null
  location?: string | null
  onlineStatus?: 'online' | 'active' | 'offline' | 'unknown' | null
  /** users/show 応答に同梱されるピン留めノート ID (#632) */
  pinnedNoteIds?: string[]
  /** users/show 応答に同梱されるピン留めノート本体。追加往復なしで表示できる (#632) */
  pinnedNotes?: NormalizedNote[]
  followingVisibility?: 'public' | 'followers' | 'private'
  followersVisibility?: 'public' | 'followers' | 'private'
  followedMessage?: string | null
  /** このユーザーに対する自分用メモ (users/update-memo) */
  memo?: string | null
  /** フォロー中のみ意味を持つ: 'normal' | 'none' (投稿通知) */
  notify?: 'normal' | 'none' | null
  /** フォロー中のみ意味を持つ: TL に他者宛て返信を含めるか */
  withReplies?: boolean | null
}

export interface NormalizedPoll {
  choices: NormalizedPollChoice[]
  multiple: boolean
  expiresAt: string | null
}

export interface NormalizedPollChoice {
  text: string
  votes: number
  isVoted: boolean
}

export interface DriveFolder {
  id: string
  name: string
  parentId: string | null
}

export interface NormalizedDriveFile {
  id: string
  name: string
  type: string
  url: string
  thumbnailUrl: string | null
  size: number
  isSensitive: boolean
  comment?: string | null
  /** 画像の幅 (px)。aspect-ratio 予約 (レイアウトシフト防止) 用 */
  width?: number | null
  /** 画像の高さ (px) */
  height?: number | null
  /** blurhash プレースホルダ文字列 */
  blurhash?: string | null
}

export interface NoteReaction {
  id: string
  createdAt: string
  user: NormalizedUser
  type: string
}

export interface NoteUpdateEvent {
  /**
   * イベントを受けたアカウント。ノート ID はサーバー内でしか一意でないので、
   * (accountId, noteId) で初めて行キーが組める (#1010)。`body.userId` は
   * このアカウントのサーバー上の id
   */
  accountId: string
  noteId: string
  type: 'reacted' | 'unreacted' | 'deleted' | 'pollVoted'
  body: {
    reaction?: string
    emoji?: { name: string; url: string } | string | null
    userId?: string
    deletedAt?: string
    choice?: number
  }
}

export interface ReactionInfo {
  user: NormalizedUser
  reaction: string
}

export interface NormalizedNotification {
  id: string
  _accountId: string
  _serverHost: string
  createdAt: string
  type: string
  user?: NormalizedUser
  note?: NormalizedNote
  reaction?: string
  message?: string
  achievement?: string
  /** Grouped reactions (for reaction:grouped type) */
  reactions?: ReactionInfo[]
  /** Grouped users (for renote:grouped type) */
  users?: NormalizedUser[]
  /** Assigned role (for roleAssigned type) */
  role?: UserRole
  /** App notification header (for app type) */
  header?: string | null
  /** App notification body (for app type) */
  body?: string | null
  /** App notification icon URL (for app type) */
  icon?: string | null
  /** Exported entity (for exportCompleted type) */
  exportedEntity?: string | null
  /** Drive file id of the export result (for exportCompleted type) */
  fileId?: string | null
  /** Chat room invitation (for chatRoomInvitationReceived type) */
  invitation?: { id: string; room: ChatRoom } | null
}

export interface CreateNoteParams {
  text?: string
  cw?: string | null
  visibility?: PostVisibility
  localOnly?: boolean
  modeFlags?: Record<string, boolean>
  replyId?: string
  renoteId?: string
  channelId?: string
  fileIds?: string[]
  poll?: { choices: string[]; multiple?: boolean; expiresAt?: number | null }
  scheduledAt?: string
}

export interface AuthSession {
  sessionId: string
  url: string
  host: string
}

export interface AuthAdapter {
  startAuth(host: string, permissions: string[]): Promise<AuthSession>
}

export interface ServerEmoji {
  name: string
  url: string
  category: string | null
  aliases: string[]
}

// 9 種類の chart 型は specta 経由で Rust 側から自動生成される。
// 重複定義を避けるため bindings から re-export。
import type {
  ActiveUsersChart,
  ApRequestChart,
  FederationChart,
  ServerDriveChart,
  ServerNotesChart,
  ServerUsersChart,
  UserFollowingChart,
  UserNotesChart,
  UserPvChart,
} from '@/bindings'

export type {
  ActiveUsersChart,
  ApRequestChart,
  FederationChart,
  ServerDriveChart,
  ServerNotesChart,
  ServerUsersChart,
  UserFollowingChart,
  UserNotesChart,
  UserPvChart,
}

// `FederationInstance` は specta 経由で Rust 側から自動生成される正規化型。
// クエリパラメタ補助 (FederationInstanceSort / FederationInstancesParams) のみ
// TS 側に残す。
import type { FederationInstance } from '@/bindings'

export type { FederationInstance }

// Pages / Gallery / Flash 型も specta 経由で Rust 側から自動生成される。
import type {
  Flash,
  GalleryPost,
  JsonValue,
  Page,
  UserReaction,
} from '@/bindings'

export type { Flash, GalleryPost, Page, UserReaction }

// ワードミュート（#610）。mutedWords / hardMutedWords は notecli が `i` から取得。
import type { MutedWord, MutedWordsResult } from '@/bindings'

export type { MutedWord, MutedWordsResult }

/** Misskey Pages の取得対象 endpoint (Rust 側で allowlist チェック)。 */
export type PagesEndpoint = 'pages/featured' | 'i/pages' | 'i/page-likes'

/** Misskey Flash の取得対象 endpoint (Rust 側で allowlist チェック)。 */
export type FlashesEndpoint = 'flash/featured' | 'flash/my' | 'flash/my-likes'

/** サーバーアナウンス。Misskey 側の型定義が緩いので生 JSON。 */
export type Announcement = Record<string, unknown>

export type FederationInstanceSort =
  | '+pubSub'
  | '-pubSub'
  | '+notes'
  | '-notes'
  | '+users'
  | '-users'
  | '+following'
  | '-following'
  | '+followers'
  | '-followers'
  | '+firstRetrievedAt'
  | '-firstRetrievedAt'
  | '+latestRequestSentAt'
  | '-latestRequestSentAt'

export interface FederationInstancesParams {
  limit?: number
  offset?: number
  sort?: FederationInstanceSort
  host?: string | null
  blocked?: boolean | null
  notResponding?: boolean | null
  suspended?: boolean | null
  federating?: boolean | null
  subscribing?: boolean | null
  publishing?: boolean | null
}

/** ノートの取得・投稿・リアクション・お気に入り・ピン・検索・スレッド (notes/*) */
export interface NotesApi {
  getTimeline(
    type: TimelineType,
    options?: TimelineOptions,
  ): Promise<NormalizedNote[]>
  getNote(noteId: string): Promise<NormalizedNote>
  createNote(params: CreateNoteParams): Promise<NormalizedNote>
  updateNote(noteId: string, params: CreateNoteParams): Promise<void>
  deleteNote(noteId: string): Promise<void>
  createReaction(noteId: string, reaction: string): Promise<void>
  deleteReaction(noteId: string): Promise<void>
  votePoll(noteId: string, choice: number): Promise<void>
  getNoteReactions(
    noteId: string,
    reactionType?: string,
    limit?: number,
    untilId?: string,
  ): Promise<NoteReaction[]>
  createFavorite(noteId: string): Promise<void>
  deleteFavorite(noteId: string): Promise<void>
  pinNote(noteId: string): Promise<void>
  unpinNote(noteId: string): Promise<void>
  searchNotes(query: string, options?: SearchOptions): Promise<NormalizedNote[]>
  getNoteChildren(
    noteId: string,
    options?: PaginationOptions,
  ): Promise<NormalizedNote[]>
  getNoteRenotes(
    noteId: string,
    options?: PaginationOptions,
  ): Promise<NormalizedNote[]>
  /**
   * 引用リノートの一覧。本家には無く、専用 API を持つフォークの adapter だけが
   * 実装する (tempura の `notes/quotes`、#1263)。UI は有無でタブを出し分ける
   */
  getNoteQuotes?(
    noteId: string,
    options?: PaginationOptions,
  ): Promise<NormalizedNote[]>
  getNoteConversation(
    noteId: string,
    options?: PaginationOptions,
  ): Promise<NormalizedNote[]>
  getMentions(
    options?: PaginationOptions & { visibility?: NoteVisibility },
  ): Promise<NormalizedNote[]>
  getFavorites(options?: PaginationOptions): Promise<NormalizedNote[]>
  getFeaturedNotes(options?: { limit?: number }): Promise<NormalizedNote[]>
  getRoleNotes(
    roleId: string,
    options?: PaginationOptions,
  ): Promise<NormalizedNote[]>
  /** サーバー応答そのまま (notes/show)。インスペクタの Raw JSON 表示用 */
  getNoteRaw(noteId: string): Promise<unknown>
}

/** ユーザーの取得・フォロー関係・ミュート/ブロック/通報 (users/* + following/*) */
export interface UsersApi {
  getUser(userId: string): Promise<NormalizedUser>
  getUserDetail(userId: string): Promise<NormalizedUserDetail>
  lookupUser(username: string, host?: string | null): Promise<NormalizedUser>
  getUserNotes(
    userId: string,
    options?: UserNotesOptions,
  ): Promise<NormalizedNote[]>
  getUserFeaturedNotes(
    userId: string,
    options?: PaginationOptions,
  ): Promise<NormalizedNote[]>
  followUser(userId: string): Promise<void>
  unfollowUser(userId: string): Promise<void>
  invalidateFollower(userId: string): Promise<void>
  /** フォロー設定を更新する (following/update)。notify / withReplies はフォロー中のみ有効 */
  updateFollowing(
    userId: string,
    options: { notify?: 'normal' | 'none'; withReplies?: boolean },
  ): Promise<void>
  /** このユーザーへの自分用メモを更新する (users/update-memo)。空文字で削除 */
  updateUserMemo(userId: string, memo: string): Promise<void>
  acceptFollowRequest(userId: string): Promise<void>
  rejectFollowRequest(userId: string): Promise<void>
  /** 自分が送ったフォローリクエストを取り消す (following/requests/cancel) */
  cancelFollowRequest(userId: string): Promise<void>
  getFollowing(
    userId: string,
    options?: { limit?: number; untilId?: string },
  ): Promise<FollowRelation[]>
  getFollowers(
    userId: string,
    options?: { limit?: number; untilId?: string },
  ): Promise<FollowRelation[]>
  getUserRelations(userIds: string[]): Promise<UserRelation[]>
  /** `expiresAt` は解除する時刻 (UNIX ms)。省略は無期限 */
  muteUser(userId: string, expiresAt?: number): Promise<void>
  unmuteUser(userId: string): Promise<void>
  /** 自分のミュート一覧 (相手の ID + 期限)（#574: 起動時の mute store hydrate 用、#1260: 期限も）。 */
  getMutedUsers(): Promise<MutedUser[]>
  /** 自分の mutedWords / hardMutedWords / mutedInstances（#610/#613: 起動時 hydrate 用、read のみ）。 */
  getMutedWords(): Promise<MutedWordsResult>
  /** 自分が renote mute 中のユーザー ID 一覧（#614: 起動時の renote mute store hydrate 用）。 */
  getRenoteMutedUsers(): Promise<string[]>
  renoteMuteUser(userId: string): Promise<void>
  unrenoteMuteUser(userId: string): Promise<void>
  blockUser(userId: string): Promise<void>
  unblockUser(userId: string): Promise<void>
  reportUser(userId: string, comment: string): Promise<void>
  /** 自分のユーザー情報そのまま (i)。isAdmin / isModerator 等の生フィールド用 */
  getSelf(): Promise<unknown>
  /** 自分の設定の真偽値 1 つを更新する (i/update) */
  updateUserSetting(key: string, value: boolean): Promise<void>
  /** サーバー応答そのまま (users/show)。単体 (userId) と複数 (userIds) の両形 */
  getUserRaw(
    params: { userId: string } | { userIds: string[] },
  ): Promise<unknown>
  /** ユーザーの公開リアクション (users/reactions) */
  getUserReactions(
    userId: string,
    options?: PaginationOptions,
  ): Promise<UserReaction[]>
  getUserAchievements(userId: string): Promise<unknown>
  /** users (ユーザー一覧 / 検索)。サーバー応答そのまま */
  searchUsers(params: SearchUsersParams): Promise<unknown>
  getRoles(): Promise<unknown>
  getRoleUsers(
    roleId: string,
    options?: { limit?: number; offset?: number },
  ): Promise<unknown>
  /** 自分宛てのフォローリクエスト (following/requests/list)。サーバー応答そのまま */
  getFollowRequests(limit?: number): Promise<unknown>
  /** 自分が送ったフォローリクエスト (following/requests/sent)。サーバー応答そのまま */
  getSentFollowRequests(limit?: number): Promise<unknown>
}

export interface SearchUsersParams {
  query?: string | null
  origin?: string | null
  sort?: string | null
  state?: string | null
  limit?: number | null
  offset?: number | null
}

/** リスト・アンテナ・クリップ・チャンネル (ノートを束ねるコレクション系) */
export interface CollectionsApi {
  getUserLists(): Promise<UserList[]>
  addUserToList(listId: string, userId: string): Promise<void>
  removeUserFromList(listId: string, userId: string): Promise<void>
  getAntennas(): Promise<Antenna[]>
  /** 単一アンテナの設定を取得する (antennas/show) */
  getAntenna(antennaId: string): Promise<Antenna>
  /** アンテナ設定を更新する (antennas/update) */
  updateAntenna(antenna: Antenna): Promise<Antenna>
  getAntennaNotes(
    antennaId: string,
    options?: PaginationOptions,
  ): Promise<NormalizedNote[]>
  getClips(): Promise<Clip[]>
  getClipNotes(
    clipId: string,
    options?: PaginationOptions,
  ): Promise<NormalizedNote[]>
  addNoteToClip(clipId: string, noteId: string): Promise<void>
  removeNoteFromClip(clipId: string, noteId: string): Promise<void>
  getChannels(): Promise<Channel[]>
  getChannelNotes(
    channelId: string,
    options?: PaginationOptions,
  ): Promise<NormalizedNote[]>
  getClip(clipId: string): Promise<Clip>
  createClip(name: string): Promise<Clip>
  favoriteClip(clipId: string): Promise<void>
  unfavoriteClip(clipId: string): Promise<void>
  /** 他人の公開クリップ (users/clips)。自分のは getClips */
  getUserClips(userId: string, options?: PaginationOptions): Promise<Clip[]>
  /** `forPublic` は他人の公開リストを引くとき */
  getList(listId: string, options?: { forPublic?: boolean }): Promise<UserList>
  favoriteList(listId: string): Promise<void>
  unfavoriteList(listId: string): Promise<void>
  /** 公開リスト一覧 (users/lists/list)。userId 省略で自分の */
  getUserListsBy(userId?: string): Promise<UserList[]>
}

/**
 * チャット (Misskey v2025 Chat API #15686)。Misskey 専用機能なのでフォーク差異は
 * 想定せず、書込と手元の DB キャッシュの読取もここに置く (#1258)。
 */
// ルームの詳細 / 参加者 / 招待は specta 経由で Rust 側から生成される型をそのまま使う
import type {
  ChatRoomDetail,
  ChatRoomInvitation,
  ChatRoomMembership,
} from '@/bindings'

export type { ChatRoomDetail, ChatRoomInvitation, ChatRoomMembership }

export interface ChatApi {
  getChatHistory(limit?: number, cache?: boolean | null): Promise<ChatMessage[]>
  /** ルームの履歴 (chat/history room=true)。ルーム未対応のサーバーは投げる */
  getChatRoomHistory(
    limit?: number,
    cache?: boolean | null,
  ): Promise<ChatMessage[]>
  getChatUserMessages(
    userId: string,
    options?: PaginationOptions & { cache?: boolean | null },
  ): Promise<ChatMessage[]>
  getChatRoomMessages(
    roomId: string,
    options?: PaginationOptions & { cache?: boolean | null },
  ): Promise<ChatMessage[]>
  /** userId (DM) か roomId のどちらか。text / fileId はどちらか一方でも送れる */
  createChatMessage(params: {
    userId?: string | null
    roomId?: string | null
    text?: string | null
    fileId?: string | null
  }): Promise<ChatMessage>
  deleteChatMessage(messageId: string): Promise<void>
  reactChatMessage(messageId: string, reaction: string): Promise<void>
  unreactChatMessage(messageId: string, reaction: string): Promise<void>
  /** 手元の DB キャッシュだけを読む (サーバーへ行かない) */
  getCachedChatHistory(limit?: number): Promise<ChatMessage[]>
  getCachedChatThreadMessages(
    threadId: string,
    options?: { untilId?: string | null; limit?: number | null },
  ): Promise<ChatMessage[]>
  /** ルームの詳細。自分がミュートしているか・招待が来ているかも返る */
  getChatRoom(roomId: string): Promise<ChatRoomDetail>
  /** ルームの参加者 (オーナーは含まれない) */
  getChatRoomMembers(roomId: string): Promise<ChatRoomMembership[]>
  /** ルームから送った招待 (オーナーだけが取れる) */
  getChatRoomInvitationsOutbox(roomId: string): Promise<ChatRoomInvitation[]>
  /** 自分に届いている招待 */
  getChatRoomInvitationsInbox(): Promise<ChatRoomInvitation[]>
  /** サーバー検索。userId / roomId を渡すとその会話の中だけを探す */
  searchChatMessages(
    query: string,
    scope?: { userId?: string | null; roomId?: string | null },
  ): Promise<ChatMessage[]>
  /** このアカウントでチャットが使えるか。チャット非対応のサーバーでは null */
  getChatAvailability(): Promise<ChatAvailability | null>
  /** 自分が参加しているルーム (自分がオーナーのものは含まれない) */
  getChatRoomsJoining(): Promise<ChatRoomMembership[]>
  /** 自分がオーナーのルーム */
  getChatRoomsOwned(): Promise<ChatRoomDetail[]>
  createChatRoom(name: string): Promise<ChatRoomDetail>
  inviteToChatRoom(roomId: string, userId: string): Promise<void>
  ignoreChatRoomInvitation(roomId: string): Promise<void>
  joinChatRoom(roomId: string): Promise<void>
  leaveChatRoom(roomId: string): Promise<void>
  updateChatRoom(
    roomId: string,
    params: { name: string; description: string },
  ): Promise<void>
  deleteChatRoom(roomId: string): Promise<void>
  muteChatRoom(roomId: string, mute: boolean): Promise<void>
}

/** 通知 (i/notifications) */
export interface NotificationsApi {
  getNotifications(
    options?: PaginationOptions,
  ): Promise<NormalizedNotification[]>
  getNotificationsGrouped(
    options?: PaginationOptions,
  ): Promise<NormalizedNotification[]>
}

/** ドライブへのアップロード (drive/files/*) */
export interface DriveApi {
  uploadFile(
    fileName: string,
    fileData: number[],
    contentType: string,
    isSensitive?: boolean,
    folderId?: string | null,
  ): Promise<NormalizedDriveFile>
  uploadFileFromPath(
    filePath: string,
    isSensitive?: boolean,
    folderId?: string | null,
  ): Promise<NormalizedDriveFile>
  /** サーバー応答そのまま (drive/files/show)。normalizeDriveFile で整える */
  getDriveFile(fileId: string): Promise<unknown>
  deleteDriveFile(fileId: string): Promise<void>
}

/** アクティビティチャート (charts/*) */
export interface ChartsApi {
  getUserNotesChart(
    userId: string,
    span?: 'day' | 'hour',
    limit?: number,
  ): Promise<UserNotesChart>
  getUserFollowingChart(
    userId: string,
    span?: 'day' | 'hour',
    limit?: number,
  ): Promise<UserFollowingChart>
  getUserPvChart(
    userId: string,
    span?: 'day' | 'hour',
    limit?: number,
  ): Promise<UserPvChart>
  getActiveUsersChart(
    span?: 'day' | 'hour',
    limit?: number,
  ): Promise<ActiveUsersChart>
  getServerNotesChart(
    span?: 'day' | 'hour',
    limit?: number,
  ): Promise<ServerNotesChart>
  getServerUsersChart(
    span?: 'day' | 'hour',
    limit?: number,
  ): Promise<ServerUsersChart>
  getFederationChart(
    span?: 'day' | 'hour',
    limit?: number,
  ): Promise<FederationChart>
  getApRequestChart(
    span?: 'day' | 'hour',
    limit?: number,
  ): Promise<ApRequestChart>
  getServerDriveChart(
    span?: 'day' | 'hour',
    limit?: number,
  ): Promise<ServerDriveChart>
}

/** サーバー提供コンテンツ (絵文字 / お知らせ / Pages / Gallery / Flash / 連合) */
export interface ServerContentApi {
  /** `refresh` を立てるとキャッシュを飛ばしてサーバーへ取りに行く */
  getServerEmojis(options?: { refresh?: boolean }): Promise<ServerEmoji[]>
  getPinnedReactions(): Promise<string[]>
  getAnnouncements(options?: {
    limit?: number
    isActive?: boolean
  }): Promise<Announcement[]>
  getPages(endpoint: PagesEndpoint, limit?: number): Promise<Page[]>
  getPage(pageId: string): Promise<unknown>
  getGalleryPosts(options?: {
    limit?: number
    untilId?: string
  }): Promise<GalleryPost[]>
  getFlashes(endpoint: FlashesEndpoint, limit?: number): Promise<Flash[]>
  getFlash(flashId: string): Promise<unknown>
  getFederationInstances(
    params?: FederationInstancesParams,
  ): Promise<FederationInstance[]>
  getFederationInstance(host: string): Promise<FederationInstance>
  /** サーバー情報の詳細 (meta detail=true)。サーバー応答そのまま */
  getMetaDetail(): Promise<unknown>
  /** サーバー統計 (stats)。サーバー応答そのまま */
  getServerStats(): Promise<unknown>
  readAnnouncement(announcementId: string): Promise<void>
  likePage(pageId: string): Promise<void>
  unlikePage(pageId: string): Promise<void>
  /** pages/update。params はサーバーの引数そのまま */
  updatePage(params: JsonValue): Promise<unknown>
  likeFlash(flashId: string): Promise<void>
  unlikeFlash(flashId: string): Promise<void>
  /** flash/update。params はサーバーの引数そのまま */
  updateFlash(params: JsonValue): Promise<unknown>
  likeGalleryPost(postId: string): Promise<void>
  unlikeGalleryPost(postId: string): Promise<void>
  getUserPagesBy(userId: string, options?: PaginationOptions): Promise<Page[]>
  /** エンドポイント名は本家のスペルどおり users/flashs */
  getUserFlashs(userId: string, options?: PaginationOptions): Promise<Flash[]>
  getUserGalleryBy(
    userId: string,
    options?: PaginationOptions,
  ): Promise<GalleryPost[]>
  /** ActivityPub オブジェクトの照会 (ap/show)。サーバー応答そのまま */
  apShow(uri: string): Promise<unknown>
  /** 任意エンドポイントの生呼び出し。API コンソールとレジストリ駆動の作成用 */
  request(endpoint: string, params: JsonValue | null): Promise<unknown>
}

/**
 * サーバー API の全域 (#707 でドメイン別 interface に分割)。呼び出し側は
 * 従来どおりフラットに `adapter.api.getNote(...)` と呼ぶ。実装側は
 * ドメインごとのファクトリ (adapters/misskey/api/) を合成する。
 */
export interface ApiAdapter
  extends NotesApi,
    UsersApi,
    CollectionsApi,
    ChatApi,
    NotificationsApi,
    DriveApi,
    ChartsApi,
    ServerContentApi {}

export interface FollowRelation {
  id: string
  followee?: NormalizedUser
  follower?: NormalizedUser
}

export interface UserRelation {
  id: string
  isFollowing: boolean
  hasPendingFollowRequestFromYou?: boolean
  isFollowed: boolean
  isBlocking: boolean
  isBlocked: boolean
  isMuted: boolean
  isRenoteMuted: boolean
}

export type StreamConnectionState =
  | 'initializing'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'

export interface ChannelSubscription {
  dispose(): void
}

export type SubscriptionRuntimeState = 'live' | 'warm' | 'suspended'

export interface ManagedChannelSubscription extends ChannelSubscription {
  setRuntimeState(state: SubscriptionRuntimeState): void
  /**
   * Underlying channel subscription id — matches the `subscriptionId` field on
   * stream event payloads. Null until the subscription has opened.
   */
  readonly subscriptionId: string | null
  /** Resolves once the underlying subscription is open (subscriptionId set). */
  whenReady(): Promise<void>
}

export type MainChannelEvent = {
  type: string
  body: unknown
}

/** Raw stream event envelope as emitted by the Tauri bridge. */
export interface RawStreamEvent {
  kind: string
  payload: Record<string, unknown>
}

export interface StreamAdapter {
  connect(): void
  /** Re-register event listeners and ensure the connection is alive (idempotent). */
  reconnect(): void
  disconnect(): void
  /** Clean up local listeners/handlers without killing the shared WebSocket connection. */
  cleanup(): void
  /** Subscribe to per-note updates (Misskey Note Capture). */
  subNote(noteId: string, handler: (event: NoteUpdateEvent) => void): void
  /** handler を省略すると全ハンドラを外す。指定時はそのハンドラだけ外し、残りがあれば購読を維持する */
  unsubNote(noteId: string, handler?: (event: NoteUpdateEvent) => void): void
  readonly state: StreamConnectionState
  on(
    event: 'connected' | 'disconnected' | 'reconnecting',
    handler: () => void,
  ): void
  off(event: string, handler: () => void): void
  /** Subscribe to raw stream event envelopes (for inspector / debugging). */
  onRawEvent(handler: (event: RawStreamEvent) => void): void
  offRawEvent(handler: (event: RawStreamEvent) => void): void
}

export interface ServerAdapter {
  readonly serverInfo: ServerInfo
  readonly auth: AuthAdapter
  readonly api: ApiAdapter
  readonly stream: StreamAdapter
}
