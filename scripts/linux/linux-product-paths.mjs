#!/usr/bin/env node
/**
 * 打出当前产品形态（STABLEDGE_LINUX_PRODUCT）下包检查期望的装进系统的路径，JSON 一行：
 *   { product, files: [...], roots: [...], desktopForbidden: [...], terminal: {...} | null }
 * files 是期望带的文件（必带的、按形态装的、安装脚本放的，这个形态出纯终端包时连它的 /usr/bin 程序、命令软链、
 * 标记文件一起算：同一个形态的两种包互斥，不同形态的哪两种都要能同机），roots 是只属于这个包的放行目录。
 * package-constants.mjs 加载时按环境取形态，一个进程只能看一种，所以并存检查（linux-product.test.mjs）
 * 为每个形态各起一个进程跑本脚本，再两两求交集。纯读常量，不碰文件系统。
 * desktopForbidden、terminal 是两种包型在这个形态下的期望值里和名字有关的几项（package-flavor.mjs），
 * 给单测核对 Me 的纯终端包；这个形态不出纯终端包时 terminal 是 null。
 */
import { DESKTOP_SPEC, PKG_FLAVOR, flavorSpec } from "./package-flavor.mjs";
import {
  ALLOWED_ROOTS,
  DESKTOP_BIN_PROGRAMS,
  DESKTOP_ENTRY_FILE,
  HOOK_PAYLOAD_FILES,
  PACKAGE_KIND_FILE,
  PKG_NAME,
  REQUIRED_FILES,
  SHARED_PACKAGE_FILES,
  TERMINAL_BIN_LINKS,
  TERMINAL_BIN_PROGRAMS,
  UPDATE_HELPER_PROGRAM,
  UPDATE_POLICY_FILE,
} from "./package-constants.mjs";
import { CURRENT_LAYOUT, CURRENT_PRODUCT } from "./linux-product.mjs";

const keysOrItems = (value) =>
  Array.isArray(value) ? value : value && typeof value === "object" ? Object.keys(value) : [value];

export function productPaths() {
  const files = [
    ...keysOrItems(REQUIRED_FILES),
    ...keysOrItems(SHARED_PACKAGE_FILES),
    ...keysOrItems(DESKTOP_BIN_PROGRAMS),
    ...keysOrItems(HOOK_PAYLOAD_FILES),
    DESKTOP_ENTRY_FILE,
    UPDATE_HELPER_PROGRAM,
    UPDATE_POLICY_FILE,
    CURRENT_LAYOUT.apparmorPackaged,
    ...(CURRENT_PRODUCT.terminal
      ? [...TERMINAL_BIN_PROGRAMS, ...keysOrItems(TERMINAL_BIN_LINKS), PACKAGE_KIND_FILE]
      : []),
  ].filter((item) => typeof item === "string" && item.startsWith("/"));
  const ownRoots = ALLOWED_ROOTS.filter(
    (root) => root.includes(PKG_NAME) || root === UPDATE_POLICY_FILE,
  );
  return {
    product: CURRENT_PRODUCT.product,
    files: [...new Set(files)].sort(),
    roots: [...new Set(ownRoots)].sort(),
    desktopForbidden: DESKTOP_SPEC.forbiddenPaths,
    terminal: CURRENT_PRODUCT.terminal ? terminalSummary(flavorSpec(PKG_FLAVOR.TERMINAL)) : null,
  };
}

function terminalSummary(spec) {
  return {
    name: spec.name,
    summary: spec.summary,
    binPrograms: spec.binPrograms,
    binLinks: spec.binLinks,
    conflicts: spec.conflicts,
    sharedFiles: spec.sharedFiles,
    requiredFiles: spec.requiredFiles,
  };
}

console.log(JSON.stringify(productPaths()));
