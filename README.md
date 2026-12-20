# Talk サイトプラグイン（Siki）

Siki で [Talk](https://talk.jp/)（talk.jp）の掲示板を閲覧・書き込みするためのサイトプラグインです。

> **注意**: サイトプラグインは Siki 本体と同じ権限で動作します。このプラグインが行うのは、talk.jp の板・スレッドの取得および書き込み API への通信だけです。ファイル操作、子プロセスの起動、talk.jp 以外への通信はしません。

## 導入

Siki の「設定 › BBSMenu › サイトプラグイン」の「登録一覧」から「Talk」を導入します。

以前の Siki に内蔵されていた Talk の対応は、このプラグインに置き換わりました。内蔵の対応で保存したログは、このプラグインでもそのまま読めます。

## 対応する URL

| URL | 開くもの |
| --- | --- |
| `https://talk.jp/boards/<板>` | 板のスレッド一覧 |
| `https://talk.jp/boards/<板>/<番号>` | スレッド |
| `https://talk.jp/boards/<板>/<番号>/<レス番号>`、`…/<開始>-<終了>` | スレッドの指定したレス（範囲は先頭のレス） |
| `https://classic.talk-platform.com/<板>`、`…/<板>/<番号>…` | talk.jp の同じ板やスレッド |

## 動作

- 板とスレッドのページに埋め込まれたデータ（Next.js の `__NEXT_DATA__`）を読みます。
- スレッド一覧には、スレッドの画像があればサムネイルを付けます。
- スレッドは毎回すべてのレスを取得します。過去ログまたは閉鎖されたスレッドは過去ログとして表示します。
- 削除されたレスは、名前と本文を「deleted」として表示します。
- レスの書き込みとスレッドの作成は talk.jp の JSON API を使います。初回書き込み時は投稿前の確認を表示し、Cloudflare Turnstile 認証が必要な場合（HTTP 401）は Siki の内蔵ブラウザを開きます。ログインが必要な板ではログインメニューから Talk にサインインできます。

## 開発

Node.js 20 以降が必要です。

| コマンド | 内容 |
| --- | --- |
| `npm test` | `test/` の試験を実行します。手で書いた小さな HTML を使い、ネットワークには接続しません。 |
| `npm run typecheck` | TypeScript の型を検査します。 |
| `npm run build` | `dist/index.js` を作ります。 |
| `npm run validate` | ビルドしたうえで、package.json と `dist/index.js` を Siki と同じ規則で検査します。 |
| `npm run pack` | 配布用の `release/talk-<version>.siki-site.zip` を作り、SHA-256 を表示します。 |

`v1.0.0` のようなタグを push すると、GitHub Actions（`release.yml`）が zip を作って Release に添付します。新しい版は、登録一覧（[sikiapp/siki-site-plugins](https://github.com/sikiapp/siki-site-plugins)）の `index.json` の `versions` に追加します。

SDK は npm の [`@romtenma/siki-site-plugin-sdk`](https://www.npmjs.com/package/@romtenma/siki-site-plugin-sdk) を使います。プラグインが SDK から使うのは型だけで、`dist/index.js` には `src/index.ts` のコードだけが入ります。

## ライセンス

MIT
