import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import type { ZodIssue } from "zod";
import { captureConfigEnvironment, ProjectEnvReadError, type ConfigEnvironment } from "./env.js";
import { EnvExpansionError, expandConfigEnvironment } from "./expand-env.js";
import { rawConfigSchema, type ResolvedConfig } from "./schema.js";

/**
 * 設定と、その展開に使った環境スナップショットの組
 */
export interface LoadedConfig {
  /** 検証・パス解決済みの設定 */
  readonly config: ResolvedConfig;
  /** 設定の展開に使った環境（serveの再読込やプラグイン向け反映で再利用する） */
  readonly environment: ConfigEnvironment;
}

/**
 * 設定読込で発生するエラー。CLIはこのメッセージをそのまま表示して終了コード1にする
 */
export class ConfigError extends Error
{
  /**
   * ConfigErrorを生成する
   */
  constructor(message: string)
  {
    // Errorのメッセージとスタックを正しく初期化する
    super(message);
    this.name = "ConfigError";
  }
}

/**
 * zodのissue一覧を「キーパス: メッセージ」形式の複数行文字列に整形する
 */
function formatZodIssues(issues: ZodIssue[]): string
{
  // 例: "site.title: Invalid input: expected string, received undefined"
  return issues.map((issue) => {
    // 未知キーはissue.keysに実キー名が入るため、メッセージから拾えるようにする
    const keyPath = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `${keyPath}: ${issue.message}`;
  }).join("\n");
}

/**
 * 設定ファイルを読み込み、検証・パス解決済みのResolvedConfigを返す（process.envは変更しない）
 */
export function loadConfig(configPath: string): ResolvedConfig
{
  // 公開APIとしての契約（引数・戻り値）は維持し、環境スナップショットは呼び出し元へ出さない
  return loadConfigWithEnvironment(configPath).config;
}

/**
 * 設定ファイルを読み込み、環境変数を展開・検証して、設定と環境スナップショットを返す
 * （内部利用向け。environmentを渡すと.envを読み直さずにそのスナップショットで展開する）
 */
export function loadConfigWithEnvironment(configPath: string, environment?: ConfigEnvironment): LoadedConfig
{
  // 相対パスでも安定して扱えるよう、まず絶対パスへ正規化する
  const absPath = path.resolve(configPath);

  // ファイルが存在しない場合はinitの実行を促すエラーにする（仕様書2.8）
  if (!fs.existsSync(absPath)) {
    throw new ConfigError(
      `設定ファイルが見つかりません: ${absPath}\n` +
      `mkdocsgen init を実行して雛形を生成してください`
    );
  }

  // YAMLをパースする。構文エラー時は行番号付きで報告する（yamlパッケージのlinePosを使用）
  const source = fs.readFileSync(absPath, "utf-8");
  let raw: unknown;
  try {
    raw = YAML.parse(source);
  } catch (error) {
    // YAMLParseErrorなら行・列を埋め込み、それ以外はメッセージだけ載せる
    const message = error instanceof Error ? error.message : String(error);
    const linePos = (error as { linePos?: Array<{ line: number; col: number }> }).linePos;
    if (linePos && linePos.length > 0 && linePos[0]) {
      const { line, col } = linePos[0];
      throw new ConfigError(`YAML構文エラー (${line}:${col}): ${message}`);
    }
    throw new ConfigError(`YAML構文エラー: ${message}`);
  }

  // .envは設定ファイル基準で探す。YAMLの構文確認後に読むことで、壊れた設定では何も読まない
  const configDir = path.dirname(absPath);
  const effectiveEnvironment = environment ?? captureEnvironmentOrThrow(configDir);

  // zod検証の前に、全文字列値の ${VAR} / ${VAR:-default} を展開する
  let expanded: unknown;
  try {
    expanded = expandConfigEnvironment(raw ?? {}, effectiveEnvironment.lookup);
  } catch (error) {
    // 展開エラーは設定パス付きのメッセージを持つので、そのままConfigErrorとして報告する
    if (error instanceof EnvExpansionError) {
      throw new ConfigError(error.message);
    }
    throw error;
  }

  // zodで検証する。失敗時はキーのパスと期待型を整形して報告する
  const parsed = rawConfigSchema.safeParse(expanded);
  if (!parsed.success) {
    // 例: "site.title: ..." を issue ごとに1行で列挙する
    throw new ConfigError(formatZodIssues(parsed.error.issues));
  }

  // 相対パスを設定ファイル基準の絶対パスへ解決する（展開後の値を使う）
  const config: ResolvedConfig = {
    ...parsed.data,
    configPath: absPath,
    configDir,
    docsDirAbs: path.resolve(configDir, parsed.data.docs_dir),
    outputDirAbs: path.resolve(configDir, parsed.data.output_dir),
    overridesDirAbs: path.resolve(configDir, parsed.data.theme.overrides_dir)
  };

  // 環境スナップショットはResolvedConfigに混ぜず、別のフィールドで返す
  return { config, environment: effectiveEnvironment };
}

/**
 * 環境スナップショットを取得し、.envの読込失敗をConfigErrorへ変換する
 */
function captureEnvironmentOrThrow(configDir: string): ConfigEnvironment
{
  try {
    return captureConfigEnvironment(configDir);
  } catch (error) {
    // メッセージはパスとエラー種別だけで構成されており、.envの内容は含まない
    if (error instanceof ProjectEnvReadError) {
      throw new ConfigError(error.message);
    }
    throw error;
  }
}
