import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyProjectEnv,
  captureConfigEnvironment,
  loadProjectEnv,
  parseEnvFile,
  ProjectEnvReadError,
  readProjectEnv
} from "../../src/config/env.js";

/** テストで process.env に足したキーを確実に消すための掃除用 */
const envCleanups: Array<() => void> = [];
/** テストで作った一時ディレクトリの掃除用 */
const dirCleanups: Array<() => void> = [];

afterEach(() => {
  // vi.stubEnvで差し替えた環境変数を元に戻す
  vi.unstubAllEnvs();
  while (envCleanups.length > 0) {
    envCleanups.pop()?.();
  }
  while (dirCleanups.length > 0) {
    dirCleanups.pop()?.();
  }
});

/**
 * 一時ディレクトリに .env を書き出し、そのディレクトリの絶対パスを返す
 */
function createDirWithEnv(content: string): string
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mkdocsgen-env-"));
  dirCleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, ".env"), content, "utf-8");
  return dir;
}

describe("parseEnvFile", () => {
  it("KEY=VALUE形式を解析する", () => {
    const result = parseEnvFile("FOO=bar\nBAZ=qux\n");
    expect(result).toEqual({ FOO: "bar", BAZ: "qux" });
  });

  it("空行とコメント行を無視する", () => {
    const result = parseEnvFile("\n# comment\nFOO=bar\n  \n# another\nBAZ=qux\n");
    expect(result).toEqual({ FOO: "bar", BAZ: "qux" });
  });

  it("前後のクォートを取り除く", () => {
    const result = parseEnvFile('FOO="bar baz"\nQUX=\'quux\'\n');
    expect(result).toEqual({ FOO: "bar baz", QUX: "quux" });
  });

  it("=を含まない行は無視する", () => {
    const result = parseEnvFile("FOO=bar\nnotanassignment\nBAZ=qux\n");
    expect(result).toEqual({ FOO: "bar", BAZ: "qux" });
  });

  it("値の前後の空白を取り除く", () => {
    const result = parseEnvFile("FOO =  bar  \n");
    expect(result).toEqual({ FOO: "bar" });
  });

  it("shellスクリプトからコピーした export 付きの行も認識する", () => {
    // READMEのシェル手順（export KEY=value）をそのまま.envに貼り付けても動くようにする
    const result = parseEnvFile('export FOO=bar\nexport BAZ="qux quux"\n');
    expect(result).toEqual({ FOO: "bar", BAZ: "qux quux" });
  });

  it("ファイル先頭のBOMを無視する", () => {
    // Windowsのエディタ等でUTF-8 BOM付き保存された.envでも1行目のキーが壊れないようにする
    const result = parseEnvFile("﻿FOO=bar\nBAZ=qux\n");
    expect(result).toEqual({ FOO: "bar", BAZ: "qux" });
  });
});

describe("loadProjectEnv", () => {
  it(".envが存在しなければ何もせず空配列を返す", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mkdocsgen-env-none-"));
    dirCleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    expect(() => loadProjectEnv(dir)).not.toThrow();
    expect(loadProjectEnv(dir)).toEqual([]);
  });

  it(".envの値をprocess.envへ反映する", () => {
    const dir = createDirWithEnv("MKDOCSGEN_TEST_FOO=hello\n");
    envCleanups.push(() => { delete process.env.MKDOCSGEN_TEST_FOO; });

    const applied = loadProjectEnv(dir);

    expect(applied).toEqual(["MKDOCSGEN_TEST_FOO"]);
    expect(process.env.MKDOCSGEN_TEST_FOO).toBe("hello");
  });

  it("既にprocess.envに設定済みのキーは上書きしない", () => {
    process.env.MKDOCSGEN_TEST_BAR = "from-shell";
    envCleanups.push(() => { delete process.env.MKDOCSGEN_TEST_BAR; });
    const dir = createDirWithEnv("MKDOCSGEN_TEST_BAR=from-dotenv\n");

    const applied = loadProjectEnv(dir);

    expect(applied).toEqual([]);
    expect(process.env.MKDOCSGEN_TEST_BAR).toBe("from-shell");
  });
});

