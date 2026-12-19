/**
 * 从图形 deb 改出纯终端 deb 的纯逻辑：控制信息里的 control、md5sums 怎么改，改出来的包叫什么，
 * 要装的文件重新压的时候用哪一级。读写包文件的在 terminal-deb.mjs，逐个条目留不留的规则在
 * package-flavor.mjs 的 droppedFromTerminal，要加的在 terminal-stage.mjs。不碰文件系统、不起子进程。
 */
import zlib from "node:zlib";

import { DEB_FIELD, OCTAL, PKG_KIND, PKG_NAME } from "./package-constants.mjs";
import { parseDebFields } from "./package-core.mjs";
import {
  PKG_FLAVOR,
  TERMINAL_DEPENDS,
  TERMINAL_RECOMMENDS,
  flavorSpec,
} from "./package-flavor.mjs";
import { LINE_FEED } from "./runtimes-constants.mjs";

export const MD5SUMS_FILE = "md5sums";
const CONFLICTS_FIELD = "Conflicts";
const INSTALLED_SIZE_FIELD = "Installed-Size";
/** 主包带着这几栏里的任何一栏就不改：它们会让包管理器卸掉、顶掉别的包，纯终端包该声明什么是这里定的。 */
const RELATION_FIELDS_REFUSED = [CONFLICTS_FIELD, "Breaks", "Replaces", "Provides"];
const CLAUSE_JOIN = ", ";
const FIELD_SEPARATOR = ": ";
const CONTINUATION = /^[ \t]/;
const POSITIVE_INTEGER = /^[1-9]\d*$/;
const BYTES_PER_KIB = 1024;
/** md5sums 一行：32 位十六进制摘要、两个空格（第二个也可以是 *）、不带开头斜杠的路径。 */
const MD5_LINE = /^[0-9a-f]{32} [ *](.+)$/;
/** gzip 头第 9 个字节（XFL）：压的时候用的是最快一级还是最高一级；别的值就是没说。 */
export const GZIP_XFL_AT = 8;
export const GZIP_HEADER_BYTES = 10;
const GZIP_XFL_FASTEST = 4;
const GZIP_XFL_BEST = 2;

/** dpkg-deb -z 的级别（0～9）；zlib 的「默认」是 -1，对应 6。 */
const DEFAULT_GZIP_LEVEL = 6;

export function dpkgDebLevel(zlibLevel) {
  return zlibLevel < 0 ? DEFAULT_GZIP_LEVEL : zlibLevel;
}

/**
 * 重新压的时候照主包的来：主包按最快压的（测试包）新包也按最快，主包按最高压的（发版包）新包也按最高，
 * 主包没说就用默认。
 */
export function gzipLevelLike(header) {
  const xfl = header[GZIP_XFL_AT];
  if (xfl === GZIP_XFL_FASTEST) return zlib.constants.Z_BEST_SPEED;
  if (xfl === GZIP_XFL_BEST) return zlib.constants.Z_BEST_COMPRESSION;
  return zlib.constants.Z_DEFAULT_COMPRESSION;
}

/** control 的正文 → [{ name, lines }]；lines 的第一行是「名字: 值」，后面是续行。结尾的空行另放。 */
function parseControl(text) {
  const fields = [];
  const lines = text.split(LINE_FEED);
  let tail = 0;
  while (lines.length > 0 && lines.at(-1) === "") {
    lines.pop();
    tail += 1;
  }
  for (const line of lines) {
    if (CONTINUATION.test(line) && fields.length > 0) {
      fields.at(-1).lines.push(line);
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) throw new Error(`control 里有看不懂的一行：${JSON.stringify(line)}`);
    fields.push({ name: line.slice(0, colon), lines: [line] });
  }
  return { fields, tail };
}

function valueOf(field) {
  const [first, ...rest] = field.lines;
  return [first.slice(field.name.length + 1), ...rest].map((line) => line.trim()).join(" ");
}

function oneLine(name, value) {
  return { name, lines: [`${name}${FIELD_SEPARATOR}${value}`] };
}

/**
 * 主包的 control → 纯终端包的 control。removedBytes、addedBytes 是去掉、加上的普通文件各一共多少字节。
 * 改的只有：包名、一句话简介、硬依赖整栏换成纯终端包自己的（depends；主包的是图形主程序要的，一条也不带过来）、
 * 推荐依赖整栏换成纯终端包自己的（recommended）、声明和主包冲突、装好以后占多少。
 * 别的栏（版本、架构、维护者、主页、说明的正文……）原样留着。
 */
