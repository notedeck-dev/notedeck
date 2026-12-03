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
      icon: '🗂️',
      title: '全部のサーバーが、ひとつの画面に',
      lead: '通知・タイムライン・検索を',
      leadStrong: 'アカウント横断でまとめて一覧。',
      body: 'misskey.io、にじみす、すしすきー — 何鯖使っていても、ひとつのデッキにまとめて把握。カラムごとに別のアカウントを割り当てる使い方は、本家 Web のデッキにはできません。',
    },
    {
      icon: '💾',
      title: '見たノートは、手元に残る',
      lead: '流れてきたノートを、',
      leadStrong: 'アプリが自動で覚えている。',
      body: '流れたタイムラインはローカル DB に自動保存。「あのノートどこだっけ？」も全文検索で一瞬。電波がなくても読み返せて、サーバーから消えても手元には残ります。',
    },
    {
      icon: '⚡',
      title: '軽くて、速い',
      lead: 'ブラウザではなく、',
      leadStrong: 'Rust 製のネイティブアプリ。',
      body: 'コールドスタートは 1 秒未満、トレイからの復帰は一瞬。スクロールはなめらか、バッテリーにも優しい。開きっぱなしのブラウザタブや重いランタイムとは無縁です。',
    },
  ],
  getStarted: {
    title: 'NoteDeck をはじめる',
    download: { title: 'インストールする', button: 'ダウンロード' },
    docs: { title: '使い方を知る', button: 'ドキュメント' },
    store: { title: '着せ替えと拡張', button: 'ストア' },
    dev: { title: '開発に参加する', button: 'GitHub' },
  },
  intro: {
    title: '実は、これ「IDE」なんです',
    descHtml:
      'NoteDeck の正体は <strong>Misskey 統合デッキ環境</strong> (Integrated Deck Environment)。タイムラインを眺めるだけの「クライアント」ではなく、複数のサーバーを束ね、流れたノートを手元に残し、拡張や AI で自分の道具に育てていくための環境です。',
    tip: 'NoteDeck はサーバーを持たない「クライアント」です。アカウントは misskey.io などの Misskey サーバーで作り、NoteDeck にはそのアカウントでログインします。インストールするのは手元の端末だけです。',
  },
  guest: {
    title: 'ログインせずに、試せます',
    lead: 'ゲストアカウントを追加すれば、アカウント登録なしで公開コンテンツを閲覧できます。',
    canLabel: 'できること',
    cannotLabel: 'できないこと',
    can: [
      '公開タイムライン（ローカル・グローバルなど）の閲覧',
      'チャンネル・ギャラリー・ページなど公開コンテンツの閲覧',
      'サーバー情報・カスタム絵文字・連合チャートの観察',
      'テーマやウィジェットなどローカルツールの利用',
    ],
    cannot: [
      '投稿・リアクション・フォロー',
      '通知の受信',
      'ドライブ・リスト・アンテナ・クリップの操作',
    ],
    foot: '閲覧できる範囲は各サーバーの公開設定に従います。やめるときは「ゲストを削除」するだけ — アカウント登録もメールアドレスも要りません。',
  },
  servers: {
    title: '本家でも、フォークでも、どの鯖でも',
    desc: 'Misskey 本家と、Misskey を名乗り続けるフォークに対応。サーバー種別は自動で判別し、フォーク独自のタイムラインもそのまま使えます。複数のサーバーのアカウントを 1 つのデッキに並べられるので、鯖を移っても、増やしても、見る場所は変わりません。',
    forkTitle: 'あなたの鯖の独自機能を、NoteDeck に',
    forkBodyHtml:
      'フォークごとの違いは<strong>アダプター</strong>が引き受けます。使えない独自機能があれば教えてください（対象は Misskey を名乗り続けるフォーク）。',
    forkButton: '対応を依頼する',
    forkDocsButton: '対応状況を見る',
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
    bossKey: {
      title: 'Boss Key & Quick Note',
      body: 'Ctrl+Shift+B でウィンドウを一瞬で隠す。Ctrl+Alt+N でどの画面からでも即投稿。グローバルホットキーはデスクトップならでは。',
    },
    mfm: {
      title: 'MFM も数式も',
      body: 'Misskey 独自の文字装飾 (MFM) に全構文対応。数式（KaTeX）やコードのハイライトもきれいに表示します。',
    },
    preview: {
      title: 'URL を貼るだけでプレビュー',
      body: 'YouTube・Spotify・ニコ動・Pixiv・Amazon など 16 サイトの専用プレビュー対応。リンクを貼るだけでリッチに展開。',
    },
    forks: {
      title: 'フォークにも対応',
      body: 'Misskey 本家と、Misskey を名乗り続けるフォークに対応。サーバー種別は自動判別、独自タイムラインもそのまま使えます。',
    },
    appearance: {
      title: '見た目は自分好みに',
      body: 'Misskey のテーマがそのまま使えて、デッキの壁紙も設定可能。ダーク/ライト自動切り替え、ジェスチャ操作、OS ネイティブ通知にも対応。',
    },
    ads: {
      title: 'サーバーとの共生',
      body: 'サーバー広告を正しく表示する数少ないサードパーティクライアント。表示頻度もサーバーの設定に準拠します。',
    },
    data: {
      title: 'データはあなたのもの',
      body: 'DB ファイルのコピーで丸ごとバックアップ。設定のエクスポート/インポートも。ログアウト後もデータ保持を選べます。',
    },
    perf: {
      title: '軽さを選べる',
      body: '省メモリから高パフォーマンスまでプリセットで切り替え。フレームレートは端末に合わせて自動最適化。',
    },
  },
  ide: {
    title: 'IDE としての顔',
    desc: '閉じた箱ではなく、開いた箱。出荷時の機能で終わらず、使う人の手で広がっていくために。',
    store: {
      title: 'ストアで、着せ替えと機能追加',
      strong: 'プラグイン・テーマ・ウィジェットをワンクリックで。',
      bodyHtml:
        '専用ストア <a href="https://store.notedeck.io">misstore</a> から直接インストールして、アカウントごとに ON/OFF。AiScript エディタとライブプレビューも内蔵し、自作したものはその場で動きます。',
    },
    ai: {
      title: 'AI が、デッキに棲む',
      strong: '要約も投稿もリアクションも、頼める相棒。',
      body: 'AI チャット専用カラムに加え、ノートメニューから直接 AI アクション。書き込む前には必ず確認してくれるので勝手には動きません。留守の間の定期チェックも。Anthropic / OpenAI / xAI / Google / OpenRouter などから自由に選べます。使うかどうかは任意 — 自分の API キーを繋いだときだけ有効になり、無くても他の機能はすべて使えます。',
    },
    inspect: {
      title: '中身が、ぜんぶ見える',
      strong: 'Misskey の裏側を、そのまま観察できる。',
      body: 'サーバーとのやり取りをリアルタイムで覗けるインスペクタや、ノートの生データ（Raw JSON）ビューを内蔵。機密フィールドは自動マスク。Misskey の仕組みを学ぶ最短ルートです。',
    },
    extend: {
      title: '自分で拡張できる',
      strong: '新しいコマンドを書けば、その場でデッキの機能になる。',
      body: 'AiScript で書いたコマンドは即コマンドパレットに載り、AI のツールとしても使える。翻訳・天気・GitHub など外部のサービスも取り込めます。鍵が要るサービスも安全に登録でき、中身が AI に見られることはありません。',
    },
    grow: {
      title: 'AI と一緒に育つ',
      strong: '使うほど、自分専用の道具に育っていく。',
      body: 'テーマ・キーバインドから AI 自身のペルソナまで、AI が会話から直接編集。カラム追加やアカウント切替などの UI 操作も代行し、操作した場所は光って見える。覚えたことは次の会話にも引き継がれます。',
    },
    api: {
      title: '外部からも動かせる',
      strong: '物理ボタンも CLI も AI も、同じ入口から。',
      body: 'ローカル API でデッキを丸ごと操作 — 投稿もタイムライン取得もカラム操作も。ブラウザ・Raycast・Obsidian・Stream Deck から AI エージェントまで、一度書けばどこからでも呼べます。',
    },
  },
  developers: {
    title: '開発者のみなさんへ',
    desc: 'NoteDeck はオープンソース (AGPL-3.0)。本家と同じ Vue 3 + TypeScript なので、本家のコードが読める人ならそのまま読めます。',
    device: {
      label: '手元の端末',
      desc: 'OS 統合 + クライアント層。ウィンドウ、トレイ、OS 通知、キーチェーン、自動更新。WebView は手元の Rust とだけ話し、データ系の呼び出しは notecore へ、AI 系の呼び出しは notemaid へ渡します。',
    },
    frontend: {
      label: 'フロントエンド',
      desc: 'デッキの UI。コアがどこで動いているかを知りません。',
      vaporTag: 'Vapor 準備済み',
    },
    remote: {
      label: 'AI のプロセス',
      desc: 'AI (エージェントループ / HEARTBEAT) はいつも別プロセス。既定ではアプリが起動して一緒に終わります。ログイン時タスクとして常駐させれば、アプリを終了しても HEARTBEAT が続きます。データは端末に残り、notemaid はノートの DB を開きません。',
    },
    core: {
      label: 'コア',
      desc: 'Tauri に依存しないデータ面。キャッシュ DB、クエリランタイム、Vault、設定、認可。「端末が 1 台も繋がっていなくても意味を持つ処理」だけを持ち、AI は知りません。notemaid が借りるのは Vault / 認可 / 設定だけです。',
    },
    client: {
      label: 'Misskey クライアント',
      desc: 'Misskey API、WebSocket ストリーミング、SQLite (FTS5)。NoteDeck 固有のことは知らず、ライブラリとしても CLI としても単体で動きます。',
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
      'デスクトップ版の「発行元不明」警告も、Google Play / App Store への正式配布も、残っているのは技術ではなく手続きの壁です。プロジェクトが知られていることと、開発者アカウントの費用。コミュニティの皆さんと一緒に越えたいと思っています。',
    star: {
      title: 'GitHub で Star をつける',
      body: 'Windows 向けの OSS 無料コード署名（SignPath Foundation）には 2026 年 11 月に申請しましたが、プロジェクトの認知度がまだ足りないとして見送りになりました。審査で見られるのは GitHub の Star や fork、外部での紹介や言及で、認知が広がれば再申請できます。クリック 1 回でできる、いちばん手軽な後押しです。',
      button: 'GitHub で Star',
    },
    beta: {
      title: 'ベータテスター募集',
      body: 'Google Play は、2023 年 11 月 13 日以降に作成した個人開発者アカウントに製品版アクセスを与える条件として、12 名以上が 14 日間続けて参加するクローズドテストを求めています。実機での動作確認やフィードバックにご協力いただける方を募集しています。',
      button: 'テスターに応募',
    },
    sponsor: {
      title: '開発を支援する',
      body: 'Google Play（登録費 $25）/ Apple Developer Program（$99/年）のアカウント費用、テスト機材の調達、継続的な配布作業の維持にあてさせていただきます。macOS の Gatekeeper 警告をなくす公証（notarization）にも、同じ Apple Developer Program が要ります。',
      button: 'GitHub Sponsor',
    },
  },
}

export type Messages = typeof ja

export default ja
