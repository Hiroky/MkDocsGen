import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BuildError, runBuild } from "../../src/build/pipeline.js";
import { ConfigError } from "../../src/config/load.js";
import { Logger } from "../../src/logger.js";
import { copyBasicSite } from "./helpers.js";

/** 各テストで作った一時ディレクトリの掃除用 */
const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

/**
 * ビルド用の一時プロジェクトを作る
 */
function createBuildProject(options: {
  files?: Record<string, string>;
  yml?: string;
} = {}): { root: string; configPath: string }
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mkdocsgen-build-"));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));

  const yml = options.yml ?? [
    "site:",
    "  title: Build Test",
    "docs_dir: docs",
    "output_dir: site",
    "markdown:",
    "  allow_html: true"
  ].join("\n") + "\n";

  fs.writeFileSync(path.join(root, "mkdocsgen.yml"), yml, "utf-8");

  const files = options.files ?? {
    "index.md": "# Home\n\nWelcome.\n"
  };
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, "docs", rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf-8");
  }

  return { root, configPath: path.join(root, "mkdocsgen.yml") };
}

/**
 * 出力を捨てるロガーを作る
 */
function silentLogger(verbose = false): Logger
{
  return new Logger(verbose, { stdout: () => {}, stderr: () => {} });
}

/**
 * ANSIエスケープシーケンスを除去する
 */