export function terminalControl(
  text,
  { removedBytes, addedBytes },
  depends = TERMINAL_DEPENDS[PKG_KIND.DEB],
  recommended = TERMINAL_RECOMMENDS[PKG_KIND.DEB],
) {
  const spec = flavorSpec(PKG_FLAVOR.TERMINAL);
  const { fields, tail } = parseControl(text);
  const find = (name) => fields.find((field) => field.name === name);
  const required = (name) => {
    const field = find(name);
    if (!field) throw new Error(`control 里没有 ${name} 字段`);
    return field;
  };
  const refused = RELATION_FIELDS_REFUSED.filter((name) => find(name));
  if (refused.length > 0)
    throw new Error(`主包自己声明了 ${refused.join("、")}，不能照现在的办法改`);

  const name = required(DEB_FIELD.PACKAGE);
  if (valueOf(name) !== PKG_NAME) {
    throw new Error(`包名是 ${JSON.stringify(valueOf(name))}，应为 ${PKG_NAME}`);
  }
  name.lines = oneLine(DEB_FIELD.PACKAGE, spec.name).lines;

  const description = required(DEB_FIELD.DESCRIPTION);
  description.lines[0] = `${DEB_FIELD.DESCRIPTION}${FIELD_SEPARATOR}${spec.summary}`;

  const dependsField = required(DEB_FIELD.DEPENDS);
  dependsField.lines = oneLine(DEB_FIELD.DEPENDS, depends.join(CLAUSE_JOIN)).lines;

  const inherited = find(DEB_FIELD.RECOMMENDS);
  if (inherited) fields.splice(fields.indexOf(inherited), 1);
  const relations = [oneLine(CONFLICTS_FIELD, spec.conflicts.join(CLAUSE_JOIN))];
  if (recommended.length > 0) {
    relations.unshift(oneLine(DEB_FIELD.RECOMMENDS, recommended.join(CLAUSE_JOIN)));
  }
  fields.splice(fields.indexOf(dependsField) + 1, 0, ...relations);

  const size = required(INSTALLED_SIZE_FIELD);
  if (!POSITIVE_INTEGER.test(valueOf(size))) {
    throw new Error(`${INSTALLED_SIZE_FIELD} 是 ${JSON.stringify(valueOf(size))}，应为一个正整数`);
  }
  const kib = Math.max(
    1,
    Number(valueOf(size)) -
      Math.floor(removedBytes / BYTES_PER_KIB) +
      Math.ceil(addedBytes / BYTES_PER_KIB),
  );
  size.lines = oneLine(INSTALLED_SIZE_FIELD, String(kib)).lines;

  const body = fields.flatMap((field) => field.lines).join(LINE_FEED);
  return `${body}${LINE_FEED.repeat(tail)}`;
}

/** tar 里的名字（usr/bin/x、./usr/bin/x、usr/lib/）→ 装好以后的绝对路径，不带结尾的斜杠。 */
function installedPath(name) {
  const trimmed = name.replace(/^(\.?\/)+/, "").replace(/\/+$/, "");
  return `/${trimmed === "." ? "" : trimmed}`;
}

/**
 * 主包的 md5sums → 纯终端包的：去掉的普通文件各去掉它那一行，加上的普通文件各加一行。removedFiles 是去掉的
 * 普通文件装好以后的绝对路径；addedFiles 是 [{ path, md5 }]（软链不进 md5sums）。
 * 去掉的行数和去掉的文件数对不上就抛错：要么主包的 md5sums 本来就不全，要么路径的写法和想的不一样。
 */
export function terminalMd5sums(text, removedFiles, addedFiles = []) {
  const removed = new Set(removedFiles);
  const dropped = new Set();
  const kept = text.split(LINE_FEED).filter((line) => {
    if (line === "") return true;
    const match = MD5_LINE.exec(line);
    if (!match) throw new Error(`md5sums 里有看不懂的一行：${JSON.stringify(line)}`);
    const entryPath = installedPath(match[1]);
    if (!removed.has(entryPath)) return true;
    dropped.add(entryPath);
    return false;
  });
  if (dropped.size !== removed.size) {
    const missing = [...removed].filter((entryPath) => !dropped.has(entryPath));
    throw new Error(
      `md5sums 里没有这些要去掉的文件：${missing.join("、")}（应去掉 ${removed.size} 行，实际 ${dropped.size} 行）`,
    );
  }
  const lines = kept.filter((line) => line !== "");
  for (const { path: filePath, md5 } of addedFiles) lines.push(`${md5}  ${filePath.slice(1)}`);
  return `${lines.join(LINE_FEED)}${LINE_FEED}`;
}

/** control 的正文 → 这个包该叫的文件名（和 packageFileName 是同一种写法，版本里已经带着修订号）。 */
export function debFileName(controlText) {
  const fields = parseDebFields(controlText);
  const parts = [DEB_FIELD.PACKAGE, DEB_FIELD.VERSION, DEB_FIELD.ARCH].map((name) => {
    if (!fields[name]) throw new Error(`control 里没有 ${name} 字段`);
    return fields[name];
  });
  return `${parts.join("_")}.deb`;
}

/**
 * 比两个包的清单（dpkg-deb -c 经 parseTarListing 解出来的条目）时，一个条目要比的各项写成一句话：类型、权限、
 * 大小、软链的指向。属主不比：新包一律按 root 打，包检查另查。内容由 md5sums 和包检查管。
 */
export function describeListed(entry) {
  const mode = entry.mode.toString(OCTAL);
  const link = entry.link ? ` → ${entry.link}` : "";
  return `${entry.type} ${mode} ${entry.size} 字节${link}`;
}
