/**
 * 从图形 deb 改出纯终端 deb：用 dpkg-deb -R 把主包解开到放新包的目录底下，去掉纯终端包不带的
 *（package-flavor.mjs 的 droppedFromTerminal），加上这一次另编的宿主、客户端，软链和标记文件（terminal-stage.mjs），
 * 改控制信息，再用 dpkg-deb --build 按主包的压缩档打回去；打出来以后清单和「主包减去该去掉的、加上该加的」逐项对，
 * 对上了才把文件名改成正式的。规则在 terminal-deb-core.mjs。要 dpkg-deb（出包镜像里有）。
 *
 * 解开有几百 MB，工作目录建在放新包的目录底下，做完不管成没成都删掉；它不在系统的临时目录里，那里在容器里
 * 常常是内存盘。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  AR_HEADER_BYTES,
  AR_MAGIC,
  CONTROL_FILE,
  arPadding,
  parseArHeader,
} from "./deb-archive.mjs";
import { ENTRY_TYPE, MAX_TOOL_OUTPUT_BYTES, PKG_KIND, TOOL } from "./package-constants.mjs";
import { parseTarListing } from "./package-core.mjs";
import { droppedFromTerminal } from "./package-flavor.mjs";
import { PARTIAL_SUFFIX } from "./runtimes-constants.mjs";
import {
  GZIP_HEADER_BYTES,
  MD5SUMS_FILE,
  debFileName,
  describeListed,
  dpkgDebLevel,
  gzipLevelLike,
  terminalControl,
  terminalMd5sums,
} from "./terminal-deb-core.mjs";
import { listingDifferences } from "./terminal-packages.mjs";
import { terminalAdditions } from "./terminal-stage.mjs";

const LATIN1 = "latin1";
/** 打包工具用 gzip 压要装的文件；换了别的压法（xz、zstd）这里就不认，不猜。 */
const DEB_DATA_MEMBER = "data.tar.gz";
const CONTROL_DIR = "DEBIAN";
const WORK_DIR_PREFIX = ".repack-deb-";
const OUTPUT_TAIL_CHARS = 4000;
const HASH_CHUNK_BYTES = 8 * 1024 * 1024;

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf-8", maxBuffer: MAX_TOOL_OUTPUT_BYTES });
  if (result.error?.code === "ENOENT")
    throw new Error(`找不到命令 ${command}；改 deb 要有 dpkg-deb`);
  if (result.error || result.status !== 0) {
    const reason = result.error?.message ?? `exit=${result.status}`;
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
    throw new Error(
      `${command} ${args.join(" ")} 失败（${reason}）：${output.slice(-OUTPUT_TAIL_CHARS)}`,
    );
  }
  return result.stdout;
}

function readAt(fd, position, length) {
  const buffer = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const count = fs.readSync(fd, buffer, got, length - got, position + got);
    if (count === 0) throw new Error("ar 归档不完整或已损坏");
    got += count;
  }
  return buffer;
}

/** 主包的要装的文件是按哪一级压的：读 data 成员开头的 gzip 头。只认 data.tar.gz。 */
function mainGzipLevel(file) {
  const fd = fs.openSync(file, "r");
  try {
    const total = fs.fstatSync(fd).size;
    if (total < AR_MAGIC.length || readAt(fd, 0, AR_MAGIC.length).toString(LATIN1) !== AR_MAGIC) {
      throw new Error("不是 ar 归档");
    }
    let at = AR_MAGIC.length;
    while (at < total) {
      const { name, size } = parseArHeader(readAt(fd, at, AR_HEADER_BYTES));
      const dataAt = at + AR_HEADER_BYTES;
      if (name === DEB_DATA_MEMBER) {
        if (size < GZIP_HEADER_BYTES) throw new Error(`deb 里的 ${name} 太小`);
        return gzipLevelLike(readAt(fd, dataAt, GZIP_HEADER_BYTES));
      }
      at = dataAt + size + arPadding(size).length;
    }
    throw new Error(`deb 里没有 ${DEB_DATA_MEMBER}（只认 gzip 压的）`);
  } finally {
    fs.closeSync(fd);
  }
}

function digestOf(algorithm, file) {
  const hash = createHash(algorithm);
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(HASH_CHUNK_BYTES);
    let count;
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, count));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/** 包的清单，不含根目录自己（dpkg-deb --build 打出来的带 ./，打包工具打的不一定带）。 */
function listing(file) {
  return parseTarListing(run(TOOL.DPKG_DEB, ["-c", file])).filter((entry) => entry.path !== "/");
}

