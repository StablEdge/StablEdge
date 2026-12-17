/**
 * Me：组件目录 `src-tauri/resources/stabledge-mh/` 的两种来源（MH 12-16 定的发布形状）。
 *
 * - **从源码编**（build-me 没给 `--mh-from`、组件目录不在、仓库里有 `mh/` 时；用户 12-17 定 MH wheel 不挂 Release）：
 *   `pip wheel mh/` 编出 wheel，按 `scripts/me-mh-pin.json` 核文件名、内容指纹（`contents_sha256`）和清单。
 * - **按 pin 取现成 wheel**（`--mh-release-base <镜像地址或本地目录>`）：`<base>/v<版本>/<wheel>` 和同名 `.sha256`
 *   （`<hex>  <文件名>`），整文件 sha256 必须等于 pin。
 * - **MH 产出目录**（`--mh-from <dir>`）：目录里有一个 wheel、可选 `.sha256`，以及 `mh/requirements/`。
 *   老形状（已经带 `me-data/` 的 dist/stabledge-mh）照旧整份拷。
 *
 * 两种都拼成同一个组件目录：wheel 原样放、`me-data/` 从 wheel 的 `stabledge_mh/me_data/` 取出、
 * `requirements.lock.txt` 取 `mh/requirements/<平台>.lock.txt`（公开仓库里 mh/ 就在根目录）。
 * 校验顺序：wheel sha256 = pin（= .sha256 文件）→ 取出的清单 mh_version / mh_commit / wheel = pin →
 * 之后 build-me 照旧跑 verifyMhBundle。任何一步不过都不留下组件目录。
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BUILD_MANIFEST,
  ME_DATA_DIR,
  MH_BUNDLE_REL,
  REQUIREMENTS_LOCK,
  WHEEL_DATA_PREFIX,
  readZipEntries,
  sha256,
} from "./me-mh-bundle.mjs";

export const MH_PIN_REL = path.join("scripts", "me-mh-pin.json");
export const MH_RELEASE_BASE = "https://github.com/stabledge/stabledge/releases/download";
/** 公开仓库里 MH 源码的目录（相对 checkout 根）。 */
export const MH_SOURCE_REL = "mh";
/** 公开仓库里 MH 源码的锁文件目录（相对 checkout 根，或相对 `--mh-from` 目录）。 */
export const MH_LOCK_DIR_REL = path.join(MH_SOURCE_REL, "requirements");
const TAG_PREFIX = "v";
const SHA256_SUFFIX = ".sha256";
const SHA256_HEX = /^[0-9a-f]{64}$/;
const WHEEL_NAME = /^stabledge_mh-[^-/\\]+-py3-none-any\.whl$/;
const HTTP_BASE = /^https?:\/\//i;
/** 平台 → MH 锁文件名（`mh/requirements/<名>.lock.txt`）。 */
const LOCK_PLATFORMS = {
  "win32-x64": "win_amd64",
  "linux-x64": "manylinux-x86_64",
  "darwin-arm64": "macos-arm64",
  "darwin-x64": "macos-x86_64",
};
const STAGING_SUFFIX = ".download";

/** 版本里的 `+` 换成 `-`，用在 tag 里（URL 里的 `+` 要转义，容易出错）。 */
export const mhReleaseTag = (version) => `${TAG_PREFIX}${version.replace(/\+/g, "-")}`;

export function currentLockPlatform(platform = process.platform, arch = process.arch) {
  return LOCK_PLATFORMS[`${platform}-${arch}`] ?? null;
}

export const lockFileName = (lockPlatform) => `${lockPlatform}.lock.txt`;

/** 读 pin；文件不存在返回 null，格式不对抛错。 */
export function readMhPin(root) {
  const file = path.join(root, MH_PIN_REL);
  if (!fs.existsSync(file)) return null;
  const pin = JSON.parse(fs.readFileSync(file, "utf-8"));
  const failures = pinFailures(pin);
  if (failures.length > 0) throw new Error(`${MH_PIN_REL}: ${failures.join("；")}`);
  return pin;
}

export function pinFailures(pin) {
  const failures = [];
  if (typeof pin?.mh_version !== "string" || !pin.mh_version) failures.push("mh_version 必填");
  if (typeof pin?.mh_commit !== "string" || !pin.mh_commit) failures.push("mh_commit 必填");
  if (!WHEEL_NAME.test(pin?.wheel ?? ""))
    failures.push("wheel 必须是 stabledge_mh-<版本>-py3-none-any.whl");
  if (!SHA256_HEX.test(pin?.sha256 ?? "")) failures.push("sha256 不是 64 位小写 hex");
  if (pin?.contents_sha256 !== undefined && !SHA256_HEX.test(pin.contents_sha256))
    failures.push("contents_sha256 不是 64 位小写 hex");
  return failures;
}

/**
 * wheel 的内容指纹：按归档顺序把「条目名 \0 条目内容的 sha256」逐行拼起来再取 sha256。
 * 不含 zip 元数据：同一份 mh/ 在 Windows 和 Linux/macOS 上编出的 wheel 只差 create_system 一个字节，
 * 整文件 sha256 对不上，这个指纹对得上。
 */
