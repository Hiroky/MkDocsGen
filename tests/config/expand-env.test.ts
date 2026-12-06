import { describe, expect, it } from "vitest";
import YAML from "yaml";
import type { EnvLookup } from "../../src/config/env.js";
import {
  EnvExpansionError,
  expandConfigEnvironment,
  expandEnvString,
  MAX_EXPANSION_DEPTH
} from "../../src/config/expand-env.js";

/**
 * 固定の変数表からlookup関数を作る（process.envを使わず純粋関数として検証する）
 */
function lookupFrom(vars: Record<string, string>): EnvLookup
{
  const map = new Map(Object.entries(vars));
  return (name) => map.get(name);
}

/**
 * 例外を捕まえて返す（メッセージの中身を検証するため）
 */
function catchError(fn: () => unknown): Error
{
  try {
    fn();
  } catch (error) {
    return error as Error;
  }
  throw new Error("例外が発生しませんでした");
}

/** 各テストで使う既定のパス */
const SITE_TITLE_PATH = ["site", "title"] as const;

describe("expandEnvString", () => {
  it("単一・複数の変数と前後のリテラルを展開する", () => {
    const lookup = lookupFrom({ VAR: "hello", OTHER: "b", A: "a" });

    expect(expandEnvString("${VAR}", lookup, SITE_TITLE_PATH)).toBe("hello");
    expect(expandEnvString("prefix/${VAR}/suffix", lookup, SITE_TITLE_PATH)).toBe("prefix/hello/suffix");
    expect(expandEnvString("${A}-${OTHER}", lookup, SITE_TITLE_PATH)).toBe("a-b");
    expect(expandEnvString("no variables", lookup, SITE_TITLE_PATH)).toBe("no variables");
  });

  it("未定義・空文字・0・falseを区別する", () => {
    const lookup = lookupFrom({ EMPTY: "", ZERO: "0", NO: "false" });

    expect(() => expandEnvString("${MISSING}", lookup, SITE_TITLE_PATH)).toThrow(EnvExpansionError);
    expect(expandEnvString("${EMPTY}", lookup, SITE_TITLE_PATH)).toBe("");
    expect(expandEnvString("${ZERO:-fallback}", lookup, SITE_TITLE_PATH)).toBe("0");
    expect(expandEnvString("${NO:-fallback}", lookup, SITE_TITLE_PATH)).toBe("false");
  });

  it("fallbackは未定義・空文字のときだけ使い、リテラルのまま保持する", () => {
    const lookup = lookupFrom({ EMPTY: "", SET: "value" });

    expect(expandEnvString("${MISSING:-fallback}", lookup, SITE_TITLE_PATH)).toBe("fallback");
    expect(expandEnvString("${EMPTY:-fallback}", lookup, SITE_TITLE_PATH)).toBe("fallback");
    expect(expandEnvString("${SET:-fallback}", lookup, SITE_TITLE_PATH)).toBe("value");
    expect(expandEnvString("${MISSING:-}", lookup, SITE_TITLE_PATH)).toBe("");
    expect(expandEnvString("${MISSING:- spaced value }", lookup, SITE_TITLE_PATH)).toBe(" spaced value ");
    expect(expandEnvString("${MISSING:-http://localhost:8080/a}", lookup, SITE_TITLE_PATH))
      .toBe("http://localhost:8080/a");
    expect(expandEnvString("${MISSING:-a:-b}", lookup, SITE_TITLE_PATH)).toBe("a:-b");
  });

  it("$${...}はリテラルとして先頭の$だけを取り除く", () => {
    const lookup = lookupFrom({ VAR: "hello" });

    expect(expandEnvString("$${VAR}", lookup, SITE_TITLE_PATH)).toBe("${VAR}");
    expect(expandEnvString("$${VAR:-fallback}", lookup, SITE_TITLE_PATH)).toBe("${VAR:-fallback}");
    expect(expandEnvString("$${UNDEFINED_VAR}", lookup, SITE_TITLE_PATH)).toBe("${UNDEFINED_VAR}");
    expect(expandEnvString("$${VAR}-${VAR}", lookup, SITE_TITLE_PATH)).toBe("${VAR}-hello");
    expect(expandEnvString("$$${VAR}", lookup, SITE_TITLE_PATH)).toBe("$${VAR}");
  });

  it("${形式でない$はそのまま残す", () => {
    const lookup = lookupFrom({ VAR: "hello" });

    expect(expandEnvString("$VAR", lookup, SITE_TITLE_PATH)).toBe("$VAR");
    expect(expandEnvString("$$", lookup, SITE_TITLE_PATH)).toBe("$$");
    expect(expandEnvString("$100", lookup, SITE_TITLE_PATH)).toBe("$100");
    expect(expandEnvString("%VAR%", lookup, SITE_TITLE_PATH)).toBe("%VAR%");
    expect(expandEnvString("price: $5 {x}", lookup, SITE_TITLE_PATH)).toBe("price: $5 {x}");
    expect(expandEnvString("trailing $", lookup, SITE_TITLE_PATH)).toBe("trailing $");
  });

  it("環境変数から挿入した文字列を再解釈しない", () => {
    const lookup = lookupFrom({
      NESTED: "${OTHER}",
      REPLACE: "$& $1 $$ $'",
      MULTI: "line1\nline2",
      YAMLISH: "key: value # comment"
    });

    expect(expandEnvString("${NESTED}", lookup, SITE_TITLE_PATH)).toBe("${OTHER}");
    expect(expandEnvString("[${REPLACE}]", lookup, SITE_TITLE_PATH)).toBe("[$& $1 $$ $']");
    expect(expandEnvString("${MULTI}", lookup, SITE_TITLE_PATH)).toBe("line1\nline2");
    expect(expandEnvString("${YAMLISH}", lookup, SITE_TITLE_PATH)).toBe("key: value # comment");
  });

  it("不正な式はパス付きのEnvExpansionErrorになる", () => {
    const lookup = lookupFrom({ VAR: "x", B: "y" });
    const invalidInputs = [
      "${}",
      "${1VAR}",
      "${VAR-default}",
      "${VAR:?error}",
      "${VAR:=x}",
      "${VAR",
      "prefix ${VAR",
      "${A:-${B}}",
      "${A:-{x}}",
      "$${VAR",
      "$${A:-${B}}",
      "${MISSING:-${OTHER}x",
      "${ VAR }"
    ];

    for (const input of invalidInputs) {
      const error = catchError(() => expandEnvString(input, lookup, ["plugins", 0, "options", "space"]));
      expect(error, input).toBeInstanceOf(EnvExpansionError);
      expect(error.message, input).toBe("plugins[0].options.space: 環境変数の参照構文が不正です");
    }
  });

  it("未定義エラーはパスと変数名を含む", () => {
    const error = catchError(() => expandEnvString("${SITE_TITLE}", lookupFrom({}), SITE_TITLE_PATH));

    expect(error).toBeInstanceOf(EnvExpansionError);
    expect(error.message).toBe("site.title: 環境変数 SITE_TITLE が未設定です");
  });

  it("エラーメッセージに環境変数の値や式の本文を含めない", () => {
    const lookup = lookupFrom({ SECRET: "super-secret-value" });

    const syntaxError = catchError(() => expandEnvString("${SECRET} ${bad-name-secret-body}", lookup, SITE_TITLE_PATH));
    expect(syntaxError.message).not.toContain("super-secret-value");
    expect(syntaxError.message).not.toContain("bad-name-secret-body");

    const missingError = catchError(() => expandEnvString("${SECRET} ${MISSING:-x} ${NOPE}", lookup, SITE_TITLE_PATH));
    expect(missingError.message).not.toContain("super-secret-value");
    expect(missingError.message).toContain("NOPE");
  });

  it("lookupに渡すのは妥当な変数名だけ", () => {
    // constructor等の名前もlookupへそのまま渡し、プロトタイプは参照しない
    const lookup = lookupFrom({});

    expect(() => expandEnvString("${constructor}", lookup, SITE_TITLE_PATH)).toThrow("環境変数 constructor が未設定です");
    expect(expandEnvString("${toString:-safe}", lookup, SITE_TITLE_PATH)).toBe("safe");
  });
});

