/**
 * prepare-runtimes 的磁盘 / 网络 / 子进程步骤。约定：只新建文件和目录，
 * 不删除、不覆盖已有文件（唯一例外是 pip 刚生成、首行写死安装路径的脚本）。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import {
  DOWNLOAD_TIMEOUT_MS,
  EXIT,
  EXPECTED_LAYOUT,
  LOG_PREFIX,
  PARTIAL_SUFFIX,
  SNIFF_BYTES,
  TAR_COMMAND,
} from "./runtimes-constants.mjs";
import {
  PrepareError,
  blockingEntries,
  relocateShebang,
  scriptPointsInto,
  sha256Matches,
} from "./runtimes-core.mjs";

export function log(message) {
  console.log(`${LOG_PREFIX} ${message}`);
}

export async function sha256File(filePath) {
  const hash = createHash("sha256");
  await pipeline(fs.createReadStream(filePath), hash);
  return hash.digest("hex");
}

/** 目录不存在视为空；返回挡住解压的条目名。 */
export function inspectTargetDir(dir) {
  if (!fs.existsSync(dir)) return [];
  return blockingEntries(fs.readdirSync(dir));
}

async function downloadTo(url, destination, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  } catch (err) {
    throw new PrepareError(EXIT.DOWNLOAD_FAILED, `下载失败 ${url}：${err?.message ?? err}`);
  }
  if (!response.ok || !response.body) {
    throw new PrepareError(EXIT.DOWNLOAD_FAILED, `下载失败 ${url}：HTTP ${response.status}`);
  }
  try {
    // flags "wx"：同名文件已存在就失败，绝不覆盖。
    await pipeline(
      Readable.fromWeb(response.body),
      fs.createWriteStream(destination, { flags: "wx" }),
    );
  } catch (err) {
    throw new PrepareError(
      EXIT.DOWNLOAD_FAILED,
      `下载失败 ${url}：${err?.message ?? err}（残留文件 ${destination} 请手动删除）`,
    );
  }
}

/**
 * 保证缓存里有一份 sha256 对得上的归档并返回其路径。缓存命中不联网；
 * 缓存或新下载的文件校验不符都立即失败，留给操作者处理，不覆盖不删除。
 */
export async function fetchArchive(step, { fetchImpl = fetch } = {}) {
  const { archivePath, download } = step;
  if (fs.existsSync(archivePath)) {
    const actual = await sha256File(archivePath);
    if (!sha256Matches(download.sha256, actual)) {
      throw new PrepareError(
        EXIT.CHECKSUM_MISMATCH,
        `缓存文件 ${archivePath} 的 sha256 为 ${actual}，锁文件要求 ${download.sha256}；请手动删除后重试`,
      );
    }
    log(`${step.name}: 缓存命中 ${archivePath}`);
    return archivePath;
  }
  const partial = `${archivePath}.${process.pid}${PARTIAL_SUFFIX}`;
  log(`${step.name}: 下载 ${download.url}`);
  await downloadTo(download.url, partial, fetchImpl);
  const actual = await sha256File(partial);
  if (!sha256Matches(download.sha256, actual)) {
    throw new PrepareError(
      EXIT.CHECKSUM_MISMATCH,
      `${download.url} 的 sha256 为 ${actual}，锁文件要求 ${download.sha256}；未解压，下载文件留在 ${partial}`,
    );
  }
  if (fs.existsSync(archivePath)) {
    throw new PrepareError(EXIT.DOWNLOAD_FAILED, `${archivePath} 在下载期间被别的进程写入，请重试`);
  }
  fs.renameSync(partial, archivePath);
  log(`${step.name}: sha256 校验通过`);
  return archivePath;
}

export function extractArchive(step, spawn = spawnSync) {
  fs.mkdirSync(step.targetDir, { recursive: true });
  const result = spawn(TAR_COMMAND, step.tarArgs, { stdio: "inherit" });
  if (result.error || result.status !== 0) {
    const reason = result.error ? result.error.message : `exit=${result.status}`;
    throw new PrepareError(EXIT.EXTRACT_FAILED, `${step.name}: tar 解压失败（${reason}）`);
  }
  const missing = EXPECTED_LAYOUT[step.name]
    .map((segments) => path.join(step.targetDir, ...segments))
    .filter((file) => !fs.existsSync(file));
  if (missing.length > 0) {
    throw new PrepareError(
      EXIT.EXTRACT_FAILED,
      `${step.name}: 解压后缺少 ${missing.join(", ")}；检查锁文件 stripComponents / members 是否与包结构一致`,
    );
  }
}

function readHead(filePath) {
  const fd = fs.openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(SNIFF_BYTES);
    const read = fs.readSync(fd, buffer, 0, SNIFF_BYTES, 0);
    return buffer.subarray(0, read);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 改写 binDir 下解释器写死在 prefixes 内的文本脚本。跳过符号链接、二进制和其他首行。
 * leftover 是首行仍指向安装目录却没能改写的文件，调用方据此判失败。
 */
export function relocateScripts(binDir, prefixes) {
  const rewritten = [];
  const leftover = [];
  for (const name of fs.readdirSync(binDir).sort()) {
    const filePath = path.join(binDir, name);
    if (!fs.lstatSync(filePath).isFile()) continue;
    const head = readHead(filePath);
    if (head.includes(0)) continue;
    if (!scriptPointsInto(head.toString("utf-8"), prefixes)) continue;
    const next = relocateShebang(fs.readFileSync(filePath, "utf-8"), prefixes);
    if (next === null) {
      leftover.push(filePath);
      continue;
    }
    fs.writeFileSync(filePath, next, "utf-8");
    rewritten.push(filePath);
  }
  return { rewritten, leftover };
}

/** 目录占用（按 lstat，不跟随符号链接，不重复计算链接目标）。 */
export function dirSize(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(entryPath);
      } else {
        total += fs.lstatSync(entryPath).size;
      }
    }
  }
  return total;
}

/** 跑一个子进程并收集输出；失败不抛，交给自检汇总。input 是喂给它标准输入的文字，不给就是空的。 */
export function runProbe(command, args, { env, timeout, input, spawn = spawnSync }) {
  const result = spawn(command, args, { encoding: "utf-8", env, timeout, input });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  const ok = !result.error && result.status === 0;
  return {
    ok,
    output: ok ? output : `${result.error?.message ?? `exit=${result.status}`} ${output}`.trim(),
  };
}