export function wheelContentsDigest(wheelBytes) {
  const lines = Array.from(
    readZipEntries(wheelBytes),
    ([name, bytes]) => `${name}\0${sha256(bytes)}\n`,
  );
  return sha256(Buffer.from(lines.join(""), "utf-8"));
}

/** 用本机 python 把 `<src>` 编成 wheel 放进 `<outDir>`（hatchling 版本由 mh/pyproject.toml 固定）。 */
function pipWheel(src, outDir) {
  const python = process.env.PYTHON || "python";
  const args = [
    "-m",
    "pip",
    "wheel",
    "--no-deps",
    "--disable-pip-version-check",
    "-q",
    "-w",
    outDir,
    src,
  ];
  const result = spawnSync(python, args, { stdio: "inherit" });
  if (result.status !== 0)
    throw new Error(`${python} -m pip wheel ${src} 失败（退出码 ${result.status}）`);
}

/**
 * 从公开仓库的 `mh/` 源码编出 wheel，拼到组件目录（用户 12-17 定：MH wheel 不挂 Release，从源码编）。
 * 校验：wheel 文件名 = pin；内容指纹 = pin 的 contents_sha256（有时）；整文件 sha256 对不上只记一句
 * （平台差在 zip 元数据）；清单的 mh_version / mh_commit = pin。任何一步不过都不留下组件目录。
 * `buildWheel(src, outDir)` 可换（测试用）。
 */
