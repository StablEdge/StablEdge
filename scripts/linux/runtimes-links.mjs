/**
 * 出包前处理内置运行时里的符号链接。打包工具不保留链接、一律换成目标文件的副本，
 * 规则与原因见 runtimes-constants.mjs 的 LINK_RULES。
 *
 * 这里只动本次解压出来的东西：删链接、把链接指向的同目录文件改名、新建启动脚本；
 * 不覆盖任何已有的普通文件。先把所有链接过一遍规则，有一处不合规就整体失败、一个文件都不动。
 */
import fs from "node:fs";
import path from "node:path";

import {
  EXIT,
  KEEP_LINK_MAX_BYTES,
  LAUNCHER_HERE_LINE,
  LAUNCHER_MODE,
  LAUNCHER_SAFE_PATH,
  LINE_FEED,
  LINK_OP,
  LINK_RULES,
  SH_WRAPPER_FIRST_LINE,
} from "./runtimes-constants.mjs";
import { PrepareError } from "./runtimes-core.mjs";

const POSIX_SEP = "/";
const PARENT_SEGMENT = "..";

export function findLinkRule(rules, relPath) {
  return rules.find((rule) => rule.match.test(relPath)) ?? null;
}

/**
 * 启动脚本：按脚本自己的真实位置找到同目录的 program 并执行，包装到哪个目录都能用。
 * targetArg 非空时作为第一个参数传给 program（相对脚本所在目录）。
 */
export function launcherScript(program, targetArg = null) {
  for (const value of [program, targetArg]) {
    if (value !== null && !LAUNCHER_SAFE_PATH.test(value)) {
      throw new PrepareError(EXIT.LINK_FIX_FAILED, `启动脚本里的路径含不允许的字符：${value}`);
    }
  }
  const extra = targetArg === null ? "" : ` "$here/${targetArg}"`;
  return [
    SH_WRAPPER_FIRST_LINE,
    LAUNCHER_HERE_LINE,
    `exec "$here/${program}"${extra} "$@"`,
    "",
  ].join(LINE_FEED);
}

function toPosix(relPath) {
  return relPath.split(path.sep).join(POSIX_SEP);
}

/** root 下全部符号链接（相对路径，/ 分隔，已排序）；不进入链接指向的目录。 */
export function listLinks(root) {
  const links = [];
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (entry.isSymbolicLink()) links.push(toPosix(path.relative(root, entryPath)));
      else if (entry.isDirectory()) stack.push(entryPath);
    }
  }
  return links.sort();
}

function isInside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel !== "" && !rel.startsWith(PARENT_SEGMENT) && !path.isAbsolute(rel);
}

/** 给一个链接定下要做的事；不合规时返回 problem 文本。 */
function planLink(root, relPath, rules) {
  const linkPath = path.join(root, ...relPath.split(POSIX_SEP));
  const rule = findLinkRule(rules, relPath);
  if (!rule) return { problem: `${relPath}：没有对应的规则` };
  const target = fs.readlinkSync(linkPath);
  const base = { relPath, linkPath, target, op: rule.op };
  if (rule.op === LINK_OP.DROP) return base;
  if (rule.op === LINK_OP.LAUNCHER && !rule.passTarget) return { ...base, run: rule.run };

  const resolved = path.resolve(path.dirname(linkPath), target);
  if (path.isAbsolute(target) || !isInside(root, resolved)) {
    return { problem: `${relPath} -> ${target}：指向目录之外或写的是绝对路径` };
  }
  const stat = fs.statSync(resolved, { throwIfNoEntry: false });
  if (!stat?.isFile()) return { problem: `${relPath} -> ${target}：目标不是普通文件` };
  if (rule.op === LINK_OP.KEEP) {
    if (stat.size <= KEEP_LINK_MAX_BYTES) return base;
    return { problem: `${relPath} -> ${target}：目标 ${stat.size} 字节，超过可直接复制的上限` };
  }
  if (rule.op === LINK_OP.LAUNCHER) return { ...base, run: rule.run, targetArg: toPosix(target) };
  // PROMOTE：目标必须是同目录的真文件，改名才不会影响别的目录。
  if (target.includes(POSIX_SEP) || fs.lstatSync(resolved).isSymbolicLink()) {
    return { problem: `${relPath} -> ${target}：目标不是同目录的真文件，不能改名` };
  }
  return { ...base, resolved, oldName: target };
}

function writeLauncher(filePath, text) {
  // flag "wx"：同名文件已存在就失败，绝不覆盖。
  fs.writeFileSync(filePath, text, { encoding: "utf-8", flag: "wx" });
  fs.chmodSync(filePath, LAUNCHER_MODE);
}

function applyLink(item) {
  if (item.op === LINK_OP.KEEP) return;
  fs.unlinkSync(item.linkPath);
  if (item.op === LINK_OP.LAUNCHER) {
    writeLauncher(item.linkPath, launcherScript(item.run, item.targetArg ?? null));
  } else if (item.op === LINK_OP.PROMOTE) {
    fs.renameSync(item.resolved, item.linkPath);
    writeLauncher(item.resolved, launcherScript(path.basename(item.linkPath)));
  }
}

/**
 * 按规则处理 targetDir 下的全部符号链接，返回各类处理了哪些（相对路径）。
 * PROMOTE 先做：别的链接若指向被改名的文件，规则里已经写明它们改去执行谁，不依赖旧目标。
 */
export function fixLinks(name, targetDir, rules = LINK_RULES[name]) {
  const planned = listLinks(targetDir).map((relPath) => planLink(targetDir, relPath, rules));
  const problems = planned.filter((item) => item.problem).map((item) => item.problem);
  if (problems.length > 0) {
    const list = problems.join(`${LINE_FEED}  `);
    throw new PrepareError(
      EXIT.LINK_FIX_FAILED,
      `${name}: 以下符号链接无法处理，请对照 LINK_RULES 补规则：${LINE_FEED}  ${list}`,
    );
  }
  for (const item of planned) {
    if (item.op === LINK_OP.LAUNCHER) launcherScript(item.run, item.targetArg ?? null);
  }
  const order = [LINK_OP.PROMOTE, LINK_OP.LAUNCHER, LINK_OP.DROP, LINK_OP.KEEP];
  const done = Object.fromEntries(order.map((op) => [op, []]));
  for (const op of order) {
    for (const item of planned.filter((entry) => entry.op === op)) {
      applyLink(item);
      done[op].push(item.relPath);
    }
  }
  return done;
}
