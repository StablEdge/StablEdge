/**
 * 出包前从内置运行时里去掉点了名的文件。去掉哪些、为什么，见 runtimes-constants.mjs 的 OMIT_RULES。
 *
 * 只删清单对上的普通文件，别的一概不动。先把清单和目录对一遍，有一条对不上就整体失败、一个文件
 * 都不删；删完把目录重新列一遍和删之前比，少掉的必须正好是清单对上的那几个。
 */
import fs from "node:fs";
import path from "node:path";

import { EXIT, LINE_FEED, OMIT_RULES } from "./runtimes-constants.mjs";
import { PrepareError } from "./runtimes-core.mjs";

const POSIX_SEP = "/";
const LIST_INDENT = `${LINE_FEED}  `;
const MISMATCH_HEADLINE = "去除清单和目录对不上，一个文件都没删；请对照 OMIT_RULES";

function toPosix(relPath) {
  return relPath.split(path.sep).join(POSIX_SEP);
}

function dirOf(relPath) {
  return relPath.slice(0, Math.max(relPath.lastIndexOf(POSIX_SEP), 0));
}

/** relPath 在目录 dir 里面（任意层）；dir 是空串时是根目录。 */
function within(relPath, dir) {
  return dir === "" || relPath.startsWith(`${dir}${POSIX_SEP}`);
}

/**
 * root 下除目录以外的全部条目：[{ relPath, regular }]，relPath 用 / 分隔，按它排序。
 * 符号链接算一个条目（regular 为假），不跟进它指向的目录。
 */
export function listEntries(root) {
  const entries = [];
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(entryPath);
        continue;
      }
      const relPath = toPosix(path.relative(root, entryPath));
      entries.push({ relPath, regular: entry.isFile() });
    }
  }
  return entries.sort((a, b) => (a.relPath < b.relPath ? -1 : 1));
}

/**
 * 清单和目录对一遍，返回 { omit: 要删的相对路径, problems: 对不上的地方 }。不碰磁盘。
 * 删完会让所在目录变空的也算对不上：打包工具不带空目录，目录没了程序可能就认不出自己的布局
 *（Python 找不到 lib-dynload 这个目录时，每次启动都往标准错误打一行警告，sys.exec_prefix 也不再是
 * 安装目录；上游的包在里面放了一个空的 .empty，这个目录才留得住）。
 */
export function planOmit(rules, entries) {
  const omit = [];
  const problems = [];
  for (const rule of rules) {
    const hits = entries.filter((entry) => rule.match.test(entry.relPath));
    const paths = hits.map((entry) => entry.relPath);
    if (hits.length === 0) {
      problems.push(`${rule.what}：目录里没有对得上的文件，上游可能改了名字或不再带它`);
    } else if (hits.length > 1) {
      problems.push(
        `${rule.what}：对上了 ${hits.length} 个（${paths.join("、")}），一条只许对一个`,
      );
    } else if (!hits[0].regular) {
      problems.push(`${rule.what}：${paths[0]} 不是普通文件`);
    } else if (omit.includes(paths[0])) {
      problems.push(`${rule.what}：${paths[0]} 已经被前面一条对上了`);
    } else {
      omit.push(paths[0]);
    }
  }
  for (const dir of new Set(omit.map(dirOf))) {
    // 子目录里还有文件也算留得住：Python 的 lib/ 去掉两个共享库以后顶层一个文件都不剩，底下的目录都还在。
    const stays = entries.some(
      (entry) => within(entry.relPath, dir) && !omit.includes(entry.relPath),
    );
    if (!stays) problems.push(`去掉之后目录 ${dir || "."} 就空了，打包工具不带空目录`);
  }
  return { omit, problems };
}

/** 清单里的文件还在目录里的有哪些（相对路径）；准备好的目录应该一个都没有。 */
export function stillPresent(name, targetDir, rules = OMIT_RULES[name]) {
  return listEntries(targetDir)
    .map((entry) => entry.relPath)
    .filter((relPath) => rules.some((rule) => rule.match.test(relPath)));
}

function fail(name, headline, lines) {
  throw new PrepareError(
    EXIT.OMIT_FAILED,
    `${name}: ${headline}：${LIST_INDENT}${lines.join(LIST_INDENT)}`,
  );
}

/** 按清单删掉 targetDir 下点了名的文件，返回删掉的相对路径。清单是空的就什么都不做。 */
export function omitFiles(name, targetDir, rules = OMIT_RULES[name]) {
  if (rules.length === 0) return [];
  const before = listEntries(targetDir);
  const { omit, problems } = planOmit(rules, before);
  if (problems.length > 0) fail(name, MISMATCH_HEADLINE, problems);
  for (const relPath of omit) fs.unlinkSync(path.join(targetDir, ...relPath.split(POSIX_SEP)));

  const after = new Set(listEntries(targetDir).map((entry) => entry.relPath));
  const gone = before.map((entry) => entry.relPath).filter((relPath) => !after.has(relPath));
  const unexpected = gone.filter((relPath) => !omit.includes(relPath));
  const remaining = omit.filter((relPath) => after.has(relPath));
  if (unexpected.length > 0) fail(name, "清单之外的文件少了", unexpected);
  if (remaining.length > 0) fail(name, "清单里的文件没删掉", remaining);
  return omit;
}
