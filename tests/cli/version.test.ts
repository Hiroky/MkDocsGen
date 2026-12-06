import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createProgram } from "../../src/cli/program.js";
import { readPackageVersion } from "../../src/cli/version.js";

/** リポジトリ直下のpackage.json */
const REPO_PACKAGE_JSON = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../package.json");

/** テストで作った一時ディレクトリの掃除用 */
const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

/**
 * 一時ディレクトリへpackage.jsonを書き出し、そのファイルURLを返す
 */
function writePackageJson(content: string): URL
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mkdocsgen-version-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "package.json");
  fs.writeFileSync(filePath, content, "utf-8");
  return pathToFileURL(filePath);
}

describe("readPackageVersion", () => {
  it("指定したpackage.jsonのversionを返す", () => {
    const url = writePackageJson(JSON.stringify({ name: "mkdocsgen", version: "9.8.7-rc.1" }));

    expect(readPackageVersion(url)).toBe("9.8.7-rc.1");
  });

  it("versionが無い・文字列でない・空の場合はエラーにする", () => {
    expect(() => readPackageVersion(writePackageJson(JSON.stringify({ name: "x" })))).toThrow(/version/);
    expect(() => readPackageVersion(writePackageJson(JSON.stringify({ version: 1 })))).toThrow(/version/);
    expect(() => readPackageVersion(writePackageJson(JSON.stringify({ version: "" })))).toThrow(/version/);
  });

  it("引数省略時はパッケージ自身のpackage.jsonのversionを返す", () => {
    const expected = JSON.parse(fs.readFileSync(REPO_PACKAGE_JSON, "utf-8")).version;

    expect(readPackageVersion()).toBe(expected);
  });
});

describe("createProgram のバージョン", () => {
  it("--versionはpackage.jsonのversionを表示する", () => {
    // npm versionでpackage.jsonを更新すればCLIの表示も追従すること
    const expected = JSON.parse(fs.readFileSync(REPO_PACKAGE_JSON, "utf-8")).version;

    expect(createProgram().version()).toBe(expected);
  });
});
