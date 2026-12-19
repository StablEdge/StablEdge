#!/usr/bin/env node
/**
 * 照官方版的随包脚本、配置渲染出别的产品形态（现在只有 Me）的那一份，放到形态的 renderedDir 下，生成后提交进仓库。
 * 这样 Me 的安装脚本、AppArmor 配置、polkit 授权、桌面入口模板和官方版逐行同构：官方版改了，重新渲染一次即可，
 * 不另写一套；--check 只比对不写，和仓库里的不一致就失败（render-product-files.test.mjs 也跑同一个比对）。
 *
 * 换法（renderProductText）：
 *   1. polkit 动作前缀 com.stabledge.update → 形态的 polkitPrefix；
 *   2. 作为一个完整名字出现的包名 stabledge（前面不是字母数字、点、横线，后面不是字母数字）→ 形态的包名，
 *      所以 /usr/share/stabledge/apparmor/stabledge-sandbox → /usr/share/stabledge-me/apparmor/stabledge-me-sandbox，
 *      "stabledge: " 这样的消息前缀、"the stabledge package" 也跟着换；
 *   3. 作为一个完整的词出现的显示名 StablEdge → 形态的显示名。
 * 换完再查一遍：官方布局里的任何一个路径或名字（linux-product.mjs 的 layoutOf）都不许原样留下。
 *
 * 用法（仓库根）：node scripts/linux/render-product-files.mjs [--check]
 * 退出码：0 成功（或比对一致），1 不一致或渲染后仍有官方路径，2 参数错误。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  LINUX_PRODUCT,
  OFFICIAL_PRODUCT,
  PRODUCT_FILE_KEYS,
  layoutOf,
  linuxProduct,
  productFiles,
} from "./linux-product.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const LOG_PREFIX = "[render-product-files]";
const CHECK_FLAG = "--check";
const EXIT = { OK: 0, FAILED: 1, USAGE: 2 };
/** 要渲染的形态：官方版之外的全部。 */
export const RENDERED_PRODUCTS = Object.values(LINUX_PRODUCT)
  .map(linuxProduct)
  .filter((product) => product.renderedDir !== null);
const ENCODING = "utf8";
/** 「完整名字」的边界：包名前面不能紧挨这些字符（否则是别的名字的一部分，比如 com.stabledge）。 */
const NAME_BEFORE = "(?<![\\w.-])";
const NAME_AFTER = "(?![\\w])";
const WORD_BEFORE = "(?<![\\w])";
const WORD_AFTER = "(?![\\w])";
/** 官方布局里的值留没留下：后面紧跟字母数字或横线的不算（那是 Me 的名字，比如 /var/cache/stabledge-me）。 */
const LEFTOVER_AFTER = "(?![\\w-])";

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 官方版的正文 → 形态 to 的正文。 */
export function renderProductText(text, to, from = OFFICIAL_PRODUCT) {
  return text
    .replaceAll(from.polkitPrefix, to.polkitPrefix)
    .replace(
      new RegExp(`${NAME_BEFORE}${escapeRegExp(from.pkgName)}${NAME_AFTER}`, "g"),
      to.pkgName,
    )
    .replace(
      new RegExp(`${WORD_BEFORE}${escapeRegExp(from.displayName)}${WORD_AFTER}`, "g"),
      to.displayName,
    );
}

/** 渲染后的正文里还原样留着的官方路径、名字（去重，按出现先后）。 */
export function officialLeftovers(text, from = OFFICIAL_PRODUCT) {
  const values = [...new Set(Object.values(layoutOf(from)))].filter((value) => value.trim() !== "");
  values.push(from.pkgName, from.polkitPrefix);
  return values.filter((value) => {
    const before = value.startsWith("/") ? "" : NAME_BEFORE;
    return new RegExp(`${before}${escapeRegExp(value.trim())}${LEFTOVER_AFTER}`).test(text);
  });
}

/** 形态 product 要生成的文件：[{ key, source, target, text }]，路径相对仓库根。 */
export function renderPlan(product, readText) {
  const sources = productFiles(OFFICIAL_PRODUCT);
  const targets = productFiles(product);
  return PRODUCT_FILE_KEYS.map((key) => ({
    key,
    source: sources[key],
    target: targets[key],
    text: renderProductText(readText(sources[key]), product),
  }));
}

function readRepoText(relative) {
  return fs.readFileSync(path.join(REPO_ROOT, relative), ENCODING);
}

function main(argv) {
  const unknown = argv.filter((arg) => arg !== CHECK_FLAG);
  if (unknown.length > 0) {
    console.error(`${LOG_PREFIX} 不认识的参数：${unknown.join(" ")}；只认 ${CHECK_FLAG}`);
    return EXIT.USAGE;
  }
  const check = argv.includes(CHECK_FLAG);
  let failed = false;
  for (const product of RENDERED_PRODUCTS) {
    for (const item of renderPlan(product, readRepoText)) {
      const leftovers = officialLeftovers(item.text);
      if (leftovers.length > 0) {
        console.error(`${LOG_PREFIX} ${item.target} 渲染后还留着官方的 ${leftovers.join("、")}`);
        failed = true;
        continue;
      }
      const targetPath = path.join(REPO_ROOT, item.target);
      const current = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, ENCODING) : null;
      if (current === item.text) continue;
      if (check) {
        console.error(
          `${LOG_PREFIX} ${item.target} 和 ${item.source} 渲染出来的不一致：重新跑一次本脚本`,
        );
        failed = true;
        continue;
      }
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, item.text, ENCODING);
      fs.chmodSync(targetPath, fs.statSync(path.join(REPO_ROOT, item.source)).mode);
      console.log(`${LOG_PREFIX} ${item.source} → ${item.target}`);
    }
  }
  return failed ? EXIT.FAILED : EXIT.OK;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
