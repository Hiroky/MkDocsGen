---
title: 設定
order: 2
---

設定はプロジェクトルートの `mkdocsgen.yml` に書きます。必須は `site.title` のみです。

## 最小例

```yaml
site:
  title: My Docs
```

## 主なキー

| キー | 説明 |
| --- | --- |
| `site.title` / `description` / `base_url` / `copyright` | サイト名・説明・公開ベースURL・フッターのコピーライト |
| `docs_dir` / `output_dir` | 入力・出力ディレクトリ（既定: `docs` / `site`） |
| `nav` | ナビの明示順（省略時はディレクトリから自動構築） |
| `exclude` | glob 形式の除外パターン |
| `theme` | オーバーライドDIR・初期テーマ・追加CSS・logo / favicon |
| `markdown.allow_html` | 生HTMLの許可（既定: `true`） |
| `markdown.breaks` | 段落内の通常改行を `<br>` にする（既定: `true`） |
| `pydoc.source_dirs` | `::: pydoc` のモジュール探索パス |
| `plugins` | ローカル ESM プラグイン一覧 |
| `serve.port` | 開発サーバーのポート |

詳細なスキーマは [設定リファレンス](../reference/config.md) を参照してください。

## ナビゲーション

`nav` を省略すると `docs/` の構造から自動でツリーを作ります。`nav` に列挙したパスは先頭に固定され、未列挙のページは末尾に自動追加されます。存在しないパスを指定するとビルドエラーになります。

セクションの階層をサイドバーに残すときは、個別ページではなくディレクトリ（末尾 `/`）を指定します。ページ単位で列挙すると、そのページだけが取り出されて階層が潰れる点に注意してください。

```yaml
nav:
  - title: ホーム
    path: index.md
  - title: ガイド
    path: guide/
  - title: サンプル
    path: samples/
```

## 環境変数の展開

`mkdocsgen.yml` の文字列値には環境変数を埋め込めます。同じ設定ファイルを、開発環境・CI・公開環境で使い分けられます。

```yaml
site:
  title: '${SITE_TITLE:-My Documentation}'
  base_url: '${SITE_BASE_URL:-/}'
docs_dir: '${DOCS_ROOT:-content}/docs'
output_dir: '${OUTPUT_DIR:-site}'
theme:
  default_mode: '${THEME_MODE:-auto}'
```

```bash
# .env（mkdocsgen.yml と同じディレクトリ）
SITE_TITLE=Internal Documentation
SITE_BASE_URL=/manual/
OUTPUT_DIR=build/site
```

```bash
SITE_TITLE='CI Documentation' npx mkdocsgen build
```

この例では `site.title` は `CI Documentation`、`site.base_url` は `/manual/`、`output_dir` は `build/site` になります。

### 書き方

| 書き方 | 意味 |
| --- | --- |
| `${VAR}` | `VAR` の値。未設定ならエラー（空文字は空文字のまま） |
| `${VAR:-default}` | `VAR` が未設定または空文字なら `default` |
| `$${VAR}` | 展開せず、文字どおり `${VAR}` を残す |

- 文字列の一部にも書けます（例: `'${ASSET_DIR:-assets}/custom.css'`）
- `#` や `:` を含む式は YAML の解釈とぶつからないよう、クォートで囲むことを推奨します
- 展開されるのは文字列値だけです。キー名、数値、真偽値は変わりません

### 値の優先順位

1. コマンド実行時のシェル / CI の環境変数（空文字も「設定済み」として扱います）
2. `mkdocsgen.yml` と同じディレクトリの `.env`
3. `${VAR:-default}` のデフォルト値（1・2 が未設定または空文字のときだけ）

### serve 中の再読込

- `mkdocsgen serve` 中に `mkdocsgen.yml` の式やデフォルト値を変えると、再ビルドに反映されます
- `.env` や外部の環境変数の変更は、`serve` を再起動するまで反映されません
- `output_dir` や（`--port` 未指定時の）`serve.port` の変更は再起動が必要です。保存するとエラーが通知され、直前のサイトの配信が続きます

### 注意事項

- 数値や真偽値には変換しません。`serve.port: '${PORT:-3000}'` は文字列になり型エラーです。ポートを切り替える場合は `--port` を使ってください
- 無効化中のプラグインの `options` も展開されます。未設定の可能性がある変数にはデフォルト値を付けてください
- 展開は秘密情報の管理機構ではありません。`site.title` などに入れた値は生成 HTML に含まれます。Confluence のパスワードは従来どおり `CONFLUENCE_PASSWORD` 環境変数で指定し、`options.password` には書けません（`${...}` を使っても不可）
- `.env` は Git の管理対象から外してください
- `--clean` を使う場合、`output_dir` が空文字にならないよう必須変数か空でないデフォルト値を使ってください（プロジェクトルートを指す出力先は `--clean` で拒否されます）
