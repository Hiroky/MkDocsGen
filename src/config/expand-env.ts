import type { EnvLookup } from "./env.js";

/** 設定ツリーを走査するときの最大ネスト深度（極端なネストでスタックを溢れさせないため） */
export const MAX_EXPANSION_DEPTH = 128;

/** 環境変数名として許可する形式 */
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 設定パス表示でドット記法を使えるキーの形式 */
const IDENTIFIER_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 構文エラー時の共通メッセージ（式の本文は漏らさない） */
const INVALID_SYNTAX_MESSAGE = "環境変数の参照構文が不正です";

/**
 * 環境変数の展開に失敗したことを表す内部エラー。load.tsでConfigErrorへ変換する
 */
export class EnvExpansionError extends Error
{
  /**
   * EnvExpansionErrorを生成する
   */
  constructor(message: string)
  {
    super(message);
    this.name = "EnvExpansionError";
  }
}

/**
 * 設定パスを「plugins[0].options.space」形式の文字列にする
 */
export function formatKeyPath(keyPath: readonly (string | number)[]): string
{
  // ルートそのものを指す場合は (root) と表示する（zodの整形と揃える）
  if (keyPath.length === 0) {
    return "(root)";
  }

  let result = "";
  for (const segment of keyPath) {
    if (typeof segment === "number") {
      // 配列要素はブラケットのインデックス表記にする
      result += `[${segment}]`;
    } else if (IDENTIFIER_KEY_PATTERN.test(segment)) {
      // 通常の識別子キーはドット区切りにする（先頭だけはドット不要）
      result += result === "" ? segment : `.${segment}`;
    } else {
      // "a.b" のように曖昧になるキーはJSON文字列のブラケット表記にする
      result += `[${JSON.stringify(segment)}]`;
    }
  }
  return result;
}

/**
 * 文字列中の ${VAR} / ${VAR:-default} / $${...} を左から一度だけ展開する
 */
export function expandEnvString(value: string, lookup: EnvLookup, keyPath: readonly (string | number)[]): string
{
  // 大半の設定値は式を含まないため、早期に素通しして余計な処理を避ける
  if (!value.includes("${")) {
    return value;
  }

  const output: string[] = [];
  let cursor = 0;

  while (cursor < value.length) {
    // 次の "${" を前進方向に探す（挿入済みの文字列は再走査しない）
    const exprStart = value.indexOf("${", cursor);
    if (exprStart === -1) {
      // 残りに式は無いのでそのまま出力して終える
      output.push(value.slice(cursor));
      break;
    }

    // 直前が未処理領域の "$" なら "$${...}" のエスケープとして扱う（通常式より先に判定する）
    const isEscaped = exprStart > cursor && value[exprStart - 1] === "$";
    const literalEnd = isEscaped ? exprStart - 1 : exprStart;
    // 式の手前にあるリテラル部分を出力する
    output.push(value.slice(cursor, literalEnd));

    // 最初の "}" までを式の本文とし、閉じ忘れやネストを検出する
    const bodyStart = exprStart + 2;
    const exprEnd = value.indexOf("}", bodyStart);
    if (exprEnd === -1) {
      throw new EnvExpansionError(`${formatKeyPath(keyPath)}: ${INVALID_SYNTAX_MESSAGE}`);
    }
    const body = value.slice(bodyStart, exprEnd);
    // "${A:-${B}}" や "${A:-{x}}" のような入れ子はサポートしない
    if (body.includes("{")) {
      throw new EnvExpansionError(`${formatKeyPath(keyPath)}: ${INVALID_SYNTAX_MESSAGE}`);
    }

    if (isEscaped) {
      // エスケープは先頭の "$" だけを取り除き、式をリテラルとして残す
      output.push("${", body, "}");
    } else {
      output.push(resolveExpression(body, lookup, keyPath));
    }

    // 閉じ括弧の直後から走査を再開する
    cursor = exprEnd + 1;
  }

  return output.join("");
}

