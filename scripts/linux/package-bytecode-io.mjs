/**
 * 字节码缓存检查里碰文件系统的那一半：读一棵目录里每个 .pyc 的头，把包里内置 Python 的 .pyc 取出来读头。
 * 怎样算合格在 package-bytecode.mjs（纯逻辑）。包检查（check-package.mjs）和出包时编缓存的那一步
 * （compile-bytecode.mjs）共用。只读不改；唯一会写、会删的是自己用 mkdtemp 建的临时目录。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  PACKAGED_PYC_GLOB,
  PYC_HEADER_BYTES,
  PYC_SUFFIX,
  PYTHON_INSTALL_DIR,
  pycFlags,
} from "./package-bytecode.mjs";
import { EXTRACT_DIR_PREFIX } from "./package-constants.mjs";
import { CheckError, extractMatching, withReadAt } from "./package-io.mjs";

/** 一个 .pyc 头里的标志；读不出来返回 null。 */
function readPycFlags(file) {
  try {
    return withReadAt(file, (readAt) => pycFlags(readAt(0, PYC_HEADER_BYTES)));
  } catch {
    return null;
  }
}

/**
 * dir 下的普通文件（路径相对 dir、用 / 分隔），和其中每个 .pyc 头里的标志（读不出来是 null）。
 * dir 是内置 Python 的目录，或者只取出了 .pyc 的同一棵目录；不存在就是什么都没有。不跟符号链接。
 */
export function pythonTree(dir) {
  const tree = { files: [], flags: new Map() };
  if (!fs.existsSync(dir)) return tree;
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const relative = path.relative(dir, file).split(path.sep).join(path.posix.sep);
    tree.files.push(relative);
    if (relative.endsWith(PYC_SUFFIX)) tree.flags.set(relative, readPycFlags(file));
  }
  return tree;
}

/**
 * 包里内置 Python 的每个 .pyc 头里的标志：相对内置 Python 目录的路径 → 标志。一次把全部 .pyc 取到
 * 临时目录（两千个左右，二十多 MB），各读开头十几个字节。
 */
export function packagedPycFlags(kind, file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), EXTRACT_DIR_PREFIX));
  try {
    try {
      extractMatching(kind, file, dir, PACKAGED_PYC_GLOB);
    } catch (err) {
      // 包里一个 .pyc 都没有时 tar 会报错。不在这里记：没取到的 .pyc 在规则那边读成「文件头读不出来」，
      // 源文件没有缓存也由规则报，两种情形都不会漏。
      if (!(err instanceof CheckError)) throw err;
    }
    return pythonTree(path.join(dir, PYTHON_INSTALL_DIR)).flags;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
