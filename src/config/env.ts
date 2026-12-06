import fs from "node:fs";
import path from "node:path";

/**
 * 環境変数名から値を引く関数。未定義ならundefinedを返す
 */
export type EnvLookup = (name: string) => string | undefined;

/**
 * 設定ファイルの展開に使う環境のスナップショット
 */
export interface ConfigEnvironment {
  /** 取得時点のOS環境変数と.envを合成した参照関数（OS側優先） */
  readonly lookup: EnvLookup;
  /** .envの元データ（プラグイン互換のprocess.env反映に使う。変更不可） */
  readonly projectEntries: Readonly<Record<string, string>>;
}

/**
 * captureConfigEnvironmentの取得元。テストでOSの違いを再現するために差し替えられる
 */
export interface EnvironmentSource {
  /** OS側の環境変数。省略時はprocess.env */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** 実行OS。省略時はprocess.platform */
  readonly platform?: NodeJS.Platform;
}

/**
 * .envの読み込みに失敗したことを表すエラー（値は含めずパスとエラー種別だけを持つ）
 */
export class ProjectEnvReadError extends Error
{
  /** 読み込もうとした.envの絶対パス */
  readonly envPath: string;
  /** fsが返したエラーコード（EACCES等）。不明な場合はUNKNOWN */
  readonly code: string;

  /**
   * ProjectEnvReadErrorを生成する
   */
  constructor(envPath: string, code: string)
  {
    // 値やファイル内容を漏らさないよう、メッセージはパスとエラー種別だけで組み立てる
    super(`.env の読み込みに失敗しました: ${envPath} (${code})`);
    this.name = "ProjectEnvReadError";
    this.envPath = envPath;
    this.code = code;
  }
}

/**
 * .env形式のテキストを KEY=VALUE のレコードへ解析する
 */
export function parseEnvFile(content: string): Record<string, string>
{
  // __proto__ 等の特殊なキーでプロトタイプを書き換えないよう、まずMapへ集めてから
  // Object.fromEntriesで自前プロパティとして生成する（代入だと__proto__がセッターとして働くため）
  const entries = new Map<string, string>();

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    // 空行・コメント行はスキップする
    if (line === "" || line.startsWith("#")) {
      continue;
    }

    const eqIndex = line.indexOf("=");
    // "="を含まない行（構文として不正）はスキップする
    if (eqIndex === -1) {
      continue;
    }

    // シェルの`export KEY=value`をそのまま貼り付けても読めるよう、先頭のexportは許容する
    const key = line.slice(0, eqIndex).trim().replace(/^export\s+/, "");
    if (key === "") {
      continue;
    }

    let value = line.slice(eqIndex + 1).trim();
    // 前後が同じクォート文字で囲まれていれば剥がす
    const isDoubleQuoted = value.startsWith("\"") && value.endsWith("\"") && value.length >= 2;
    const isSingleQuoted = value.startsWith("'") && value.endsWith("'") && value.length >= 2;
    if (isDoubleQuoted || isSingleQuoted) {
      value = value.slice(1, -1);
    }

    // 同じキーが複数回出てきた場合は後勝ちにする（従来の代入と同じ挙動）
    entries.set(key, value);
  }

  return Object.fromEntries(entries);
}

/**
 * mkdocsgen.ymlと同じディレクトリの.envを読み、解析結果を返す（process.envは変更しない）
 */
export function readProjectEnv(configDir: string): Record<string, string>
{
  const envPath = path.join(configDir, ".env");

  let content: string;
  try {
    content = fs.readFileSync(envPath, "utf-8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // .envは任意ファイルのため、存在しない場合だけは空として静かに続行する
    if (code === "ENOENT") {
      return {};
    }
    // 権限不足やディレクトリ化など読めない状態は設定ミスとして呼び出し元へ伝える
    throw new ProjectEnvReadError(envPath, code ?? "UNKNOWN");
  }

  return parseEnvFile(content);
}

/**
 * OS環境変数と.envを一度だけ取得し、設定展開用の環境スナップショットを作る
 */
export function captureConfigEnvironment(configDir: string, source: EnvironmentSource = {}): ConfigEnvironment
{
  const osEnv = source.env ?? process.env;
  const platform = source.platform ?? process.platform;
  // Windowsの環境変数は大小文字を区別しないため、参照キーを大文字に揃えて比較する
  const normalizeKey = platform === "win32"
    ? (name: string) => name.toUpperCase()
    : (name: string) => name;

  const projectEntries = readProjectEnv(configDir);

  // 継承プロパティ（constructor等）を拾わないよう、辞書にはMapを使う
  const values = new Map<string, string>();

  // まず.envの値を入れる。Windowsで大小文字違いの重複があれば後勝ちになる
  for (const [key, value] of Object.entries(projectEntries)) {
    values.set(normalizeKey(key), value);
  }

  // 次にOS側の値で上書きする。空文字も「設定済み」とみなし.envへはフォールバックしない
  for (const key of Object.keys(osEnv)) {
    const value = osEnv[key];
    if (typeof value === "string") {
      values.set(normalizeKey(key), value);
    }
  }

  return {
    lookup: (name: string) => values.get(normalizeKey(name)),
    // 呼び出し側で書き換えられないよう、複製した上で凍結する
    projectEntries: Object.freeze({ ...projectEntries })
  };
}

/**
 * .envの値のうち、process.envに未設定のキーだけを反映し、反映したキーの一覧を返す
 */
export function applyProjectEnv(entries: Readonly<Record<string, string>>): string[]
{
  const appliedKeys: string[] = [];
  for (const [key, value] of Object.entries(entries)) {
    // シェルでexport済みの環境変数を優先し、上書きしない
    // （Windowsではprocess.env自体が大小文字を区別しないため、その挙動に任せる）
    if (process.env[key] === undefined) {
      process.env[key] = value;
      appliedKeys.push(key);
    }
  }
  return appliedKeys;
}

/**
 * mkdocsgen.ymlと同じディレクトリの.envを読み、未設定のprocess.envキーにのみ反映する
 * （シェルでexport済みの環境変数を優先し、上書きしない）
 */
export function loadProjectEnv(configDir: string): string[]
{
  return applyProjectEnv(readProjectEnv(configDir));
}
