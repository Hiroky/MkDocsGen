import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigError, loadConfig, loadConfigWithEnvironment } from "../../src/config/load.js";

/** このテストファイル基準でフィクスチャへの絶対パスを作る */
const fixturesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/configs");

/**
 * フィクスチャYAMLへの絶対パスを返す
 */
function fixture(name: string): string
{
  return path.join(fixturesDir, name);
}

describe("loadConfig", () => {
  it("必須項目のみのYAMLでデフォルト値が適用される", () => {
    // 正常系: スキーマデフォルトが乗ったResolvedConfigになる
    const config = loadConfig(fixture("minimal.yml"));

    expect(config.site.title).toBe("Minimal Site");
    expect(config.site.description).toBe("");
    expect(config.docs_dir).toBe("docs");
    expect(config.output_dir).toBe("site");
    expect(config.theme.default_mode).toBe("auto");
    expect(config.markdown.allow_html).toBe(true);
    expect(config.markdown.breaks).toBe(true);
  });

  it("相対パスは設定ファイル基準の絶対パスに解決される", () => {
    // docs_dir等はcwdではなくconfigDir基準で解決する
    const configPath = fixture("relative-paths.yml");
    const config = loadConfig(configPath);
    const configDir = path.dirname(configPath);

    expect(config.configPath).toBe(path.resolve(configPath));
    expect(config.configDir).toBe(configDir);
    expect(config.docsDirAbs).toBe(path.resolve(configDir, "content/docs"));
    expect(config.outputDirAbs).toBe(path.resolve(configDir, "build/site"));
    expect(config.overridesDirAbs).toBe(path.resolve(configDir, "custom_theme"));
  });

  it("site.title欠落はConfigErrorになる", () => {
    // スキーマ違反はキー名を含むメッセージで報告する
    expect(() => loadConfig(fixture("missing-title.yml"))).toThrow(ConfigError);
    try {
      loadConfig(fixture("missing-title.yml"));
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).message).toContain("site.title");
    }
  });

  it("未知キーはConfigErrorになる", () => {
    // タイポ検出のため未知キー名をメッセージに含める
    expect(() => loadConfig(fixture("unknown-key.yml"))).toThrow(ConfigError);
    try {
      loadConfig(fixture("unknown-key.yml"));
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).message).toContain("sitee");
    }
  });

  it("YAML構文エラーは行番号付きのConfigErrorになる", () => {
    // 仕様書2.8: 構文エラーは行番号付きで報告する
    expect(() => loadConfig(fixture("syntax-error.yml"))).toThrow(ConfigError);
    try {
      loadConfig(fixture("syntax-error.yml"));
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).message).toMatch(/YAML構文エラー \(\d+:\d+\)/);
    }
  });

  it("ファイル不在はmkdocsgen initを促すConfigErrorになる", () => {
    // 仕様書2.8: 不在時はinit実行を促す
    const missing = path.join(fixturesDir, "does-not-exist.yml");
    expect(() => loadConfig(missing)).toThrow(ConfigError);
    try {
      loadConfig(missing);
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).message).toContain("mkdocsgen init");
      expect((error as ConfigError).message).toContain(path.resolve(missing));
    }
  });

  it("plugins.builtinのみの指定は正常にパースされる", () => {
    // 組み込みプラグインはpath無しでbuiltin名だけ指定できる
    const config = loadConfig(fixture("plugin-builtin.yml"));

    expect(config.plugins).toEqual([
      { builtin: "confluence-export", options: { space: "DOCS", dryRun: true } }
    ]);
  });

  it("plugins.pathとbuiltinを両方指定するとConfigErrorになる", () => {
    // 排他のはずの2項目が両方あるのは設定ミスとして拒否する
    expect(() => loadConfig(fixture("plugin-path-and-builtin.yml"))).toThrow(ConfigError);
    try {
      loadConfig(fixture("plugin-path-and-builtin.yml"));
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).message).toContain("path と builtin のどちらか一方だけ");
    }
  });

  it("plugins.pathもbuiltinも無いとConfigErrorになる", () => {
    // どちらも無いとプラグインの実体を解決できない
    expect(() => loadConfig(fixture("plugin-missing-source.yml"))).toThrow(ConfigError);
    try {
      loadConfig(fixture("plugin-missing-source.yml"));
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).message).toContain("path と builtin のどちらか一方だけ");
    }
  });

  it("型不一致は該当キーと期待型を含むConfigErrorになる", () => {
    // 仕様書2.8: スキーマ違反（型不一致）はキーと期待型を表示する
    expect(() => loadConfig(fixture("type-mismatch.yml"))).toThrow(ConfigError);
    try {
      loadConfig(fixture("type-mismatch.yml"));
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const message = (error as ConfigError).message;
      expect(message).toContain("site.title");
      // zodのメッセージに expected / received が含まれること
      expect(message.toLowerCase()).toMatch(/expected|string/);
    }
  });
});