describe("expandConfigEnvironment", () => {
  it("配列・ネストしたoptionsの文字列値だけを展開し、非文字列とキーはそのまま残す", () => {
    const lookup = lookupFrom({ SPACE: "DOCS", ASSET: "assets", KEY: "renamed" });
    const raw = {
      site: { title: "Fixed" },
      theme: { custom_css: ["${ASSET}/a.css", "b.css"] },
      plugins: [{
        builtin: "confluence-export",
        options: {
          space: "${SPACE}",
          nested: { deep: ["${SPACE}", 1, true, null] },
          "${KEY}": "key-is-not-expanded",
          "a.b": "${ASSET}"
        }
      }],
      serve: { port: 3000 },
      markdown: { allow_html: false }
    };

    expect(expandConfigEnvironment(raw, lookup)).toEqual({
      site: { title: "Fixed" },
      theme: { custom_css: ["assets/a.css", "b.css"] },
      plugins: [{
        builtin: "confluence-export",
        options: {
          space: "DOCS",
          nested: { deep: ["DOCS", 1, true, null] },
          "${KEY}": "key-is-not-expanded",
          "a.b": "assets"
        }
      }],
      serve: { port: 3000 },
      markdown: { allow_html: false }
    });
  });

  it("ルートが文字列やnullでも扱える", () => {
    const lookup = lookupFrom({ VAR: "x" });

    expect(expandConfigEnvironment("${VAR}", lookup)).toBe("x");
    expect(expandConfigEnvironment(null, lookup)).toBeNull();
    expect(expandConfigEnvironment(undefined, lookup)).toBeUndefined();
  });

  it("エラーには配列インデックスや特殊キーを含む設定パスを付ける", () => {
    const lookup = lookupFrom({});

    expect(catchError(() => expandConfigEnvironment({ plugins: [{ options: { space: "${X}" } }] }, lookup)).message)
      .toBe("plugins[0].options.space: 環境変数 X が未設定です");
    expect(catchError(() => expandConfigEnvironment({ plugins: [{ options: { "a.b": "${X}" } }] }, lookup)).message)
      .toBe("plugins[0].options[\"a.b\"]: 環境変数 X が未設定です");
    expect(catchError(() => expandConfigEnvironment("${X}", lookup)).message)
      .toBe("(root): 環境変数 X が未設定です");
  });

  it("__proto__ や constructor のキーも自前プロパティとして保持し、プロトタイプを汚染しない", () => {
    const lookup = lookupFrom({ VAR: "x" });
    const raw = JSON.parse("{\"options\":{\"__proto__\":{\"polluted\":\"${VAR}\"},\"constructor\":\"${VAR}\"}}");

    const result = expandConfigEnvironment(raw, lookup) as { options: Record<string, unknown> };

    expect(Object.getPrototypeOf(result.options)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(result.options, "__proto__")?.value).toEqual({ polluted: "x" });
    expect(result.options.constructor).toBe("x");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("入力オブジェクトを変更しない", () => {
    const lookup = lookupFrom({ VAR: "x" });
    const raw = deepFreeze({ site: { title: "${VAR}" }, list: ["${VAR}"] });

    const result = expandConfigEnvironment(raw, lookup);

    expect(result).toEqual({ site: { title: "x" }, list: ["x"] });
    expect(raw).toEqual({ site: { title: "${VAR}" }, list: ["${VAR}"] });
    expect(result).not.toBe(raw);
  });

  it("循環参照はEnvExpansionErrorにする", () => {
    const cyclic: Record<string, unknown> = { name: "loop" };
    cyclic.self = cyclic;

    const error = catchError(() => expandConfigEnvironment({ plugins: [{ options: cyclic }] }, lookupFrom({})));

    expect(error).toBeInstanceOf(EnvExpansionError);
    expect(error.message).toBe("plugins[0].options.self: 設定に循環参照があります");
  });

  it("YAMLエイリアスによる循環はエラー、非循環の共有参照は正常に展開する", () => {
    const lookup = lookupFrom({ VAR: "x" });
    const cyclic = YAML.parse("a: &anchor\n  self: *anchor\n");
    const shared = YAML.parse("a: &anchor\n  v: '${VAR}'\nb: *anchor\nc: *anchor\n");

    expect(() => expandConfigEnvironment(cyclic, lookup)).toThrow("設定に循環参照があります");
    expect(expandConfigEnvironment(shared, lookup)).toEqual({ a: { v: "x" }, b: { v: "x" }, c: { v: "x" } });
  });

  it("最大ネスト深度を超えるとEnvExpansionErrorにする", () => {
    const lookup = lookupFrom({});
    const withinLimit = nestArrays(MAX_EXPANSION_DEPTH);
    const overLimit = nestArrays(MAX_EXPANSION_DEPTH + 1);

    expect(() => expandConfigEnvironment(withinLimit, lookup)).not.toThrow();
    const error = catchError(() => expandConfigEnvironment({ options: overLimit }, lookup));
    expect(error).toBeInstanceOf(EnvExpansionError);
    expect(error.message).toContain("設定の最大ネスト深度を超えています");
  });
});

/**
 * 指定した段数だけ配列を入れ子にした値を作る
 */
function nestArrays(depth: number): unknown
{
  let value: unknown = "leaf";
  for (let i = 0; i < depth; i += 1) {
    value = [value];
  }
  return value;
}

/**
 * オブジェクトを再帰的に凍結する（破壊的変更があれば例外になるようにする）
 */
function deepFreeze<T>(value: T): T
{
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
}