export function buildMhFromSource(
  root,
  {
    lockPlatform = currentLockPlatform(),
    lockDir = path.join(root, MH_LOCK_DIR_REL),
    buildWheel = pipWheel,
  } = {},
) {
  const pin = readMhPin(root);
  if (!pin) throw new Error(`缺 ${MH_PIN_REL}；用 --mh-from <MH 的产出目录>`);
  const src = path.join(root, MH_SOURCE_REL);
  if (!fs.existsSync(path.join(src, "pyproject.toml")))
    throw new Error(`没有 ${src}/pyproject.toml`);
  const lockText = readLock(lockDir, lockPlatform);
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "stabledge-mh-wheel-"));
  try {
    buildWheel(src, outDir);
    const wheels = fs.readdirSync(outDir).filter((name) => WHEEL_NAME.test(name));
    if (wheels.length !== 1 || wheels[0] !== pin.wheel)
      throw new Error(`编出的是 ${wheels.join(" ") || "空"}，pin 是 ${pin.wheel}`);
    const wheelBytes = fs.readFileSync(path.join(outDir, pin.wheel));
    const digest = wheelContentsDigest(wheelBytes);
    if (pin.contents_sha256 && digest !== pin.contents_sha256)
      throw new Error(`${pin.wheel} 的内容指纹是 ${digest}，pin 是 ${pin.contents_sha256}`);
    assembleMhBundle({
      dir: path.join(root, MH_BUNDLE_REL),
      wheelName: pin.wheel,
      wheelBytes,
      lockText,
      expect: pin,
    });
    const sameBytes = sha256(wheelBytes) === pin.sha256;
    return { version: pin.mh_version, commit: pin.mh_commit, sameBytes };
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

/** `.sha256` 文件的第一段（`<hex>  <文件名>`）；格式不对返回 null。 */
export function parseSha256File(text) {
  const hex = String(text).trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  return SHA256_HEX.test(hex) ? hex : null;
}

/** `base` 是 http(s) 地址时按 `<base>/<tag>/<文件名>` 下载；否则当本地目录，直接取 `<base>/<文件名>`。 */
async function loadAsset(base, tag, name) {
  if (!HTTP_BASE.test(base)) return fs.readFileSync(path.join(base, name));
  const url = `${base.replace(/\/+$/, "")}/${tag}/${name}`;
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`下载 ${url} 失败：HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/** 解压到 `dir`；条目路径不许是绝对路径、不许带 `..`。 */
export function extractZip(buffer, dir) {
  for (const [name, bytes] of readZipEntries(buffer)) writeEntry(dir, name, bytes);
}

function writeEntry(dir, name, bytes) {
  const parts = name.split("/");
  if (
    path.isAbsolute(name) ||
    /^[A-Za-z]:/.test(name) ||
    parts.includes("..") ||
    name.includes("\\")
  ) {
    throw new Error(`zip 里有越界路径：${name}`);
  }
  const target = path.join(dir, ...parts);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
}

/**
 * 用 wheel 和锁文件拼组件目录（先写到 `<dir>.download`，全对了再换上）。`expect` 给了时清单的
 * mh_version / mh_commit 必须和它一致。返回取出的清单。
 */
export function assembleMhBundle({ dir, wheelName, wheelBytes, lockText, expect = null }) {
  const staging = `${dir}${STAGING_SUFFIX}`;
  fs.rmSync(staging, { recursive: true, force: true });
  try {
    fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(path.join(staging, wheelName), wheelBytes);
    fs.writeFileSync(path.join(staging, REQUIREMENTS_LOCK), lockText);
    const dataDir = path.join(staging, ME_DATA_DIR);
    let count = 0;
    for (const [name, bytes] of readZipEntries(wheelBytes)) {
      if (!name.startsWith(WHEEL_DATA_PREFIX) || name.endsWith("/")) continue;
      writeEntry(dataDir, name.slice(WHEEL_DATA_PREFIX.length), bytes);
      count += 1;
    }
    if (count === 0) throw new Error(`${wheelName} 里没有 ${WHEEL_DATA_PREFIX}`);
    const manifestFile = path.join(dataDir, BUILD_MANIFEST);
    if (!fs.existsSync(manifestFile))
      throw new Error(`${wheelName} 里没有 ${WHEEL_DATA_PREFIX}${BUILD_MANIFEST}`);
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf-8"));
    if (manifest.wheel !== wheelName)
      throw new Error(`清单记的 wheel 是 ${manifest.wheel}，实际是 ${wheelName}`);
    if (
      expect &&
      (manifest.mh_version !== expect.mh_version || manifest.mh_commit !== expect.mh_commit)
    ) {
      throw new Error(
        `${wheelName} 的清单是 ${manifest.mh_version}（${manifest.mh_commit}），pin 是 ${expect.mh_version}（${expect.mh_commit}）`,
      );
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(staging, dir);
    return manifest;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function readLock(lockDir, lockPlatform) {
  if (!lockPlatform) throw new Error(`当前平台 ${process.platform}-${process.arch} 没有 MH 锁文件`);
  const file = path.join(lockDir, lockFileName(lockPlatform));
  if (!fs.existsSync(file)) throw new Error(`缺锁文件 ${file}`);
  return fs.readFileSync(file, "utf-8");
}

/**
 * 按 pin 下载 wheel 拼到组件目录。返回 {version, commit, source}；失败抛错且不留组件目录。
 * `base` 默认 GitHub Release，可传镜像地址或本地目录（测试、离线）；`lockDir` 默认 `<root>/mh/requirements`。
 */
export async function fetchMhBundle(
  root,
  {
    base = MH_RELEASE_BASE,
    lockPlatform = currentLockPlatform(),
    lockDir = path.join(root, MH_LOCK_DIR_REL),
  } = {},
) {
  const pin = readMhPin(root);
  if (!pin) throw new Error(`缺 ${MH_PIN_REL}，无法自动下载；用 --mh-from <MH 的产出目录>`);
  const lockText = readLock(lockDir, lockPlatform);
  const tag = mhReleaseTag(pin.mh_version);
  const bytes = await loadAsset(base, tag, pin.wheel);
  const actual = sha256(bytes);
  if (actual !== pin.sha256)
    throw new Error(`${pin.wheel} 的 sha256 是 ${actual}，pin 是 ${pin.sha256}`);
  const published = parseSha256File(await loadAsset(base, tag, `${pin.wheel}${SHA256_SUFFIX}`));
  if (published !== pin.sha256)
    throw new Error(`${pin.wheel}${SHA256_SUFFIX} 写的是 ${published}，pin 是 ${pin.sha256}`);
  assembleMhBundle({
    dir: path.join(root, MH_BUNDLE_REL),
    wheelName: pin.wheel,
    wheelBytes: bytes,
    lockText,
    expect: pin,
  });
  return { version: pin.mh_version, commit: pin.mh_commit, source: `${tag}/${pin.wheel}` };
}

/**
 * `--mh-from`：老形状（带 me-data/）整份拷；新形状（一个 wheel + 可选 .sha256 + mh/requirements/）拼。
 * 返回一句说明。
 */
export function installMhFrom(root, source, { lockPlatform = currentLockPlatform() } = {}) {
  const dir = path.join(root, MH_BUNDLE_REL);
  if (fs.existsSync(path.join(source, ME_DATA_DIR))) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.cpSync(source, dir, { recursive: true });
    return `从 ${source} 拷入`;
  }
  const wheels = fs.readdirSync(source).filter((name) => WHEEL_NAME.test(name));
  if (wheels.length !== 1)
    throw new Error(`${source} 里要正好一个 stabledge_mh wheel，找到 ${wheels.length} 个`);
  const [wheelName] = wheels;
  const wheelBytes = fs.readFileSync(path.join(source, wheelName));
  const shaFile = path.join(source, `${wheelName}${SHA256_SUFFIX}`);
  if (fs.existsSync(shaFile)) {
    const published = parseSha256File(fs.readFileSync(shaFile, "utf-8"));
    if (published !== sha256(wheelBytes))
      throw new Error(`${wheelName} 与 ${wheelName}${SHA256_SUFFIX} 对不上`);
  }
  const lockText = readLock(path.join(source, MH_LOCK_DIR_REL), lockPlatform);
  const manifest = assembleMhBundle({ dir, wheelName, wheelBytes, lockText });
  return `从 ${source} 的 ${wheelName} 拼入（${manifest.mh_version}，${manifest.mh_commit}）`;
}