/** 環境変数展開テストで作った一時ディレクトリの掃除用 */
const projectCleanups: Array<() => void> = [];

afterEach(() => {
  // vi.stubEnvで差し替えた環境変数と一時ディレクトリを元に戻す
  vi.unstubAllEnvs();
  while (projectCleanups.length > 0) {
    projectCleanups.pop()?.();
  }
});

/**
 * 一時ディレクトリへ設定ファイル（と任意で.env）を書き出し、設定ファイルの絶対パスを返す
 */
function writeProject(yml: string, dotenv?: string, subDir = ""): string
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mkdocsgen-load-"));
  projectCleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const configDir = path.join(root, subDir);
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "mkdocsgen.yml"), yml, "utf-8");
  if (dotenv !== undefined) {
    fs.writeFileSync(path.join(configDir, ".env"), dotenv, "utf-8");
  }
  return path.join(configDir, "mkdocsgen.yml");
}

/**
 * loadConfigの例外を捕まえて返す
 */
function catchConfigError(fn: () => unknown): ConfigError
{
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return error as ConfigError;
  }
  throw new Error("ConfigErrorが発生しませんでした");
}

describe("loadConfig の環境変数展開", () => {
  it("設定ファイルと同じディレクトリの.envとOS環境変数を使い、OS側を優先する", () => {
    vi.stubEnv("MKDOCSGEN_LT_TITLE", "CI Documentation");
    const configPath = writeProject([
      "site:",
      "  title: '${MKDOCSGEN_LT_TITLE:-My Documentation}'",
      "  base_url: '${MKDOCSGEN_LT_BASE:-/}'",
      "output_dir: '${MKDOCSGEN_LT_OUT:-site}'"
    ].join("\n") + "\n", "MKDOCSGEN_LT_TITLE=Internal\nMKDOCSGEN_LT_BASE=/manual/\nMKDOCSGEN_LT_OUT=build/site\n", "nested/project");

    const config = loadConfig(configPath);

    expect(config.site.title).toBe("CI Documentation");
    expect(config.site.base_url).toBe("/manual/");
    expect(config.output_dir).toBe("build/site");
    expect(config.outputDirAbs).toBe(path.resolve(path.dirname(configPath), "build/site"));
  });

  it("OS側の空文字は設定済みとみなし.envへフォールバックしない", () => {
    vi.stubEnv("MKDOCSGEN_LT_EMPTY", "");
    const configPath = writeProject([
      "site:",
      "  title: 'T'",
      "  description: '${MKDOCSGEN_LT_EMPTY}'",
      "  copyright: '${MKDOCSGEN_LT_EMPTY:-default}'"
    ].join("\n") + "\n", "MKDOCSGEN_LT_EMPTY=file\n");

    const config = loadConfig(configPath);

    expect(config.site.description).toBe("");
    expect(config.site.copyright).toBe("default");
  });

  it("quoted / plain / block scalar を同じ規則で展開する", () => {
    vi.stubEnv("MKDOCSGEN_LT_V", "val");
    const configPath = writeProject([
      "site:",
      "  title: \"${MKDOCSGEN_LT_V}-double\"",
      "  description: ${MKDOCSGEN_LT_V}-plain",
      "  copyright: |-",
      "    block ${MKDOCSGEN_LT_V}",
      "  base_url: '${MKDOCSGEN_LT_V}-single'"
    ].join("\n") + "\n");

    const config = loadConfig(configPath);

    expect(config.site.title).toBe("val-double");
    expect(config.site.description).toBe("val-plain");
    expect(config.site.copyright).toBe("block val");
    expect(config.site.base_url).toBe("val-single");
  });

  it("docs/output/themeのパスは展開後に設定ファイル基準の絶対パスへ解決する", () => {
    const configPath = writeProject([
      "site:",
      "  title: T",
      "docs_dir: '${MKDOCSGEN_LT_DOCS_ROOT:-content}/docs'",
      "output_dir: '${MKDOCSGEN_LT_OUT:-site}'",
      "theme:",
      "  overrides_dir: '${MKDOCSGEN_LT_THEME:-custom_theme}'",
      "  custom_css:",
      "    - '${MKDOCSGEN_LT_ASSET:-assets}/custom.css'"
    ].join("\n") + "\n", "MKDOCSGEN_LT_OUT=build/out\n");
    const configDir = path.dirname(configPath);

    const config = loadConfig(configPath);

    expect(config.docsDirAbs).toBe(path.resolve(configDir, "content/docs"));
    expect(config.outputDirAbs).toBe(path.resolve(configDir, "build/out"));
    expect(config.overridesDirAbs).toBe(path.resolve(configDir, "custom_theme"));
    expect(config.theme.custom_css).toEqual(["assets/custom.css"]);
  });

  it("theme enum・nav・exclude・plugins.optionsも展開しスキーマ検証する", () => {
    vi.stubEnv("MKDOCSGEN_LT_MODE", "dark");
    const configPath = writeProject([
      "site:",
      "  title: T",
      "theme:",
      "  default_mode: '${MKDOCSGEN_LT_MODE}'",
      "nav:",
      "  - title: '${MKDOCSGEN_LT_NAV:-Guide}'",
      "    path: guide/index.md",
      "exclude:",
      "  - '${MKDOCSGEN_LT_EXCLUDE:-drafts}/**'",
      "plugins:",
      "  - builtin: confluence-export",
      "    options:",
      "      space: '${MKDOCSGEN_LT_SPACE:-DOCS}'",
      "      parentPageId: '${MKDOCSGEN_LT_PARENT:-12345}'",
      "      dryRun: true"
    ].join("\n") + "\n");

    const config = loadConfig(configPath);

    expect(config.theme.default_mode).toBe("dark");
    expect(config.nav).toEqual([{ title: "Guide", path: "guide/index.md" }]);
    expect(config.exclude).toEqual(["drafts/**"]);
    expect(config.plugins).toEqual([
      { builtin: "confluence-export", options: { space: "DOCS", parentPageId: "12345", dryRun: true } }
    ]);
  });

  it("enumに合わない展開結果はzodエラーになり、環境変数の値をメッセージに含めない", () => {
    vi.stubEnv("MKDOCSGEN_LT_MODE", "secret-mode-value");
    const configPath = writeProject("site:\n  title: T\ntheme:\n  default_mode: '${MKDOCSGEN_LT_MODE}'\n");

    const error = catchConfigError(() => loadConfig(configPath));

    expect(error.message).toContain("theme.default_mode");
    expect(error.message).not.toContain("secret-mode-value");
  });

  it("serve.portやmarkdownのbooleanへ文字列式を書くと型不一致になる（自動型変換しない）", () => {
    const configPath = writeProject([
      "site:",
      "  title: T",
      "serve:",
      "  port: '${MKDOCSGEN_LT_PORT:-3000}'",
      "markdown:",
      "  allow_html: '${MKDOCSGEN_LT_HTML:-true}'"
    ].join("\n") + "\n");

    const error = catchConfigError(() => loadConfig(configPath));

    expect(error.message).toContain("serve.port");
    expect(error.message).toContain("markdown.allow_html");
  });

  it("変数の値にYAML構文や改行が含まれても文字列のまま扱い、設定構造を変えない", () => {
    vi.stubEnv("MKDOCSGEN_LT_TRICKY", "x\noutput_dir: /etc # !!js/function");
    const configPath = writeProject("site:\n  title: '${MKDOCSGEN_LT_TRICKY}'\n");

    const config = loadConfig(configPath);

    expect(config.site.title).toBe("x\noutput_dir: /etc # !!js/function");
    expect(config.output_dir).toBe("site");
  });

  it("未定義変数・不正な式はパス付きのConfigErrorになる", () => {
    const undefinedPath = writeProject("site:\n  title: '${MKDOCSGEN_LT_UNDEFINED}'\n");
    const invalidPath = writeProject([
      "site:",
      "  title: T",
      "plugins:",
      "  - builtin: confluence-export",
      "    options:",
      "      space: '${MKDOCSGEN_LT_A:-${MKDOCSGEN_LT_B}}'"
    ].join("\n") + "\n");

    expect(catchConfigError(() => loadConfig(undefinedPath)).message)
      .toBe("site.title: 環境変数 MKDOCSGEN_LT_UNDEFINED が未設定です");
    expect(catchConfigError(() => loadConfig(invalidPath)).message)
      .toBe("plugins[0].options.space: 環境変数の参照構文が不正です");
  });

  it("展開後も未知キー・必須欠落は従来通りzodのエラーになる", () => {
    const unknownKeyPath = writeProject("site:\n  title: '${MKDOCSGEN_LT_T:-x}'\nsitee: 1\n");
    const missingPath = writeProject("site:\n  description: '${MKDOCSGEN_LT_D:-x}'\n");

    expect(catchConfigError(() => loadConfig(unknownKeyPath)).message).toContain("sitee");
    expect(catchConfigError(() => loadConfig(missingPath)).message).toContain("site.title");
  });

  it("YAML構文エラーは.envより先に報告する", () => {
    // .envが読めない状態でも、YAML構文エラーの方を優先して報告する
    const configPath = writeProject("site:\n  title: [\nbad\n");
    fs.mkdirSync(path.join(path.dirname(configPath), ".env"));

    expect(catchConfigError(() => loadConfig(configPath)).message).toMatch(/YAML構文エラー \(\d+:\d+\)/);
  });

  it("スキーマのデフォルトは展開後に適用され、項目欠落と空文字の式を区別する", () => {
    const configPath = writeProject([
      "site:",
      "  title: T",
      "  base_url: '${MKDOCSGEN_LT_BASE:-}'"
    ].join("\n") + "\n");

    const config = loadConfig(configPath);

    // base_urlは空文字の式なので空文字、descriptionは欠落なのでスキーマデフォルト
    expect(config.site.base_url).toBe("");
    expect(config.site.description).toBe("");
    expect(config.output_dir).toBe("site");
  });

  it("公開loadConfigはprocess.envを変更せず、プロジェクトごとの.envを分離して使う", () => {
    const first = writeProject("site:\n  title: '${MKDOCSGEN_LT_PROJECT}'\n", "MKDOCSGEN_LT_PROJECT=first\n");
    const second = writeProject("site:\n  title: '${MKDOCSGEN_LT_PROJECT}'\n", "MKDOCSGEN_LT_PROJECT=second\n");
    const before = { ...process.env };

    expect(loadConfig(first).site.title).toBe("first");
    expect(loadConfig(second).site.title).toBe("second");
    expect(process.env.MKDOCSGEN_LT_PROJECT).toBeUndefined();
    expect({ ...process.env }).toEqual(before);
  });

  it("ResolvedConfigに環境スナップショットを混入させない", () => {
    const configPath = writeProject("site:\n  title: T\n", "MKDOCSGEN_LT_SECRET=hidden\n");

    const config = loadConfig(configPath);

    expect(JSON.stringify(config)).not.toContain("hidden");
    expect(Object.keys(config)).not.toContain("environment");
  });

  it(".envが読めない場合はパスとエラー種別を含むConfigErrorになる", () => {
    const configPath = writeProject("site:\n  title: T\n");
    const envPath = path.join(path.dirname(configPath), ".env");
    fs.mkdirSync(envPath);

    const error = catchConfigError(() => loadConfig(configPath));

    expect(error.message).toContain(".env の読み込みに失敗しました");
    expect(error.message).toContain(envPath);
    expect(error.message).toMatch(/\(E[A-Z]+\)/);
  });

  it("YAMLエイリアスの循環はエラー、非循環の共有は正常に展開する", () => {
    const cyclicPath = writeProject([
      "site:",
      "  title: T",
      "plugins:",
      "  - builtin: x",
      "    options: &opts",
      "      self: *opts"
    ].join("\n") + "\n");
    const sharedPath = writeProject([
      "site:",
      "  title: T",
      "plugins:",
      "  - builtin: a",
      "    options: &opts",
      "      space: '${MKDOCSGEN_LT_SPACE:-DOCS}'",
      "  - builtin: b",
      "    options: *opts"
    ].join("\n") + "\n");

    expect(catchConfigError(() => loadConfig(cyclicPath)).message)
      .toBe("plugins[0].options.self: 設定に循環参照があります");
    expect(loadConfig(sharedPath).plugins.map((plugin) => plugin.options)).toEqual([
      { space: "DOCS" },
      { space: "DOCS" }
    ]);
  });

  it("$${...}でリテラルの${...}を書ける", () => {
    const configPath = writeProject("site:\n  title: 'Cost $${PRICE}'\n");

    expect(loadConfig(configPath).site.title).toBe("Cost ${PRICE}");
  });
});

describe("loadConfigWithEnvironment", () => {
  it("設定と環境スナップショットを返す", () => {
    const configPath = writeProject("site:\n  title: '${MKDOCSGEN_LT_T}'\n", "MKDOCSGEN_LT_T=from-file\n");

    const loaded = loadConfigWithEnvironment(configPath);

    expect(loaded.config.site.title).toBe("from-file");
    expect(loaded.environment.projectEntries).toEqual({ MKDOCSGEN_LT_T: "from-file" });
  });

  it("渡された環境スナップショットを再利用し、.envを読み直さない", () => {
    const configPath = writeProject("site:\n  title: '${MKDOCSGEN_LT_T}'\n", "MKDOCSGEN_LT_T=first\n");
    const initial = loadConfigWithEnvironment(configPath);
    fs.writeFileSync(path.join(path.dirname(configPath), ".env"), "MKDOCSGEN_LT_T=second\n", "utf-8");

    const reloaded = loadConfigWithEnvironment(configPath, initial.environment);

    expect(reloaded.config.site.title).toBe("first");
    expect(reloaded.environment).toBe(initial.environment);
  });
});