describe("parseEnvFile のプロトタイプ安全性", () => {
  it("__proto__ 等の特殊キーでもプロトタイプを変更せず自前プロパティとして保持する", () => {
    // .envに __proto__ を書かれてもObject.prototypeや戻り値のプロトタイプを汚染しないこと
    const result = parseEnvFile("__proto__=polluted\nconstructor=ctor\nFOO=bar\n");

    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(result, "__proto__")).toBe(true);
    expect(Object.getOwnPropertyDescriptor(result, "__proto__")?.value).toBe("polluted");
    expect(Object.getOwnPropertyDescriptor(result, "constructor")?.value).toBe("ctor");
    expect(result.FOO).toBe("bar");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("readProjectEnv", () => {
  it(".envが無ければ空のレコードを返す", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mkdocsgen-env-none-"));
    dirCleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    expect(readProjectEnv(dir)).toEqual({});
  });

  it(".envを解析した結果を返し、process.envには反映しない", () => {
    const dir = createDirWithEnv("MKDOCSGEN_TEST_READ=hello\n");

    expect(readProjectEnv(dir)).toEqual({ MKDOCSGEN_TEST_READ: "hello" });
    expect(process.env.MKDOCSGEN_TEST_READ).toBeUndefined();
  });

  it(".envが読めない場合はパスとエラー種別を含むProjectEnvReadErrorを投げる", () => {
    // .envがディレクトリになっているなど読込不能な状態は握り潰さない
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mkdocsgen-env-dir-"));
    dirCleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.mkdirSync(path.join(dir, ".env"));

    expect(() => readProjectEnv(dir)).toThrow(ProjectEnvReadError);
    try {
      readProjectEnv(dir);
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain(path.join(dir, ".env"));
      expect(message).toMatch(/\(E[A-Z]+\)/);
    }
  });
});

describe("captureConfigEnvironment", () => {
  it(".envの値をlookupで参照できる", () => {
    const dir = createDirWithEnv("MKDOCSGEN_TEST_CAP=from-dotenv\n");

    const environment = captureConfigEnvironment(dir, { env: {}, platform: "linux" });

    expect(environment.lookup("MKDOCSGEN_TEST_CAP")).toBe("from-dotenv");
    expect(environment.lookup("MKDOCSGEN_TEST_MISSING")).toBeUndefined();
  });

  it("OS側の値が.envより優先され、空文字も設定済みとみなす", () => {
    const dir = createDirWithEnv("A=file\nB=file\n");

    const environment = captureConfigEnvironment(dir, { env: { A: "os", B: "" }, platform: "linux" });

    expect(environment.lookup("A")).toBe("os");
    expect(environment.lookup("B")).toBe("");
  });

  it("取得後にprocess.envを書き換えてもlookupは取得時の値を返す", () => {
    const dir = createDirWithEnv("");
    vi.stubEnv("MKDOCSGEN_TEST_SNAPSHOT", "before");

    const environment = captureConfigEnvironment(dir);
    vi.stubEnv("MKDOCSGEN_TEST_SNAPSHOT", "after");

    expect(environment.lookup("MKDOCSGEN_TEST_SNAPSHOT")).toBe("before");
  });

  it("captureだけではprocess.envを変更しない", () => {
    const dir = createDirWithEnv("MKDOCSGEN_TEST_NO_SIDE_EFFECT=value\n");

    const environment = captureConfigEnvironment(dir);

    expect(environment.lookup("MKDOCSGEN_TEST_NO_SIDE_EFFECT")).toBe("value");
    expect(process.env.MKDOCSGEN_TEST_NO_SIDE_EFFECT).toBeUndefined();
  });

  it("projectEntriesは.envの元データを保持し、外部から変更できない", () => {
    const dir = createDirWithEnv("A=file\n");

    const environment = captureConfigEnvironment(dir, { env: { A: "os" }, platform: "linux" });

    expect(environment.projectEntries).toEqual({ A: "file" });
    expect(Object.isFrozen(environment.projectEntries)).toBe(true);
  });

  it("継承プロパティ（constructor等）を変数として参照しない", () => {
    const dir = createDirWithEnv("");

    const environment = captureConfigEnvironment(dir, { env: {}, platform: "linux" });

    expect(environment.lookup("constructor")).toBeUndefined();
    expect(environment.lookup("toString")).toBeUndefined();
    expect(environment.lookup("__proto__")).toBeUndefined();
  });

  it("POSIXでは変数名の大小文字を区別する", () => {
    const dir = createDirWithEnv("site_title=lower\n");

    const environment = captureConfigEnvironment(dir, { env: { Path: "/bin" }, platform: "linux" });

    expect(environment.lookup("site_title")).toBe("lower");
    expect(environment.lookup("SITE_TITLE")).toBeUndefined();
    expect(environment.lookup("PATH")).toBeUndefined();
  });

  it("Windowsでは変数名の大小文字を区別せず、.env内の重複は後勝ち・OS側は常に優先する", () => {
    const dir = createDirWithEnv("site_title=first\nSITE_TITLE=second\npath=file\n");

    const environment = captureConfigEnvironment(dir, { env: { Path: "C:\\bin" }, platform: "win32" });

    expect(environment.lookup("SITE_TITLE")).toBe("second");
    expect(environment.lookup("site_title")).toBe("second");
    expect(environment.lookup("PATH")).toBe("C:\\bin");
    expect(environment.lookup("path")).toBe("C:\\bin");
  });
});

describe("applyProjectEnv", () => {
  it("未設定のキーだけをprocess.envへ反映し、反映したキー一覧を返す", () => {
    process.env.MKDOCSGEN_TEST_APPLY_EXISTING = "from-shell";
    envCleanups.push(() => {
      delete process.env.MKDOCSGEN_TEST_APPLY_EXISTING;
      delete process.env.MKDOCSGEN_TEST_APPLY_NEW;
    });

    const applied = applyProjectEnv({
      MKDOCSGEN_TEST_APPLY_EXISTING: "from-dotenv",
      MKDOCSGEN_TEST_APPLY_NEW: "from-dotenv"
    });

    expect(applied).toEqual(["MKDOCSGEN_TEST_APPLY_NEW"]);
    expect(process.env.MKDOCSGEN_TEST_APPLY_EXISTING).toBe("from-shell");
    expect(process.env.MKDOCSGEN_TEST_APPLY_NEW).toBe("from-dotenv");
  });
});