function stripAnsi(text: string): string
{
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

/**
 * infoログを収集するロガーを作る
 */
function capturingInfoLogger(): { logger: Logger; infos: string[]; warnings: string[] }
{
  const infos: string[] = [];
  const warnings: string[] = [];
  const logger = new Logger(false, {
    stdout: (line) => infos.push(line),
    stderr: (line) => warnings.push(stripAnsi(line).replace(/^.*?warn:\s*/, ""))
  });
  return { logger, infos, warnings };
}

describe("runBuild", () => {
  afterEach(() => {
    delete process.env.MKDOCSGEN_TEST_DOTENV;
    delete process.env.MKDOCSGEN_TEST_EXISTING;
  });

  it("mkdocsgen.ymlと同じフォルダの.envの値をprocess.envへ反映する（既存envは上書きしない）", async () => {
    process.env.MKDOCSGEN_TEST_EXISTING = "from-shell";
    const { root, configPath } = createBuildProject({
      files: { "index.md": "# Home\n" }
    });
    fs.writeFileSync(
      path.join(root, ".env"),
      "MKDOCSGEN_TEST_DOTENV=from-dotenv\nMKDOCSGEN_TEST_EXISTING=from-dotenv\n",
      "utf-8"
    );
    const { logger } = capturingInfoLogger();

    await runBuild({ configPath, strict: false, clean: false, verbose: false }, logger);

    expect(process.env.MKDOCSGEN_TEST_DOTENV).toBe("from-dotenv");
    expect(process.env.MKDOCSGEN_TEST_EXISTING).toBe("from-shell");
  });

  it("正常ビルドでHTMLを出力しサマリを返す", async () => {
    // ページ数・警告数・所要時間が結果とログに出る
    const { configPath } = createBuildProject({
      files: {
        "index.md": "# Home\n",
        "guide.md": "# Guide\n"
      }
    });
    const { logger, infos } = capturingInfoLogger();

    const result = await runBuild({
      configPath,
      strict: false,
      clean: false,
      verbose: false
    }, logger);

    expect(result.pageCount).toBe(2);
    expect(result.warnCount).toBe(0);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(infos.some((line) => /2ページを出力 \(警告0件, .+秒\)/.test(line))).toBe(true);
  });

  it("ビルドでsearch-index.jsonとsearch-index.jsを出力する", async () => {
    // 全文検索用インデックスがページ数ぶんdocumentsを持つこと（JSON確認用・JS読込用）
    const { root, configPath } = createBuildProject({
      files: {
        "index.md": "# Home\n\nWelcome home.\n",
        "guide.md": "# Guide\n\nHow to use.\n"
      }
    });

    await runBuild({
      configPath,
      strict: false,
      clean: false,
      verbose: false
    }, silentLogger());

    const assetsDir = path.join(root, "site", "assets");
    const indexPath = path.join(assetsDir, "search-index.json");
    const indexJsPath = path.join(assetsDir, "search-index.js");
    expect(fs.existsSync(indexPath)).toBe(true);
    expect(fs.existsSync(indexJsPath)).toBe(true);
    const index = JSON.parse(fs.readFileSync(indexPath, "utf-8"));
    expect(index.documents).toHaveLength(2);
    expect(index.documents.map((d: { id: string }) => d.id).sort()).toEqual([
      "guide.html",
      "index.html"
    ]);
    expect(index.documents.some((d: { text: string }) => d.text.includes("Welcome"))).toBe(true);
    expect(fs.readFileSync(indexJsPath, "utf-8")).toContain("__MKDOCSGEN_SEARCH_INDEX__");
  });

  it("--cleanで出力ディレクトリ内のゴミファイルを消す", async () => {
    // 事前クリアが効くこと
    const { root, configPath } = createBuildProject();
    const siteDir = path.join(root, "site");
    fs.mkdirSync(siteDir, { recursive: true });
    const junk = path.join(siteDir, "junk.txt");
    fs.writeFileSync(junk, "old", "utf-8");

    await runBuild({
      configPath,
      strict: false,
      clean: true,
      verbose: false
    }, silentLogger());

    expect(fs.existsSync(junk)).toBe(false);
    expect(fs.existsSync(path.join(siteDir, "index.html"))).toBe(true);
  });

  it("--cleanはoutput_dirがプロジェクトルートのとき拒否する", async () => {
    // lessons: output_dir: . はソースごと消えるため拒否
    const { configPath } = createBuildProject({
      yml: [
        "site:",
        "  title: Unsafe",
        "docs_dir: docs",
        "output_dir: .",
        "markdown:",
        "  allow_html: true"
      ].join("\n") + "\n"
    });

    await expect(runBuild({
      configPath,
      strict: false,
      clean: true,
      verbose: false
    }, silentLogger())).rejects.toThrow(BuildError);
  });

  it("--cleanはoutput_dirがdocs_dirと同じとき拒否する", async () => {
    // lessons: docsと同一はソース消失を防ぐ
    const { configPath } = createBuildProject({
      yml: [
        "site:",
        "  title: Unsafe",
        "docs_dir: docs",
        "output_dir: docs",
        "markdown:",
        "  allow_html: true"
      ].join("\n") + "\n"
    });

    await expect(runBuild({
      configPath,
      strict: false,
      clean: true,
      verbose: false
    }, silentLogger())).rejects.toThrow(BuildError);
  });

  it("リンク切れがあるとき警告を積みビルドは成功する", async () => {
    // 通常ビルドは警告のみで成功
    const { configPath } = createBuildProject({
      files: {
        "index.md": "# Home\n\n[x](./missing.md)\n"
      }
    });
    const { logger, warnings } = capturingInfoLogger();

    const result = await runBuild({
      configPath,
      strict: false,
      clean: false,
      verbose: false
    }, logger);

    expect(result.warnCount).toBeGreaterThanOrEqual(1);
    expect(warnings.some((w) => w.includes("リンク切れ"))).toBe(true);
  });

  it("--strict時にリンク切れ警告があるとBuildErrorになる", async () => {
    // 仕様書7.3: strict失敗
    const { configPath } = createBuildProject({
      files: {
        "index.md": "# Home\n\n[x](./missing.md)\n"
      }
    });

    await expect(runBuild({
      configPath,
      strict: true,
      clean: false,
      verbose: false
    }, silentLogger())).rejects.toThrow(/strictモード/);
  });

  describe("主要ページのHTMLスナップショットが一致する", () => {
    it.each(["index.html", "a.html", "b/c.html"])("%s", async (relPath) => {
      // Phase4以降の統合回帰。フィクスチャをコピーしてビルドする
      const fixture = copyBasicSite();
      cleanups.push(fixture.cleanup);

      await runBuild({
        configPath: fixture.configPath,
        strict: false,
        clean: false,
        verbose: false
      }, silentLogger());

      const html = fs.readFileSync(path.join(fixture.outputDir, relPath), "utf-8");
      expect(html).toMatchSnapshot();
    });
  });
});

describe("runBuild の環境変数展開", () => {
  afterEach(() => {
    // テストで反映・差し替えた環境変数を確実に元へ戻す
    vi.unstubAllEnvs();
    delete process.env.MKDOCSGEN_BT_TITLE;
    delete process.env.MKDOCSGEN_BT_OUT;
    delete process.env.MKDOCSGEN_BT_PLUGIN_VALUE;
  });

  it("titleとoutput_dirを.envとOS環境変数で展開してビルドする", async () => {
    vi.stubEnv("MKDOCSGEN_BT_TITLE", "CI Documentation");
    const { root, configPath } = createBuildProject({
      yml: [
        "site:",
        "  title: '${MKDOCSGEN_BT_TITLE:-My Documentation}'",
        "docs_dir: docs",
        "output_dir: '${MKDOCSGEN_BT_OUT:-site}'"
      ].join("\n") + "\n"
    });
    fs.writeFileSync(path.join(root, ".env"), "MKDOCSGEN_BT_TITLE=Internal\nMKDOCSGEN_BT_OUT=build/site\n", "utf-8");

    await runBuild({ configPath, strict: false, clean: false, verbose: false }, silentLogger());

    const html = fs.readFileSync(path.join(root, "build/site/index.html"), "utf-8");
    expect(html).toContain("CI Documentation");
    expect(fs.existsSync(path.join(root, "site"))).toBe(false);
  });

  it("プラグインが参照するprocess.envと展開結果が同じ.envの値になる", async () => {
    const { root, configPath } = createBuildProject({
      yml: [
        "site:",
        "  title: T",
        "docs_dir: docs",
        "output_dir: site",
        "plugins:",
        "  - path: '${MKDOCSGEN_BT_PLUGIN_DIR:-./plugins}/probe.mjs'",
        "    options:",
        "      expanded: '${MKDOCSGEN_BT_PLUGIN_VALUE}'"
      ].join("\n") + "\n"
    });
    fs.writeFileSync(path.join(root, ".env"), "MKDOCSGEN_BT_PLUGIN_VALUE=from-dotenv\n", "utf-8");
    fs.mkdirSync(path.join(root, "plugins"), { recursive: true });
    // configResolved時点のoptionsとprocess.envの値をファイルへ書き出すプラグイン
    fs.writeFileSync(path.join(root, "plugins/probe.mjs"), [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      "export default function createPlugin(options) {",
      "  return {",
      "    name: 'probe',",
      "    configResolved(config) {",
      "      const record = { option: options.expanded, env: process.env.MKDOCSGEN_BT_PLUGIN_VALUE };",
      "      fs.writeFileSync(path.join(config.configDir, 'probe.json'), JSON.stringify(record));",
      "    }",
      "  };",
      "}"
    ].join("\n"), "utf-8");

    await runBuild({ configPath, strict: false, clean: false, verbose: false }, silentLogger());

    const record = JSON.parse(fs.readFileSync(path.join(root, "probe.json"), "utf-8"));
    expect(record).toEqual({ option: "from-dotenv", env: "from-dotenv" });
  });

  it("未定義変数があると--cleanでも出力を削除せずConfigErrorで止まる", async () => {
    const { root, configPath } = createBuildProject({
      yml: [
        "site:",
        "  title: '${MKDOCSGEN_BT_UNDEFINED}'",
        "docs_dir: docs",
        "output_dir: site"
      ].join("\n") + "\n"
    });
    const sentinel = path.join(root, "site/sentinel.txt");
    fs.mkdirSync(path.dirname(sentinel), { recursive: true });
    fs.writeFileSync(sentinel, "keep", "utf-8");

    await expect(runBuild({ configPath, strict: false, clean: true, verbose: false }, silentLogger()))
      .rejects.toThrow(ConfigError);
    expect(fs.existsSync(sentinel)).toBe(true);
  });

  it.each([
    [".", "プロジェクトルート"],
    ["", "空文字（プロジェクトルート）"],
    ["docs", "docs_dirと同じ"],
    ["../outside", "プロジェクト外"]
  ])("展開後のoutput_dirが危険な場合（%s: %s）は--cleanを拒否する", async (outputDir) => {
    vi.stubEnv("MKDOCSGEN_BT_OUT", outputDir);
    const { root, configPath } = createBuildProject({
      yml: [
        "site:",
        "  title: Unsafe",
        "docs_dir: docs",
        "output_dir: '${MKDOCSGEN_BT_OUT}'"
      ].join("\n") + "\n"
    });

    await expect(runBuild({ configPath, strict: false, clean: true, verbose: false }, silentLogger()))
      .rejects.toThrow(BuildError);
    // ソースが消えていないこと
    expect(fs.existsSync(path.join(root, "docs/index.md"))).toBe(true);
  });

  it("展開後の安全なoutput_dirでは--cleanで対象出力だけを削除して再生成する", async () => {
    vi.stubEnv("MKDOCSGEN_BT_OUT", "build/site");
    const { root, configPath } = createBuildProject({
      yml: [
        "site:",
        "  title: Clean",
        "docs_dir: docs",
        "output_dir: '${MKDOCSGEN_BT_OUT}'"
      ].join("\n") + "\n"
    });
    const junk = path.join(root, "build/site/junk.txt");
    const sibling = path.join(root, "build/keep.txt");
    fs.mkdirSync(path.dirname(junk), { recursive: true });
    fs.writeFileSync(junk, "old", "utf-8");
    fs.writeFileSync(sibling, "keep", "utf-8");

    await runBuild({ configPath, strict: false, clean: true, verbose: false }, silentLogger());

    expect(fs.existsSync(junk)).toBe(false);
    expect(fs.existsSync(sibling)).toBe(true);
    expect(fs.existsSync(path.join(root, "build/site/index.html"))).toBe(true);
  });

  it("Confluenceのoptions.passwordは${...}で書いても従来通り拒否し、値をエラーに含めない", async () => {
    vi.stubEnv("MKDOCSGEN_BT_SECRET", "super-secret-password");
    const { configPath } = createBuildProject({
      yml: [
        "site:",
        "  title: T",
        "docs_dir: docs",
        "output_dir: site",
        "plugins:",
        "  - builtin: confluence-export",
        "    options:",
        "      space: DOCS",
        "      dryRun: true",
        "      password: '${MKDOCSGEN_BT_SECRET}'"
      ].join("\n") + "\n"
    });

    const error = await runBuild({ configPath, strict: false, clean: false, verbose: false }, silentLogger())
      .then(() => undefined, (reason: unknown) => reason as Error);

    expect(error).toBeInstanceOf(Error);
    expect(error!.message).toContain("options.password");
    expect(error!.message).not.toContain("super-secret-password");
  });
});
