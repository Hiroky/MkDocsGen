import fs from "node:fs";

/**
 * パッケージ自身のpackage.jsonの場所
 * （src/cli/version.ts からも dist/cli/version.js からも2階層上がパッケージルートになる）
 */
const DEFAULT_PACKAGE_JSON_URL = new URL("../../package.json", import.meta.url);

/**
 * package.jsonのversionを読み取って返す
 */
export function readPackageVersion(packageJsonUrl: URL = DEFAULT_PACKAGE_JSON_URL): string
{
  // npm versionで更新されるpackage.jsonを唯一の情報源とし、CLIの表示とずれないようにする
  const manifest = JSON.parse(fs.readFileSync(packageJsonUrl, "utf-8")) as { version?: unknown };

  // 不正なpackage.jsonで誤ったバージョンを表示しないよう、空でない文字列だけを受け付ける
  if (typeof manifest.version !== "string" || manifest.version === "") {
    throw new Error(`package.json に version が設定されていません: ${packageJsonUrl.href}`);
  }
  return manifest.version;
}
