---
title: 設定スキーマ
order: 11
---

`mkdocsgen.yml` の全体像です。コメントは説明用で、実ファイルでは `#` コメントが使えます。

```yaml
site:
  title: My Documentation
  description: ""
  base_url: /
  # copyright: "© 2026 Example Inc."

docs_dir: docs
output_dir: site

nav: []
  # - title: ホーム
  #   path: index.md
  # - title: ガイド
  #   path: guide/          # 末尾 / でセクション階層を保持
exclude: []

theme:
  overrides_dir: theme_overrides
  default_mode: auto
  custom_css: []
  # logo: brand/logo.svg
  # favicon: brand/favicon.ico

markdown:
  allow_html: true
  breaks: true

pydoc:
  source_dirs: []

plugins: []
  # - path: ./plugins/example.mjs
  #   options:
  #     key: value

serve:
  port: 3000
```

## 補足

- バリデーションは zod で行い、未知キーや型不一致はキーパス付きでエラーになります
- 相対パス（`docs_dir` / `output_dir` / `theme.overrides_dir` / プラグイン path / `pydoc.source_dirs`）は設定ファイルの場所を基準に解決されます
- `nav` に存在しない Markdown パスを書くとビルドエラーです

- 文字列値の `${VAR}` / `${VAR:-default}` は検証前に環境変数で展開されます（下記）

## 環境変数の展開

YAML をパースした後、zod による検証の前に、すべての文字列値（オブジェクトの値・配列要素・プラグインの `options` の入れ子を含む）を展開します。キー名・数値・真偽値・null は変更しません。

### 構文

| YAML の文字列 | 変数の状態 | 結果 |
| --- | --- | --- |
| `${VAR}` | `VAR=hello` | `hello` |
| `prefix/${VAR}/suffix` | `VAR=hello` | `prefix/hello/suffix` |
| `${VAR}` | 未定義 | エラー |
| `${VAR}` | 空文字 | 空文字 |
| `${VAR:-fallback}` | 未定義・空文字 | `fallback` |
| `${VAR:-fallback}` | `VAR=0` / `VAR=false` | `0` / `false`（文字列） |
| `${VAR:-}` | 未定義・空文字 | 空文字 |
| `$${VAR}` / `$${VAR:-x}` | 任意 | `${VAR}` / `${VAR:-x}`（リテラル） |
| `$VAR`, `$$`, `$100`, `%VAR%` | 任意 | 変更なし |
| `${A}` | `A=${B}` | `${B}`（再展開しない） |

- 変数名は `[A-Za-z_][A-Za-z0-9_]*`。大文字小文字の扱いは OS に従います（Windows は区別しない）
- デフォルト値は `:-` の直後から最初の `}` までのリテラルです。空白・コロン・スラッシュを含められ、トリムしません
- 入れ子（`${A:-${B}}`）、デフォルト値中の `{`、`${VAR-x}` / `${VAR:?x}` などのシェル演算子、空の変数名、閉じ括弧の欠落はエラーです
- 展開は左から一度だけ行い、挿入した値は再解釈しません。値に改行や YAML 構文が含まれても設定構造は変わりません
- 数値・真偽値への型変換はしません。スキーマのデフォルト値は展開後に適用されます（キーの欠落と空文字の式は別扱い）
- YAML エイリアスによる循環参照と、128 段を超えるネストはエラーです

### 値の優先順位

1. コマンド実行時の OS / シェル / CI の環境変数（空文字も設定済み）
2. `mkdocsgen.yml` と同じディレクトリの `.env`
3. `${VAR:-default}` のデフォルト値
4. いずれも無い `${VAR}` はエラー

### エラー表示

| ケース | メッセージ例 |
| --- | --- |
| 未定義 | `site.title: 環境変数 SITE_TITLE が未設定です` |
| 構文不正 | `plugins[0].options.space: 環境変数の参照構文が不正です` |
| 循環参照 | `plugins[0].options.self: 設定に循環参照があります` |
| `.env` 読込不能 | `.env の読み込みに失敗しました: /project/.env (EACCES)` |
| 型不一致 | `serve.port: Invalid input: expected number, received string` |
| serve 中の出力先変更 | `output_dir: 開発サーバーの再起動が必要です` |

エラーには設定パスと変数名だけを含め、変数の値や式の本文は表示しません。

### 公開 API と互換性

- `loadConfig(configPath)` も `.env` を参照して展開しますが、`process.env` は変更しません
- `runBuild()` と `mkdocsgen build` / `serve` は従来どおり `.env` の値を未設定の `process.env` に反映し、プラグインから参照できます
- 既存の設定に `${...}` を文字どおり書いていた場合は、`$${...}` へ書き換えてください

利用ガイド側の説明は [設定](../guide/configuration.md) も参照してください。
