#!/usr/bin/env node
/**
 * 给产品的每一份 latest.json 各出一段 Linux 片段，交给产品自己的发布流程合进三个平台共用的那份 latest.json。
 * 只有产品表里配了 updaterManifests 的形态才出（现在是 Me；官方版的 Linux 更新走 DAB 登记，见 register-release.mjs）。
 * 输出按清单地址分段，顺序同产品表（更新插件试的顺序）：
 *
 *   { "<清单地址>": { "version": "0.4.6",
 *       "platforms": { "linux-deb": { "url": "<这份清单的下载模板套上版本和文件名>", "signature": "<.sig 内容>" },
 *                      "linux-rpm": { ... } } },
 *     "<下一份清单地址>": { ... } }
 *
 * - version 是应用和 latest.json 比的版本（不带修订号，修订号只在 deb/rpm 这一层）；
 * - 包按仓库的版本和修订号算出文件名，在 --dir 里找；签名是包旁边的「文件名.sig」，由用户在发版机上用这个
 *   产品自己的更新钥匙签好放过来（Linux 出包机不放私钥）；
 * - 签名用 STABLEDGE_UPDATER_PUBKEY 验过才写；这把公钥是产品不许用的（官方版那把）就拒绝。
 *
 * 用法（仓库根）：STABLEDGE_LINUX_PRODUCT=me STABLEDGE_UPDATER_PUBKEY=... \
 *   node scripts/linux/update-fragment.mjs --dir <包目录> [--out <文件>]
 * 退出码：0 写好了，1 缺包、签名不对或这个形态不出片段，2 参数错误。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { verifyUpdaterSignature } from "../installer-shell-release.mjs";
import { UPDATER_ENV } from "../release-updater.mjs";
import { requiredRelease } from "./apply-revision.mjs";
import { CURRENT_PRODUCT } from "./linux-product.mjs";
import { DOWNLOAD_VAR } from "./linux-product-table.mjs";
import { CHECK_EXIT, PKG_KIND } from "./package-constants.mjs";
import { DESKTOP_SPEC, packageFileName } from "./package-flavor.mjs";
import { CheckError } from "./package-io.mjs";
import { updaterKeyId } from "./package-product.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const LOG_PREFIX = "[update-fragment]";
const OPTION = { DIR: "dir", OUT: "out" };
const SIG_SUFFIX = ".sig";
const JSON_INDENT = 2;
/**
 * 键和 Me 客户端算的通道一致：src/api/updatePolicyConstants.ts 的 STATIC_MANIFEST_TARGET（LINUX_DEB、LINUX_RPM），
 * 实际按宿主给的安装包类型分，不带架构（只出 x86_64）。两边一字不差由 update-fragment.test.mjs 核。
 */
export const PLATFORM_KEYS = {
  [PKG_KIND.DEB]: "linux-deb",
  [PKG_KIND.RPM]: "linux-rpm",
};
/** 文件名会原样拼进下载地址，不许有要转义的字符。 */
const URL_SAFE_NAME = /^[A-Za-z0-9._+-]+$/;

/**
 * 纯函数：packages 是 { deb: { name, signature }, rpm: { ... } }，download 是产品表里某一份清单的下载模板。
 * 返回 { fragment, problems }，problems 不空时 fragment 为 null。
 */
export function buildFragment({ version, download, packages }) {
  const problems = [];
  const platforms = {};
  for (const [kind, key] of Object.entries(PLATFORM_KEYS)) {
    const item = packages[kind];
    if (!item) {
      problems.push(`缺 ${kind} 包`);
      continue;
    }
    if (!URL_SAFE_NAME.test(item.name))
      problems.push(`文件名 ${item.name} 里有不能直接放进地址的字符`);
    if (!item.signature) problems.push(`${item.name} 没有更新签名`);
    platforms[key] = {
      url: download
        .replaceAll(DOWNLOAD_VAR.VERSION, version)
        .replaceAll(DOWNLOAD_VAR.FILE, item.name),
      signature: item.signature,
    };
  }
  return problems.length > 0
    ? { fragment: null, problems }
    : { fragment: { version, platforms }, problems };
}

function fail(message) {
  throw new CheckError(CHECK_EXIT.FAILED, message);
}

function loadPackage(dir, name, pubkey) {
  const file = path.join(dir, name);
  const sigFile = `${file}${SIG_SUFFIX}`;
  if (!fs.existsSync(file)) fail(`没有 ${file}（文件名按仓库的版本和修订号算）`);
  if (!fs.existsSync(sigFile)) fail(`没有 ${sigFile}：先在发版机上用这个产品的更新钥匙签`);
  const signature = fs.readFileSync(sigFile, "utf-8").trim();
  const problem = verifyUpdaterSignature(fs.readFileSync(file), signature, pubkey);
  if (problem) fail(`${name} 的更新签名不能用：${problem}`);
  return { name, signature };
}

function main(argv) {
  let values;
  try {
    const options = Object.fromEntries(
      Object.values(OPTION).map((name) => [name, { type: "string" }]),
    );
    ({ values } = parseArgs({ args: argv, strict: true, allowPositionals: false, options }));
  } catch (err) {
    throw new CheckError(CHECK_EXIT.USAGE, err.message);
  }
  if (!values[OPTION.DIR]) throw new CheckError(CHECK_EXIT.USAGE, `缺参数 --${OPTION.DIR}`);
  const product = CURRENT_PRODUCT;
  if (product.updaterManifests === null) {
    fail(`${product.pkgName} 不出 latest.json 片段（它的 Linux 更新不走 latest.json）`);
  }
  const pubkey = process.env[UPDATER_ENV.PUBKEY];
  if (!pubkey) fail(`没设 ${UPDATER_ENV.PUBKEY}：要用 ${product.pkgName} 自己的更新公钥验签名`);
  const keyId = updaterKeyId(pubkey);
  if (keyId === null || product.forbiddenUpdaterKeyIds.includes(keyId)) {
    fail(`${UPDATER_ENV.PUBKEY} 不是 ${product.pkgName} 能用的更新公钥（${keyId ?? "认不出"}）`);
  }
  const { version, revision } = requiredRelease(REPO_ROOT);
  const dir = path.resolve(values[OPTION.DIR]);
  const packages = Object.fromEntries(
    Object.keys(PLATFORM_KEYS).map((kind) => {
      const name = packageFileName(DESKTOP_SPEC, kind, version, revision);
      return [kind, loadPackage(dir, name, pubkey)];
    }),
  );
  const fragments = {};
  for (const { endpoint, download } of product.updaterManifests) {
    const { fragment, problems } = buildFragment({ version, download, packages });
    if (problems.length > 0) fail(problems.join("；"));
    fragments[endpoint] = fragment;
  }
  const text = `${JSON.stringify(fragments, null, JSON_INDENT)}\n`;
  if (values[OPTION.OUT]) {
    fs.writeFileSync(values[OPTION.OUT], text);
    console.error(
      `${LOG_PREFIX} 写好了 ${values[OPTION.OUT]}（版本 ${version}，修订号 ${revision}）`,
    );
  } else {
    process.stdout.write(text);
  }
  return CHECK_EXIT.OK;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof CheckError)) throw err;
    console.error(`${LOG_PREFIX} ${err.message}`);
    process.exitCode = err.code ?? CHECK_EXIT.FAILED;
  }
}
