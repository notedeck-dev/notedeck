/**
 * 掲載用スクリーンショットに写す中身 — 架空のサーバー 2 つと架空のユーザー。
 * 実在のサーバー名・ユーザー・ノートを写さないために、ここに書いたものだけが画面に出る。
 * アバターと写真は assets/ (Fluent Emoji から作った絵。MIT)。
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const assetsDir = path.join(import.meta.dirname, 'assets')
export const images = Object.fromEntries(
  readdirSync(assetsDir).map((name) => [
    name,
    readFileSync(path.join(assetsDir, name)),
  ]),
)

const notif = (type, minutesAgo, extra) => ({
  id: `notif${String(100000 - minutesAgo).padStart(8, '0')}`,
  createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  type,
  ...extra,
})

const cast = ({ me, user, asset }, selfAvatar) => {
  const who = (id, username, name, avatar, extra = {}) =>
    user(id, username, name, { avatarUrl: asset(`avatar-${avatar}.png`), ...extra })
  return {
    self: who(me.id, me.username, me.name, selfAvatar),
    yuki: who('user0002', 'yuki', 'ゆき', 'rabbit_face'),
    sora: who('user0003', 'sora', 'そら', 'penguin', { isCat: true }),
    haru: who('user0004', 'haru', 'はる', 'fox'),
    kai: who('user0005', 'kai', 'かい', 'dog_face'),
    nagi: who('user0006', 'nagi', 'なぎ', 'panda'),
    fumi: who('user0007', 'fumi', 'ふみ', 'owl'),
    bot: who('user0008', 'tenki', 'お天気 bot', 'robot', { isBot: true }),
  }
}

/** 1 台目: 日常の雑談が流れるサーバー */
export function kumo(ctx) {
  const { note, file } = ctx
  const c = cast(ctx, 'cat_face')
  const photo = (name) => file(`photo-${name}.png`, 960, 540)
  const sunrise = photo('sunrise')
  const coffee = photo('hot_beverage')
  const sakura = photo('cherry_blossom')

  const walk = note(c.yuki, '朝の散歩。空がきれいだったので一枚 🌅', 2, {
    fileIds: [sunrise.id],
    files: [sunrise],
    reactions: { '❤': 14, '👍': 6, '🌅': 9 },
    reactionCount: 29,
    renoteCount: 3,
    repliesCount: 2,
  })
  const release = note(
    c.haru,
    '作っていたプラグイン、やっと公開できました 🎉\nノートをワンクリックでメモに残せます。',
    38,
    { reactions: { '🎉': 21, '👏': 12 }, reactionCount: 33, renoteCount: 8 },
  )
  const question = note(c.kai, 'デッキのカラム、みんな何本くらい並べてる?', 16, {
    repliesCount: 3,
    reactions: { '🤔': 4 },
    reactionCount: 4,
  })
  const notes = [
    walk,
    note(c.sora, 'コーヒーを淹れて、今日もゆっくり始めます ☕', 7, {
      fileIds: [coffee.id],
      files: [coffee],
      reactions: { '☕': 11, '👍': 4 },
      reactionCount: 15,
    }),
    note(c.self, 'リノート', 11, { text: null, renoteId: release.id, renote: release }),
    question,
    note(c.nagi, 'ホーム、通知、リスト、検索で 4 本。足りなくなったらプロファイルを分ける派です。', 14, {
      replyId: question.id,
      reply: question,
      reactions: { '👍': 7 },
      reactionCount: 7,
      myReaction: '👍',
    }),
    note(c.bot, '今日のお天気: 晴れ ☀️ のち くもり ☁️\n最高 18℃ / 最低 9℃', 22),
    note(c.fumi, '読みかけの本を今週こそ読み終える。**今週こそ。**', 27, {
      reactions: { '📚': 5, '💪': 8 },
      reactionCount: 13,
    }),
    note(c.yuki, '近所の桜が咲きはじめていました 🌸', 33, {
      fileIds: [sakura.id],
      files: [sakura],
      reactions: { '🌸': 18, '❤': 6 },
      reactionCount: 24,
    }),
    release,
    note(c.kai, '晩ごはん、何にしよう。', 52, {
      poll: {
        multiple: false,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        choices: [
          { text: 'カレー', votes: 12, isVoted: true },
          { text: 'パスタ', votes: 7, isVoted: false },
          { text: 'お鍋', votes: 9, isVoted: false },
        ],
      },
    }),
    note(c.sora, '今日はここまで。おやすみなさい 🌙', 70, {
      reactions: { '🌙': 10 },
      reactionCount: 10,
    }),
  ]
  const notifications = [
    notif('reaction', 3, { userId: c.yuki.id, user: c.yuki, note: notes[2], reaction: '🎉' }),
    notif('reply', 9, {
      userId: c.nagi.id,
      user: c.nagi,
      note: note(c.nagi, 'そのプラグイン、さっそく入れてみました!', 9, {
        replyId: release.id,
        reply: release,
      }),
    }),
    notif('follow', 15, { userId: c.fumi.id, user: c.fumi }),
    notif('renote', 24, {
      userId: c.haru.id,
      user: c.haru,
      note: note(c.haru, null, 24, { renoteId: walk.id, renote: walk }),
    }),
    notif('reaction', 31, { userId: c.sora.id, user: c.sora, note: notes[6], reaction: '💪' }),
    notif('mention', 40, {
      userId: c.kai.id,
      user: c.kai,
      note: note(c.kai, `@${ctx.me.username} 週末のオフ会、来られそう?`, 40),
    }),
    notif('followRequestAccepted', 55, { userId: c.haru.id, user: c.haru }),
    notif('pollEnded', 66, { userId: c.kai.id, user: c.kai, note: notes[9] }),
  ]
  const folder = (id, name) => ({
    id,
    createdAt: '2026-10-01T00:00:00.000Z',
    name,
    parentId: null,
    foldersCount: 0,
    filesCount: 3,
  })
  return {
    users: Object.values(c),
    notes,
    notifications,
    folders: [folder('folder01', '写真'), folder('folder02', 'アイコン')],
    files: [sunrise, coffee, sakura, photo('laptop')],
  }
}

