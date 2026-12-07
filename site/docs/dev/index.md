# 拡張とは

NoteDeck は入れた機能を使うだけでなく、自分で機能を足せます。足せるものは 5 種類あり、それぞれ役割と書く言語が違います。

| 種類 | 何をするもの | 書くもの |
|---|---|---|
| [プラグインをつくる](/docs/dev/plugin) | ノートやユーザーへの操作を足す。投稿の書き換え、コマンドの追加 | AiScript |
| [ウィジェットをつくる](/docs/dev/widget) | 小さな UI を置く。時計、集計、外部データの表示 | AiScript |
| [テーマをつくる](/docs/dev/theme) | 配色を変える | JSON5 |
| [カラムクエリを書く](/docs/dev/query) | カラムに流れるノートを絞り込む | AiScript のサブセット |
| [スキルを書く](/docs/dev/skill) | AI の振る舞いを決める | Markdown |

迷ったときは「何を変えたいか」で選びます。**見た目**ならテーマ、**流れてくるもの**ならカラムクエリ、**操作**ならプラグイン、**画面に置くもの**ならウィジェット、**AI の応答**ならスキルです。

::: tip 作成と編集は開発者モード
5 種類とも、ストアから入れる・ON/OFF する・消すのは誰でもできますが、**新しく作る・中身を編集する**入口は[開発者モード](/docs/#開発者モード)で開放されます。新規インストールでは既定でオフです。
:::

## 3 つの作り方

**AI に作らせる** — 一番早い方法です。先に [MisStore](https://store.notedeck.io) から作者スキル（プラグイン / ウィジェット / テーマ / クエリ / スキルの各 author スキル。AiScript の文法リファレンスなど組になるスキルも一緒に）を入れておき、AI カラムで「〇〇するプラグインを作って」と頼むと、AI が書いて検証してから保存します。書き方を知らなくても動くものが手に入ります。テーマを作らせるには、[権限](/docs/ai/guide#権限)でテーマの書き込みを許可しておきます（既定ではオフ）。

**手で書く** — 「ファイル → 設定フォルダを開く」で設定フォルダを開き、テキストエディタで直接書けます。開発者モードならアプリ内のエディタからも編集できます。VS Code を使うなら [notedeck-vscode](https://github.com/notedeck-dev/notedeck-vscode) で、設定フォルダを開く・NoteDeck で検証する・編集を動いている NoteDeck に送る・capability を実行する、を VS Code から行えます（AiScript のハイライトは公式の [aiscript-vscode](https://github.com/aiscript-dev/aiscript-vscode) を入れます）。

**ストアから入れて改造する** — [ストア](/docs/guide/store)から入れたものをそのまま編集できます。動いているものを起点にするのが、ゼロから書くより確実です。編集したものには履歴が残り、前の版に戻せます。

## どこに置かれるか

拡張はすべて設定フォルダの中のファイルです。アカウント情報とは別に保存され、[バックアップを取る](/docs/config/backup)の対象になります。ファイルの場所と役割は[設定ファイルを読み書きする](/docs/config/files)を参照してください。プラグインとウィジェットが `Mk:save` で残す値だけは、ファイルではなくアプリ内の保存領域にあり、バックアップには入りません。

5 種類とも、入れたものは**全アカウント用**と**アカウントごと**のプールに分けて管理します（ライブラリに置いただけで、どこでも使っていない状態もあります）。特定のサーバーでだけ使うプラグインを、他のアカウントに影響させずに有効化できます。

## 配る

作ったものは [MisStore](https://store.notedeck.io) で配布できます。提出の手順とキュレーションの基準は MisStore 側のドキュメント（[提出のしかた](https://github.com/notedeck-dev/misstore/blob/main/CONTRIBUTING.md) / [書式リファレンス](https://github.com/notedeck-dev/misstore/blob/main/docs/registry-format.md)）を参照してください。テーマは NoteDeck 固有の形式ではないため、素の Misskey にもそのまま配れます。

## 本体の開発に参加する

拡張ではなく NoteDeck 本体（Vue 3 + TypeScript / Rust）に手を入れるなら、リポジトリの [CONTRIBUTING](https://github.com/notedeck-dev/notedeck/blob/main/CONTRIBUTING.md) から。全体の構成は [ARCHITECTURE](https://github.com/notedeck-dev/notedeck/blob/main/ARCHITECTURE.md)、日々の手引きは [DEVELOPMENT](https://github.com/notedeck-dev/notedeck/blob/main/DEVELOPMENT.md) にあります。