/** 把要加的条目放进解开的目录；返回清单里该出现的样子（和 parseTarListing 的条目同形）。 */
function placeAdditions(stage, additions) {
  return additions.map((addition) => {
    const target = path.join(stage, addition.path);
    if (fs.existsSync(target) || isLink(target)) {
      throw new Error(`${addition.path} 在去掉该去掉的以后还在，不能再加`);
    }
    if (addition.type === "link") {
      fs.symlinkSync(addition.link, target);
      return {
        path: addition.path,
        type: ENTRY_TYPE.LINK,
        mode: addition.mode,
        size: 0,
        link: addition.link,
      };
    }
    if (addition.source) fs.copyFileSync(addition.source, target);
    else fs.writeFileSync(target, addition.content);
    fs.chmodSync(target, addition.mode);
    const size = fs.statSync(target).size;
    return {
      path: addition.path,
      type: ENTRY_TYPE.FILE,
      mode: addition.mode,
      size,
      link: "",
      md5: digestOf("md5", target),
    };
  });
}

function isLink(target) {
  try {
    return fs.lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * 从 mainDeb 改出纯终端包，放到 outDir。programs 是 { 包里的路径: 磁盘上的文件 }（宿主、客户端）。
 * 返回 { file, removed, added, kept }：removed 是去掉的条目，added 是加上的条目，kept 是新包的条数。
 * 主包不是能照这个办法改的样子、改出来的和该有的对不上，都抛错，outDir 里不留下半成品。
 */
export function buildTerminalDeb({ mainDeb, outDir, programs }) {
  const source = path.resolve(mainDeb);
  const additions = terminalAdditions(PKG_KIND.DEB, programs);
  const level = dpkgDebLevel(mainGzipLevel(source));
  const main = listing(source);
  const removed = main.filter((entry) =>
    droppedFromTerminal(entry.path, entry.type === ENTRY_TYPE.DIR),
  );
  if (!removed.some((entry) => entry.type === ENTRY_TYPE.FILE)) {
    throw new Error("主包里没有纯终端包该去掉的文件（桌面入口、图标、主程序……），它不像图形包");
  }
  fs.mkdirSync(outDir, { recursive: true });
  const workDir = fs.mkdtempSync(path.join(path.resolve(outDir), WORK_DIR_PREFIX));
  let partial = null;
  try {
    const stage = path.join(workDir, "root");
    run(TOOL.DPKG_DEB, ["-R", source, stage]);
    // 先去掉深的再去掉浅的；整个目录去掉时它底下的已经跟着没了。
    for (const entry of [...removed].sort((a, b) => b.path.length - a.path.length)) {
      fs.rmSync(path.join(stage, entry.path), { recursive: true, force: true });
    }
    const added = placeAdditions(stage, additions);
    const sum = (entries) =>
      entries
        .filter((entry) => entry.type === ENTRY_TYPE.FILE)
        .reduce((total, entry) => total + entry.size, 0);
    const controlDir = path.join(stage, CONTROL_DIR);
    const controlFile = path.join(controlDir, CONTROL_FILE);
    const controlText = terminalControl(fs.readFileSync(controlFile, "utf-8"), {
      removedBytes: sum(removed),
      addedBytes: sum(added),
    });
    fs.writeFileSync(controlFile, controlText);
    const md5File = path.join(controlDir, MD5SUMS_FILE);
    if (!fs.existsSync(md5File)) throw new Error(`主包的控制信息里没有 ${MD5SUMS_FILE} 文件`);
    fs.writeFileSync(
      md5File,
      terminalMd5sums(
        fs.readFileSync(md5File, "utf-8"),
        removed.filter((entry) => entry.type === ENTRY_TYPE.FILE).map((entry) => entry.path),
        added.filter((entry) => entry.type === ENTRY_TYPE.FILE),
      ),
    );
    const file = path.join(path.resolve(outDir), debFileName(controlText));
    if (file === source) throw new Error("新包会盖掉主包，换一个目录放");
    partial = `${file}${PARTIAL_SUFFIX}`;
    fs.rmSync(partial, { force: true });
    run(TOOL.DPKG_DEB, ["--root-owner-group", "-Zgzip", `-z${level}`, "--build", stage, partial]);
    const expected = [...main.filter((entry) => !removed.includes(entry)), ...added];
    // 主包的 tar 里没单列、但底下有东西的上级目录，dpkg-deb --build 会补上一条；这种不算对不上。
    const implied = (entry) =>
      entry.type === ENTRY_TYPE.DIR &&
      !expected.some((want) => want.path === entry.path) &&
      expected.some((want) => want.path.startsWith(`${entry.path}/`));
    const built = listing(partial).filter((entry) => !implied(entry));
    const differences = listingDifferences(expected, built, describeListed);
    if (differences.length > 0) throw new Error(`新包和该有的对不上：${differences.join("；")}`);
    fs.renameSync(partial, file);
    partial = null;
    return { file, removed, added, kept: expected.length };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
    if (partial !== null) fs.rmSync(partial, { force: true });
  }
}
