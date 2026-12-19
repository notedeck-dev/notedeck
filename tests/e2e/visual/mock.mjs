/**
 * 撮影用の mock Misskey — 中身のある決定論的な応答を返す (tests/e2e/mockMisskey.ts は
 * ストリーミングの回帰用で、取得系は空配列しか返さない)。
 *
 * 見た目の確認に要る面だけを持つ: TL (リノート / CW / 長文 / リアクション / URL /
 * ノートの埋め込み / 画像 / アンケート / 返信元)、通知、ドライブ、ユーザー一覧。
 * `POST /__mock?fail=1` で以後の /api/* を 500 にし、`fail=0` で戻す。
 * `POST /__mock?chat=1` で開いている会話に新着を 1 件流す。
 */
import { createServer } from 'node:http'
import { crc32, deflateSync } from 'node:zlib'
import { WebSocketServer } from 'ws'

/** 単色に斜めの帯を入れた PNG (画像つきノートとドライブのサムネイル用) */
function png(width, height, [r, g, b]) {
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1)
    for (let x = 0; x < width; x++) {
      const band = Math.floor((x + y) / 24) % 2 === 0 ? 1 : 0.8
      raw[row + 1 + x * 3] = r * band
      raw[row + 2 + x * 3] = g * band
      raw[row + 3 + x * 3] = b * band
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const IMAGES = {
  'avatar.png': png(96, 96, [134, 179, 0]),
  'photo-wide.png': png(640, 360, [70, 130, 200]),
  'photo-tall.png': png(360, 640, [200, 110, 90]),
  'photo-square.png': png(400, 400, [150, 100, 190]),
}

const LONG_TEXT =
  '長文のノートです。'.repeat(3) +
  'Misskey のノートは最大で数千文字まで書けるので、折りたたみの境目と行間、句読点のぶら下がり、英単語 supercalifragilisticexpialidocious の折り返しを確かめます。\n\n' +
  '段落を分けた二つ目の塊。'.repeat(12) +
  '\n\n- 箇条書きに見える行\n- もう 1 行\n\n' +
  '最後の段落。'.repeat(20)

/**
 * 掲載用の撮影 (marketing/screenshots) は中身と待受を差し替える:
 * `content` が users / notes / notifications を組み、`images` が /files/ の画像を足し、
 * `listen` と `publicHost` で 127.0.0.1:<port> 以外の名前を名乗る。
 *
 * @param {{ name: string, shortName: string, themeColor: string, username: string, displayName: string,
 *   content?: (ctx: object) => { users: object[], notes: object[], notifications: object[], files?: object[], folders?: object[] },
 *   iconUrl?: string,
 *   images?: Record<string, Buffer>, listen?: { host: string, port: number }, publicHost?: string }} profile
 */
export async function startVisualMock(profile) {
  let host = ''
  let failing = false
  let seq = 0
  const sockets = new Set()
  /** ws → 張られたチャットのチャンネル (新着を流す先) */
  const chatChannels = new Map()
  const requestLog = []

  const me = {
    id: `${profile.username}0001`,
    username: profile.username,
    name: profile.displayName,
    token: `mock-token-${profile.username}`,
  }

  const user = (id, username, name, extra = {}) => ({
    id,
    username,
    name,
    host: null,
    avatarUrl: `http://${host}/files/avatar.png`,
    avatarBlurhash: null,
    avatarDecorations: [],
    isBot: false,
    isCat: false,
    emojis: {},
    onlineStatus: 'online',
    badgeRoles: [],
    ...extra,
  })
  const detailed = (u, i) => ({
    ...u,
    description: `${u.name} の自己紹介です。Misskey と猫が好き。\nhttps://example.invalid/${u.username}`,
    followersCount: 120 + i * 37,
    followingCount: 80 + i * 11,
    notesCount: 3400 + i * 513,
    isFollowing: i % 2 === 0,
    isFollowed: i % 3 === 0,
    createdAt: '2023-04-01T00:00:00.000Z',
    fields: [],
    pinnedNoteIds: [],
    pinnedNotes: [],
    roles: [],
    bannerUrl: null,
  })
  const file = (name, w, h, extra = {}) => {
    seq += 1
    return {
      id: `file${String(seq).padStart(6, '0')}`,
      createdAt: '2026-11-30T03:00:00.000Z',
      name,
      type: 'image/png',
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      size: 123456,
      isSensitive: false,
      blurhash: null,
      properties: { width: w, height: h },
      url: `http://${host}/files/${name}`,
      thumbnailUrl: `http://${host}/files/${name}`,
      comment: null,
      folderId: null,
      folder: null,
      userId: me.id,
      user: null,
      ...extra,
    }
  }
  /** id は新しいものほど大きい (配列の先頭が最新) */
  const note = (author, text, minutesAgo, extra = {}) => {
    seq += 1
    return {
      id: `vnote${String(100000 - minutesAgo).padStart(8, '0')}${String(seq).padStart(3, '0')}`,
      createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
      userId: author.id,
      user: author,
      text,
      cw: null,
      visibility: 'public',
      localOnly: false,
      reactionAcceptance: null,
      renoteCount: 0,
      repliesCount: 0,
      reactionCount: 0,
      reactions: {},
      reactionEmojis: {},
      emojis: {},
      fileIds: [],
      files: [],
      replyId: null,
      renoteId: null,
      uri: null,
      url: null,
      ...extra,
    }
  }

  let notes = []
  let users = []
  let notifications = []
  let folders = []
  let files = []

  /** host が決まってから組む (URL に host を埋めるため) */
  const build = () => {
    if (profile.content) {
      const asset = (name) => `http://${host}/files/${name}`
      ;({
        users,
        notes,
        notifications,
        files = [],
        folders = [],
      } = profile.content({
        me,
        user,
        note,
        file,
        asset,
      }))
      return
    }
    const self = user(me.id, me.username, me.name)
    const alice = user('user0002', 'alice', 'ありす')
    const bob = user('user0003', 'bob_the_builder', 'Bob 🛠️ とても長い表示名のユーザー', {
      isCat: true,
    })
    const carol = user('user0004', 'carol', 'Carol', {
      host: 'remote.example',
      instance: {
        name: 'Remote Example Social',
        softwareName: 'misskey',
        softwareVersion: '2025.6.0',
        iconUrl: null,
        faviconUrl: null,
        themeColor: '#d94c7a',
      },
    })
    const bot = user('user0005', 'newsbot', 'ニュース bot', { isBot: true })
    users = [self, alice, bob, carol, bot]

    const original = note(alice, 'リノートされる元のノート。#notedeck', 90, {
      renoteCount: 4,
      reactions: { '👍': 3 },
      reactionCount: 3,
    })
    const parent = note(bob, '返信元のノートです。これに返信がぶら下がる。', 50, {
      repliesCount: 1,
    })
    const photos = [
      file('photo-wide.png', 640, 360),
      file('photo-tall.png', 360, 640),
      file('photo-square.png', 400, 400),
    ]
    notes = [
      note(alice, '短いノート。おはようございます ☀️', 1, {
        reactions: { '👍': 12, '❤': 3, '🎉': 1, '😆': 28, '🙏': 2 },
        reactionCount: 46,
        myReaction: '👍',
        renoteCount: 2,
        repliesCount: 1,
      }),
      note(
        bob,
        'URL つき: https://example.invalid と、長い URL https://example.invalid/a/very/long/path/that/keeps/going/and/going/index.html?query=parameter&another=value#fragment も貼る。',
        3,
      ),
      note(carol, 'https://example.invalid', 4),
      // 自サーバーのノートの URL は埋め込みに展開される (外へは取りに行かない)
      note(alice, `ノートの URL を貼る: http://${host}/notes/${original.id}`, 5),
      note(self, 'リノート', 6, {
        text: null,
        renoteId: original.id,
        renote: original,
      }),
      note(alice, '本文は CW の中にあります。\n2 行目。', 9, {
        cw: 'ネタバレ注意 (CW)',
      }),
      note(bob, LONG_TEXT, 14),
      note(carol, '画像を 1 枚。', 20, {
        fileIds: [photos[0].id],
        files: [photos[0]],
      }),
      note(alice, '画像を 3 枚。', 25, {
        fileIds: photos.map((f) => f.id),
        files: photos,
      }),
      note(bot, 'アンケート: 朝ごはんは?', 30, {
        poll: {
          multiple: false,
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          choices: [
            { text: 'ごはん', votes: 12, isVoted: false },
            { text: 'パン', votes: 7, isVoted: true },
            {
              text: '食べない (とても長い選択肢の文言が折り返すかどうかを見るための行)',
              votes: 1,
              isVoted: false,
            },
          ],
        },
      }),
      note(alice, '返信です。元のノートが上に出る。', 40, {
        replyId: parent.id,
        reply: parent,
      }),
      note(self, '引用リノート。', 45, {
        renoteId: original.id,
        renote: original,
      }),
      parent,
      note(
        carol,
        '**MFM** も少し。`code` と $[x2 大きい文字] と @alice へのメンション、#ハッシュタグ。',
        60,
      ),
      note(bob, 'フォロワー限定のノート。', 70, { visibility: 'followers' }),
      original,
    ]

    const notif = (type, minutesAgo, extra) => ({
      id: `notif${String(100000 - minutesAgo).padStart(8, '0')}`,
      createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
      type,
      ...extra,
    })
    notifications = [
      notif('reaction', 2, {
        userId: alice.id,
        user: alice,
        note: notes[0],
        reaction: '👍',
      }),
      notif('follow', 5, { userId: bob.id, user: bob }),
      notif('mention', 8, { userId: carol.id, user: carol, note: notes[13] }),
      notif('renote', 12, {
        userId: alice.id,
        user: alice,
        note: note(alice, null, 12, { renoteId: original.id, renote: original }),
      }),
      notif('reply', 18, { userId: bob.id, user: bob, note: notes[10] }),
      notif('quote', 22, { userId: carol.id, user: carol, note: notes[11] }),
      notif('pollEnded', 33, { userId: bot.id, user: bot, note: notes[9] }),
      notif('followRequestAccepted', 44, { userId: alice.id, user: alice }),
    ]

    const folder = (id, name) => ({
      id,
      createdAt: '2026-10-01T00:00:00.000Z',
      name,
      parentId: null,
      foldersCount: 0,
      filesCount: 3,
    })
    folders = [
      folder('folder01', '写真'),
      folder('folder02', 'スクリーンショット 2026 年 11 月分のまとめ'),
      folder('folder03', 'a-very-long-folder-name-without-any-spaces-at-all'),
      folder('folder04', 'docs'),
    ]
    files = [
      ...photos,
      file('photo-wide.png', 640, 360, {
        name: 'とても長いファイル名のスクリーンショット-2026-11-30-12-34-56.png',
      }),
      file('photo-square.png', 400, 400, { isSensitive: true }),
    ]
  }

  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }

  /** untilId つき (= 2 ページ目以降) は空で返して「これ以上なし」にする */
  const paged = (body, list) => (body.untilId ? [] : list)

  const api = (pathname, body) => {
    switch (pathname) {
      case '/api/meta':
        return {
          name: profile.name,
          shortName: profile.shortName,
          version: '2025.6.0',
          uri: `http://${host}`,
          description: 'mock server for NoteDeck visual checks',
          maintainerName: null,
          maintainerEmail: null,
          iconUrl: profile.iconUrl ?? null,
          bannerUrl: null,
          themeColor: profile.themeColor,
          features: {},
          policies: {},
        }
      case '/api/i':
        return {
          ...detailed(users[0], 0),
          mutedWords: [],
          hardMutedWords: [],
          mutedInstances: [],
          // 2 台目はチャットが読み取り専用 (使えないときの案内を撮る)
          policies: {
            driveCapacityMb: 1024,
            chatAvailability: profile.shortName === 'two' ? 'readonly' : 'available',
          },
        }
      case '/api/emojis':
        return { emojis: [] }
      case '/api/notes/timeline':
      case '/api/notes/local-timeline':
      case '/api/notes/hybrid-timeline':
      case '/api/notes/global-timeline':
      case '/api/notes/mentions':
      case '/api/users/notes':
        return paged(body, notes)
      case '/api/notes/show':
        return notes.find((n) => n.id === body.noteId) ?? notes[0]
      case '/api/notes/delete':
        return null
      case '/api/i/notifications':
      case '/api/i/notifications-grouped':
        return paged(body, notifications)
      case '/api/drive':
        return { capacity: 1024 * 1024 * 1024, usage: 345 * 1024 * 1024 }
      case '/api/drive/folders':
        return body.folderId || body.untilId ? [] : folders
      case '/api/drive/files':
        return paged(body, files)
      case '/api/users/show':
        if (Array.isArray(body.userIds))
          return users.filter((u) => body.userIds.includes(u.id))
        return ((u) => ({
          ...detailed(u, 1),
          // newsbot はフォロワーからしか受け付けない (相手に送れないときの案内を撮る)
          canChat: u !== users[4],
          chatScope: u === users[4] ? 'followers' : 'everyone',
        }))(
          users.find(
            (u) => u.id === body.userId || u.username === body.username,
          ) ?? users[1],
        )
      case '/api/users':
      case '/api/users/search':
      case '/api/users/search-by-username-and-host':
        return paged(
          body,
          users.map((u, i) => detailed(u, i)),
        )
      case '/api/users/followers':
        return paged(
          body,
          users.slice(1).map((u, i) => ({
            id: `following${i}`,
            createdAt: '2026-01-01T00:00:00.000Z',
            followeeId: me.id,
            followerId: u.id,
            follower: detailed(u, i),
          })),
        )
      case '/api/users/following':
        return paged(
          body,
          users.slice(1).map((u, i) => ({
            id: `following${i}`,
            createdAt: '2026-01-01T00:00:00.000Z',
            followeeId: u.id,
            followerId: me.id,
            followee: detailed(u, i),
          })),
        )
      case '/api/chat/history':
        return body.room ? chatRoomHistory() : chatUserHistory()
      case '/api/chat/messages/search':
        // 読み込み済みの範囲には無い、古いメッセージが当たる
        // 会話を指定されたらその相手・ルームのものだけ、無ければ両方を返す
        return [
          ...(body.roomId
            ? []
            : [
                chatMessage(
                  users.find((u) => u.id === body.userId) ?? users[1],
                  users[0],
                  null,
                  `${body.query} の話、覚えてる？`,
                  60 * 24 * 40,
                ),
              ]),
          ...(body.userId
            ? []
            : [chatMessage(users[2], null, chatRoom, `${body.query} の写真を貼りました`, 60 * 24 * 50)]),
        ]
      case '/api/chat/messages/user-timeline':
        // newsbot とはまだ話していない (空の会話の案内を撮る)
        if (body.userId === users[4].id) return []
        return paged(body, chatThread(users.find((u) => u.id === body.userId) ?? users[1], null))
      case '/api/chat/rooms/show':
        // room0003 は「招待は届いているが未参加」。参加 (rooms/join) するまで確認が出る
        if (body.roomId === 'room0003')
          return {
            ...chatRoomDetail(),
            id: 'room0003',
            name: '招待中の部屋',
            invitationExists: !joinedInvited,
          }
        return chatRoomDetail()
      case '/api/chat/rooms/joining':
        return ['room0001', 'room0003'].map((id, i) => ({
          id: `joining${i}`,
          createdAt: '2026-11-01T00:00:00.000Z',
          userId: users[0].id,
          roomId: id,
          room: {
            ...chatRoomDetail(),
            id,
            name: id === 'room0003' ? '招待中の部屋' : chatRoom.name,
            ownerId: users[1].id,
            owner: users[1],
          },
        }))
      case '/api/chat/rooms/owned':
        return [chatRoomDetail()]
      case '/api/chat/rooms/create':
        return { ...chatRoomDetail(), id: 'room0004', name: body.name, description: '' }
      case '/api/chat/rooms/join':
        if (body.roomId === 'room0003') joinedInvited = true
        return null
      case '/api/chat/rooms/members':
        return [users[2], users[3]].map((u, i) => ({
          id: `membership${i}`,
          createdAt: '2026-11-01T00:00:00.000Z',
          userId: u.id,
          roomId: chatRoom.id,
          user: u,
        }))
      case '/api/chat/rooms/invitations/outbox':
        return [
          {
            id: 'outbox0',
            createdAt: '2026-11-20T00:00:00.000Z',
            userId: users[4].id,
            roomId: chatRoom.id,
            user: users[4],
          },
        ]
      case '/api/chat/rooms/invitations/inbox':
        return [
          {
            id: 'inbox0',
            createdAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
            userId: users[0].id,
            roomId: 'room0002',
            room: {
              ...chatRoomDetail(),
              id: 'room0002',
              name: '写真部',
              description: '撮った写真を見せ合うルームです。',
              ownerId: users[1].id,
              owner: users[1],
            },
          },
        ]
      case '/api/chat/rooms/invitations/create':
      case '/api/chat/rooms/invitations/ignore':
      case '/api/chat/rooms/leave':
      case '/api/chat/rooms/update':
      case '/api/chat/rooms/delete':
      case '/api/chat/rooms/mute':
        return null
      case '/api/chat/messages/room-timeline':
        return paged(body, chatThread(users[2], chatRoom))
      default:
        return []
    }
  }

  // ---- チャット (履歴一覧と会話。配列の先頭が最新) ----
  const chatRoom = { id: 'room0001', name: '猫好きの部屋', description: '' }
  let joinedInvited = false
  /** 1 台目は自分がオーナー、2 台目は参加者 (オーナー向け / 参加者向けの両方を撮る) */
  const chatRoomDetail = () => {
    const owner = profile.shortName === 'one' ? users[0] : users[1]
    return {
      ...chatRoom,
      createdAt: '2026-10-01T00:00:00.000Z',
      description: '猫の写真を貼るところ',
      ownerId: owner.id,
      owner,
      isMuted: false,
      invitationExists: false,
    }
  }
  const chatMessage = (from, to, room, text, minutesAgo, extra = {}) => {
    seq += 1
    return {
      id: `vchat${String(100000 - minutesAgo).padStart(8, '0')}${String(seq).padStart(3, '0')}`,
      createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
      fromUserId: from.id,
      fromUser: from,
      toUserId: room ? null : to.id,
      toUser: room ? null : to,
      toRoomId: room?.id ?? null,
      toRoom: room,
      text,
      fileId: null,
      file: null,
      isRead: true,
      reactions: [],
      ...extra,
    }
  }
  const chatUserHistory = () => [
    chatMessage(users[1], users[0], null, 'おはよう 🌅 今日のミーティングは 15 時からで合ってる？', 3, { isRead: false }),
    chatMessage(users[0], users[2], null, 'ありがとう、あとで見ておくね', 50),
    chatMessage(users[3], users[0], null, 'とても長いメッセージです。'.repeat(12), 60 * 26),
  ]
  const chatRoomHistory = () => [
    chatMessage(users[2], null, chatRoom, 'うちの猫の写真です 🐱', 20),
  ]
  const chatThread = (other, room) => {
    const to = (from) => (from === users[0] ? other : users[0])
    const m = (from, text, minutesAgo, extra) =>
      chatMessage(from, room ? null : to(from), room, text, minutesAgo, extra)
    return [
      m(other, 'おはよう 🌅 今日のミーティングは 15 時からで合ってる？', 3),
      m(users[0], '合ってるよ。資料はここ https://example.invalid/docs', 8, {
        reactions: [{ user: room ? other : undefined, reaction: '👍' }],
      }),
      m(other, 'ひとこと', 12, {
        reactions: [
          { user: room ? users[0] : undefined, reaction: '❤' },
          ...(room ? [{ user: users[3], reaction: '🎉' }] : []),
        ],
      }),
      m(users[0], '$[tada 了解！] 改行も\n入る長めのメッセージ。'.repeat(3), 60 * 25),
      m(other, null, 60 * 26, { fileId: 'f', file: file('photo-wide.png', 1200, 675) }),
      ...Array.from({ length: 12 }, (_, i) =>
        m(i % 2 ? other : users[0], `過去のやりとり ${12 - i}`, 60 * 27 + i),
      ),
    ]
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${host}`)
    requestLog.push(`${req.method} ${url.pathname}`)

    if (url.pathname === '/__mock') {
      if (url.searchParams.has('fail'))
        failing = url.searchParams.get('fail') === '1'
      // chat=1: 開いている会話 (chatUser / chatRoom チャンネル) に新着を 1 件流す
      if (url.searchParams.has('chat')) {
        for (const [ws, channels] of chatChannels) {
          for (const { id, room } of channels) {
            const message = chatMessage(
              users[1],
              room ? null : users[0],
              room ? chatRoom : null,
              `流れてきた新着 ${Date.now() % 1000}`,
              0,
            )
            ws.send(
              JSON.stringify({
                type: 'channel',
                body: { id, type: 'message', body: message },
              }),
            )
          }
        }
      }
      return json(res, 200, { failing, requests: requestLog.slice(-200) })
    }
    if (url.pathname === '/.well-known/nodeinfo') {
      return json(res, 200, {
        links: [
          {
            rel: 'http://nodeinfo.diaspora.software/ns/schema/2.1',
            href: `http://${host}/nodeinfo/2.1`,
          },
        ],
      })
    }
    if (url.pathname === '/nodeinfo/2.1') {
      return json(res, 200, {
        version: '2.1',
        software: { name: 'misskey', version: '2025.6.0' },
        metadata: { nodeName: profile.name },
      })
    }
    if (url.pathname.startsWith('/files/')) {
      const name = url.pathname.slice('/files/'.length)
      const image = profile.images?.[name] ?? IMAGES[name]
      if (!image) return json(res, 404, { error: 'not found' })
      res.writeHead(200, { 'Content-Type': 'image/png' })
      return res.end(image)
    }
    if (!url.pathname.startsWith('/api/')) {
      return json(res, 404, { error: 'not found' })
    }
    if (failing) {
      return json(res, 500, {
        error: {
          message: 'Internal error occurred.',
          code: 'INTERNAL_ERROR',
          id: '5d37dbcb-891e-41ca-a3d6-e690c97775ac',
          kind: 'server',
        },
      })
    }
    let raw = ''
    req.on('data', (c) => {
      raw += c
    })
    req.on('end', () => {
      let body = {}
      try {
        body = raw ? JSON.parse(raw) : {}
      } catch {
        // 壊れた body は空として扱う
      }
      const result = api(url.pathname, body)
      if (result === null) {
        res.writeHead(204)
        return res.end()
      }
      json(res, 200, result)
    })
  })

  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', `http://${host}`)
    if (url.pathname !== '/streaming') return socket.destroy()
    // connect / subNote は受理するだけ (撮影では配信しない)
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws)
      ws.on('close', () => {
        sockets.delete(ws)
        chatChannels.delete(ws)
      })
      ws.on('message', (data) => {
        let msg
        try {
          msg = JSON.parse(String(data))
        } catch {
          return
        }
        const channel = msg?.body?.channel
        if (msg?.type !== 'connect') return
        if (channel !== 'chatUser' && channel !== 'chatRoom') return
        const list = chatChannels.get(ws) ?? []
        list.push({ id: msg.body.id, room: channel === 'chatRoom' })
        chatChannels.set(ws, list)
      })
    })
  })

  const listen = profile.listen ?? { host: '127.0.0.1', port: 0 }
  await new Promise((resolve) => server.listen(listen.port, listen.host, resolve))
  host = profile.publicHost ?? `127.0.0.1:${server.address().port}`
  build()

  return {
    host,
    account: me,
    async close() {
      for (const ws of sockets) ws.terminate()
      await new Promise((resolve) => wss.close(() => resolve()))
      await new Promise((resolve) => server.close(() => resolve()))
    },
  }
}