/** 2 台目: 開発の話題が流れるサーバー */
export function hoshi(ctx) {
  const { note, file } = ctx
  const c = cast(ctx, 'frog')
  const laptop = file('photo-laptop.png', 960, 540)
  const tip = note(
    c.fumi,
    'カラムクエリで「画像つき」だけに絞ると、タイムラインがギャラリーになる。おすすめ。',
    44,
    { reactions: { '👍': 16, '💡': 9 }, reactionCount: 25, renoteCount: 5 },
  )
  const notes = [
    note(c.haru, '作業机を片づけたら捗る捗る 💻', 4, {
      fileIds: [laptop.id],
      files: [laptop],
      reactions: { '👍': 9, '✨': 5 },
      reactionCount: 14,
    }),
    note(c.nagi, '`cargo build` が通った。今日はもう勝ち。', 8, {
      reactions: { '🎉': 13, '🦀': 20 },
      reactionCount: 33,
      myReaction: '🦀',
    }),
    note(c.self, 'リノート', 13, { text: null, renoteId: tip.id, renote: tip }),
    note(c.kai, 'テーマを夜用に切り替えた。目にやさしい 🌙', 19, {
      reactions: { '🌙': 6 },
      reactionCount: 6,
    }),
    note(c.yuki, 'レビューありがとうございました! 直して出し直します 🙏', 26, {
      reactions: { '🙏': 4, '👍': 3 },
      reactionCount: 7,
    }),
    note(c.sora, 'ショートカットを覚えたらマウスに戻れなくなった。', 35, {
      reactions: { '⌨️': 11 },
      reactionCount: 11,
    }),
    tip,
    note(c.bot, '今日のお天気: くもり ☁️ ときどき 晴れ ☀️', 58),
    note(c.haru, 'リリースノートを書くのが一番むずかしい。', 75, {
      reactions: { '😆': 8 },
      reactionCount: 8,
    }),
  ]
  const notifications = [
    notif('reaction', 5, { userId: c.nagi.id, user: c.nagi, note: notes[2], reaction: '💡' }),
    notif('follow', 20, { userId: c.sora.id, user: c.sora }),
    notif('mention', 30, {
      userId: c.yuki.id,
      user: c.yuki,
      note: note(c.yuki, `@${ctx.me.username} 例の PR、見てもらえますか?`, 30),
    }),
  ]
  return { users: Object.values(c), notes, notifications }
}