/**
 * ${...} の本文（"VAR" または "VAR:-default"）を評価して値を返す
 */
function resolveExpression(body: string, lookup: EnvLookup, keyPath: readonly (string | number)[]): string
{
  // 最初の ":-" で変数名とデフォルト値に分ける。デフォルト内の ":-" はリテラル扱い
  const separatorIndex = body.indexOf(":-");
  const name = separatorIndex === -1 ? body : body.slice(0, separatorIndex);
  const fallback = separatorIndex === -1 ? undefined : body.slice(separatorIndex + 2);

  // 空の名前や "VAR-x" / "VAR:?x" 等の未対応演算子は名前の検証で弾く
  if (!ENV_NAME_PATTERN.test(name)) {
    throw new EnvExpansionError(`${formatKeyPath(keyPath)}: ${INVALID_SYNTAX_MESSAGE}`);
  }

  const resolved = lookup(name);

  // デフォルト指定ありの場合は、未定義または空文字のときだけデフォルトを使う
  if (fallback !== undefined && (resolved === undefined || resolved === "")) {
    return fallback;
  }
  // デフォルト無しで未定義なら設定ミスとして報告する（空文字は設定済みとして扱う）
  if (resolved === undefined) {
    throw new EnvExpansionError(`${formatKeyPath(keyPath)}: 環境変数 ${name} が未設定です`);
  }
  return resolved;
}

/**
 * YAMLパース結果の全文字列値を再帰的に展開した新しい値を返す（入力は変更しない）
 */
export function expandConfigEnvironment(raw: unknown, lookup: EnvLookup): unknown
{
  // 走査中の祖先オブジェクトを記録し、YAMLエイリアス由来の循環を検出する
  const active = new WeakSet<object>();
  return visit(raw, [], 0, active, lookup);
}

/**
 * 値の種類に応じて展開・再帰・素通しを振り分ける
 */
function visit(
  value: unknown,
  keyPath: (string | number)[],
  depth: number,
  active: WeakSet<object>,
  lookup: EnvLookup
): unknown
{
  // 極端に深いネストは再帰でスタックを溢れさせる前に設定エラーにする
  if (depth > MAX_EXPANSION_DEPTH) {
    throw new EnvExpansionError(`${formatKeyPath(keyPath)}: 設定の最大ネスト深度を超えています`);
  }

  // 文字列だけが展開対象
  if (typeof value === "string") {
    return expandEnvString(value, lookup, keyPath);
  }

  // 配列・プレーンオブジェクト以外（数値・真偽値・null等）はそのまま返し、検証はzodに任せる
  const isArray = Array.isArray(value);
  if (!isArray && !isPlainObject(value)) {
    return value;
  }

  const container = value as object;
  // 祖先に同じオブジェクトがあれば循環参照
  if (active.has(container)) {
    throw new EnvExpansionError(`${formatKeyPath(keyPath)}: 設定に循環参照があります`);
  }
  active.add(container);

  try {
    if (isArray) {
      // 配列は要素ごとにインデックス付きのパスで再帰する
      return (container as unknown[]).map((item, index) => visit(item, [...keyPath, index], depth + 1, active, lookup));
    }
    // オブジェクトは自前の列挙可能プロパティの値だけを展開し、キーは書き換えない。
    // Object.fromEntriesで生成することで "__proto__" キーもプロトタイプではなく自前プロパティになる
    return Object.fromEntries(
      Object.entries(container).map(([key, child]) => [key, visit(child, [...keyPath, key], depth + 1, active, lookup)])
    );
  } finally {
    // 走査を抜けたら祖先から外す。非循環の共有参照（同じアンカーの複数参照）は許容する
    active.delete(container);
  }
}

/**
 * YAMLのマッピング由来のプレーンオブジェクトかどうかを判定する
 */
function isPlainObject(value: unknown): value is Record<string, unknown>
{
  if (value === null || typeof value !== "object") {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
