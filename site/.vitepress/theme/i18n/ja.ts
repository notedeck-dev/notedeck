// theme (ナビ・フッター・ランディング) の文言。ドキュメント本文は各言語の .md が持つ。
// `*Html` のキーは v-html で描画する (リンクや強調を含む段落)。中身は自前の固定文言だけ。
// ここの構造が正本で、他の言語はこの型に合わせる (#1145)

const ja = {
  nav: {
    docs: 'ドキュメント',
    why: '特長',
    features: '機能',
    download: 'ダウンロード',
    menu: 'メニュー',
    colorMode: 'カラーモード切り替え',
    language: '言語',
    top: 'ページの先頭へ',
  },
  release: {
    latest: '最新リリースを見る',
    released: (tag: string) => `${tag} をリリースしました`,
  },
  hero: {
    desc: 'あなたの Misskey が棲む、デッキ。',
    download: 'ダウンロード',
    tryGuest: 'ログインせずに試す',
    screenshotAlt: 'NoteDeck のデッキ画面 — カラムを横に並べたレイアウト',
    screenshotMobileAlt: 'スマホ版の NoteDeck — カラムを 1 枚ずつ表示',
    /** ヒーロー上端のティッカーに流すカラムの名前。正本は BuiltinColumnType */
    columns: [
      'ホーム',
      'ローカル',
      'ソーシャル',
      'グローバル',
      '通知',
      'メンション',
      '検索',
      'リスト',
      'アンテナ',
      'チャンネル',
      'チャット',
      'クリップ',
      'お気に入り',
      'ロール',
      'ドライブ',
      'ギャラリー',
      '絵文字',
      '連合',
      'チャート',
      'AI',
      'ウィジェット',
      'Play',
      'ページ',
      'API コンソール',
      'ストリーム',
      'プラグイン',
      'テーマ',
      'クエリ',
      'メモ',
      '実績',
    ],
  },
  keyFeatures: [
    {
      title: '全部のサーバーが、ひとつの画面に',
      lead: '通知・タイムライン・検索を',
      leadStrong: 'アカウント横断でまとめて一覧。',
    },
    {
      title: '見たノートは、手元に残る',
      lead: '流れてきたノートを、',
      leadStrong: 'アプリが自動で覚えている。',
    },
    {
      title: '軽くて、速い',
      lead: 'ブラウザではなく、',
      leadStrong: 'Rust 製のネイティブアプリ。',
    },
  ],
  getStarted: {
    title: 'NoteDeck をはじめる',
    download: { title: 'インストールする', button: 'ダウンロード' },
    docs: { title: '使い方を知る', button: 'ドキュメント' },
    store: { title: '着せ替えと拡張', button: 'ストア' },
    dev: { title: '開発に参加する', button: 'GitHub' },
  },
  notFound: {
    title: 'ページが見つかりません',
    desc: 'URL が変わったか、まだ無いページです。',
    home: 'トップへ',
    report: '問題を報告',
  },
  intro: {
    prev: '前のスクリーンショット',
    next: '次のスクリーンショット',
    title: '実は、これ「IDE」なんです',
    descHtml:
      'NoteDeck の正体は <strong>Misskey 統合デッキ環境</strong> (Integrated Deck Environment)。タイムラインを眺めるだけの「クライアント」ではなく、複数のサーバーを束ね、流れたノートを手元に残し、拡張や AI で自分の道具に育てていくための環境です。',
  },
  useCases: {
    title: 'こんな使い方ができます',
    items: [
      { label: 'Multi', title: '複数のサーバーを掛け持ちし、通知とタイムラインをまとめて追う' },
      { label: 'Keep', title: '流れたノートを手元に残し、あとから全文検索で掘り返す' },
      { label: 'Watch', title: 'ログインせずに、公開タイムラインやカスタム絵文字を眺める' },
      { label: 'Hack', title: 'API を覗き、プラグインや AI でデッキを自分の道具に育てる' },
    ],
  },
  free: {
    title: 'NoteDeck はずっと無料でオープン',
    desc: 'NoteDeck は AGPL-3.0 で公開されているオープンソースソフトウェアです。誰でも無料で使え、ソースコードを読み、手を入れられます。本家と同じ Vue 3 + TypeScript なので、Misskey のコードが読める人ならそのまま読めます。',
    github: 'View GitHub',
    sponsor: 'Sponsor',
  },
  features: {
    title: '機能',
    desc: 'デッキとしての基本と、デスクトップならではの道具。',
    deck: {
      chip: 'デッキ UI',
      title: '自由に並べる、自分だけのレイアウト',
      body: 'ホーム・ローカル・通知・検索・リスト・アンテナ・チャンネル・チャット — あらゆるカラムを横に並べて一覧。幅はドラッグで自由に調整、並びは「プロファイル」として保存してワンクリックで切り替え。',
      list: [
        '40 種類以上のカラムタイプ',
        '複数アカウントの通知・検索を統合表示',
        'カラムをポップアウトして別ウィンドウ化',
        'PiP（常に手前の小窓）でマルチモニター活用',
      ],
    },
    offline: {
      chip: 'オフラインでも',
      title: '流れたノートも、ここに残る',
      body: 'タイムラインに流れてきたノートは自動でローカル SQLite に蓄積。サーバーからノートが消えても、連合が切れても、手元のデータは残り続けます。',
      list: [
        '全文検索で過去のノートを一瞬で発見',
        'オフラインモード切り替えでバッテリー節約',
        'DB ファイルのコピーで丸ごとバックアップ',
        'サーバーが消えても投稿は手元に残る',
      ],
    },
    security: {
      chip: 'あんしん',
      title: 'ログイン情報は、OS が守る',
      body: 'アカウントの鍵になるトークンは、ブラウザ内保存ではなく OS のキーチェーン（macOS Keychain / Windows 資格情報マネージャーなど）に暗号化して保管。アプリの中に平文で置かない設計です。',
      list: [
        'OS のキーチェーンで暗号化保管',
        '使い終わったトークンはメモリからも消去',
        'ローカル API は外部サイトからのアクセスを遮断',
      ],
      policyHtml:
        '対策の詳細は <a href="https://github.com/notedeck-dev/notedeck/blob/main/SECURITY.md">SECURITY</a> で公開',
    },
  },
  more: {
    keyboard: {
      title: 'キーボードで完結',
      body: 'コマンドパレット（Ctrl+K）で 30 以上のコマンドを検索・実行。キーバインドは全部カスタマイズ可能。',
    },
    forks: {
      title: 'フォークにも対応',
      body: 'Misskey 本家と、Misskey を名乗り続けるフォークに対応。サーバー種別は自動判別、独自タイムラインもそのまま使えます。',
    },
    appearance: {
      title: '見た目は自分好みに',
      body: 'Misskey のテーマがそのまま使えて、デッキの壁紙も設定可能。ダーク/ライト自動切り替え、ジェスチャ操作、OS ネイティブ通知にも対応。',
    },
  },
  ide: {
    title: 'IDE としての顔',
    desc: '閉じた箱ではなく、開いた箱。出荷時の機能で終わらず、使う人の手で広がっていくために。',
    store: {
      title: 'ストアで、着せ替えと機能追加',
      strong: 'プラグイン・テーマ・ウィジェットをワンクリックで。',
      bodyHtml:
        '専用ストア <a href="https://store.notedeck.io">MisStore</a> から直接インストールして、アカウントごとに ON/OFF。AiScript エディタとライブプレビューも内蔵し、自作したものはその場で動きます。',
    },
    ai: {
      title: 'AI が、デッキに棲む',
      strong: '要約も投稿もリアクションも、頼める相棒。',
      body: 'AI チャット専用カラムに加え、ノートメニューから直接 AI アクション。書き込む前には必ず確認してくれるので勝手には動きません。留守の間の定期チェックも。Anthropic / OpenAI / xAI / Google / OpenRouter などから自由に選べます。使うかどうかは任意 — 自分の API キーを繋いだときだけ有効になり、無くても他の機能はすべて使えます。',
    },
    extend: {
      title: '自分で拡張できる',
      strong: '新しいコマンドを書けば、その場でデッキの機能になる。',
      body: 'AiScript で書いたコマンドは即コマンドパレットに載り、AI のツールとしても使える。翻訳・天気・GitHub など外部のサービスも取り込めます。鍵が要るサービスも安全に登録でき、中身が AI に見られることはありません。',
    },
  },
  download: {
    title: 'ダウンロード',
    desc: 'お使いの環境に合わせてインストール',
    comingSoon: 'Coming soon',
    unsigned:
      'Windows / macOS 版のインストーラはまだコード署名なしで配布しているため、初回起動時に「発行元不明」の警告が出ます。Windows は Microsoft Store から入れると警告は出ません。',
    unsignedLink: '警告をなくすために、協力をお願いしています',
    packageManagers: 'パッケージマネージャー',
    copied: 'copied!',
    clickToCopy: 'click to copy',
    storeTitle: '警告なしで、ストアから届けるために',
    storeLead:
      '署名の警告をなくすのも、ストアで配るのも、残っているのは手続きです。力を貸してください。',
    star: {
      title: 'GitHub で Star をつける',
      body:
        'Windows の無料コード署名は、認知度不足で見送りになりました。Star が増えれば再申請できます。',
      button: 'GitHub で Star',
    },
    beta: {
      title: 'ベータテスター募集',
      body:
        'Google Play の公開には、12 名以上が 14 日間続けて参加するテストが必要です。',
      button: 'テスターに応募',
    },
    sponsor: {
      title: '開発を支援する',
      body:
        'Google Play と Apple の開発者アカウント費用にあてます。macOS の警告をなくすのにも必要です。',
      button: 'GitHub Sponsor',
    },
  },
}

export type Messages = typeof ja

export default ja
