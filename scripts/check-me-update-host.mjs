// 检查最终图形版 / 纯终端版宿主，不扫压缩包或不负责读策略的终端客户端。
// node scripts/check-me-update-host.mjs <宿主文件> [<另一个宿主文件> ...]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const API = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/api");

function downloadPage(file, name) {
  const source = fs.readFileSync(path.join(API, file), "utf8");
  const page = new RegExp(`export const ${name}\\s*=\\s*"(https://[^"\\s]+)"`).exec(source)?.[1];
  if (!page) throw new Error(`${file}: 找不到 ${name}`);
  return page;
}

export function checkMeUpdateHost(bytes) {
  const teamPage = downloadPage("updatePolicyConstants.ts", "TEAM_DOWNLOAD_PAGE_URL");
  const mePage = downloadPage("meUpdateUrls.ts", "ME_DOWNLOAD_PAGE_URL");
  for (const encoding of ["utf8", "utf16le"]) {
    if (bytes.includes(Buffer.from(teamPage, encoding)))
      throw new Error(`Me 宿主内含团队版下载页（${encoding}）`);
  }
  if (!bytes.includes(`"${mePage}"`))
    throw new Error("未找到 Me 发行页，请确认检查的是未压缩的宿主");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const hosts = process.argv.slice(2);
  if (!hosts.length) throw new Error("请传入解包后的 Me 宿主文件路径");
  for (const host of hosts) {
    checkMeUpdateHost(fs.readFileSync(host));
    console.log(`[check-me-update-host] OK: ${host}`);
  }
}
