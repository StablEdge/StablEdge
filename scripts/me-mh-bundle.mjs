/**
 * Me：校验随包的本地模型组件（MH 的 wheel + me-data）。build-me 出包前必过，check:me 在目录存在时也查。
 *
 * 目录 `src-tauri/resources/stabledge-mh/`（拷自 MH 的 dist/stabledge-mh/，不进 git）：
 *   stabledge_mh-<ver>-py3-none-any.whl   裁切后的普通 wheel（Q-542，用户 12-14 定，取代 Q-532 的编译方案）
 *   requirements.lock.txt                 组件的第三方依赖（锁版本、带 hash；出包时必需）
 *   me-data/me-data-build.json            {schema_version, kind, mh_commit, mh_version, wheel, files{name: sha256}}
 *   me-data/mh-auth-styles.json           宿主代填 Key 用的鉴权描述（对齐稿 8.3.2 / 8.3.6）
 *   me-data/mh-preset-origins.json        预设默认地址与本机探测地址（8.3.5 / 8.3.6）
 *
 * 校验：build 清单的 sha256 = me-data 里那份 = wheel 里 `stabledge_mh/me_data/` 那份；两份数据的
 * `schema_version` 宿主认识，内容符合宿主读取时的规则（协议头不可代填、prefix 不含换行、origin 已规范化）。
 * `requirePureWheel`（出包）：wheel tag 必须是 py3-none-any，METADATA 的 Version = 清单 mh_version。
 * 下载的 zip 对 pin 的 sha256 由 me-mh-fetch.mjs 查。
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export const MH_BUNDLE_REL = path.join("src-tauri", "resources", "stabledge-mh");
export const ME_DATA_DIR = "me-data";
export const BUILD_MANIFEST = "me-data-build.json";
export const REQUIREMENTS_LOCK = "requirements.lock.txt";
export const AUTH_STYLES = "mh-auth-styles.json";
export const PRESET_ORIGINS = "mh-preset-origins.json";
export const DATA_FILES = [AUTH_STYLES, PRESET_ORIGINS];
/** wheel 里数据文件的目录（与 me-data/ 下同名）。 */
export const WHEEL_DATA_PREFIX = "stabledge_mh/me_data/";
/** 宿主认识的 me-data schema 版本（与 Rust `me_core::me_data` 一致）。 */
export const KNOWN_SCHEMA_VERSION = 1;
export const KIND_RELEASE = "release";
/** me-data 只进 Me 的安装包（对齐稿 8.3.6）；宿主从 resource_dir/me-data/ 读。 */
export const ME_DATA_RESOURCE_SOURCE = "resources/stabledge-mh/me-data/";
export const ME_DATA_RESOURCE_TARGET = "me-data/";
/** 只能由宿主自己写、不许按鉴权描述代填的头（小写）。 */
const PROTOCOL_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
  "proxy-authorization",
  "proxy-connection",
  "cookie",
]);
const HEADER_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const IMPORT_NAME = /^[A-Za-z0-9_.]+$/;
/** 组件在 sidecar 里的包名：运行期才 import，要让 PyInstaller 整包收进去。 */
export const MH_PACKAGE = "stabledge_mh";
const DEFAULT_PORTS = { "http:": "80", "https:": "443" };

const ZIP_EOCD = 0x06054b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_LOCAL = 0x04034b50;
const ZIP_EOCD_MIN = 22;
const ZIP_EOCD_SCAN = 0xffff + ZIP_EOCD_MIN;
const ZIP_STORED = 0;
const ZIP_DEFLATE = 8;

export const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

/**
 * 读 zip（wheel、MH 发行包）里的若干文件；只支持 stored / deflate、非 zip64，够用。
 * `wanted` 不给时读出全部文件（目录项跳过）。
 */
export function readZipEntries(buffer, wanted = null) {
  const out = new Map();
  for (const entry of zipCentralEntries(buffer)) {
    const { name, method, size, local } = entry;
    if (wanted ? !wanted.includes(name) : name.endsWith("/")) continue;
    if (buffer.readUInt32LE(local) !== ZIP_LOCAL) throw new Error(`corrupt zip entry: ${name}`);
    const dataStart =
      local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(dataStart, dataStart + size);
    if (method === ZIP_STORED) out.set(name, Buffer.from(raw));
    else if (method === ZIP_DEFLATE) out.set(name, zlib.inflateRawSync(raw));
    else throw new Error(`unsupported zip method ${method}: ${name}`);
  }
  return out;
}

/** zip 里全部条目名（含目录项），不解压。 */
export function zipEntryNames(buffer) {
  return zipCentralEntries(buffer).map(({ name }) => name);
}

function zipCentralEntries(buffer) {
  const start = Math.max(0, buffer.length - ZIP_EOCD_SCAN);
  let eocd = -1;
  for (let i = buffer.length - ZIP_EOCD_MIN; i >= start; i -= 1) {
    if (buffer.readUInt32LE(i) === ZIP_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip file");
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n += 1) {
    if (buffer.readUInt32LE(offset) !== ZIP_CENTRAL)
      throw new Error("corrupt zip central directory");
    const method = buffer.readUInt16LE(offset + 10);
    const size = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf-8", offset + 46, offset + 46 + nameLen);
    offset += 46 + nameLen + extraLen + commentLen;
    entries.push({ name, method, size, local });
  }
  return entries;
}

/** MH 组件是纯 Python wheel（Q-542）。 */
export const PURE_WHEEL_TAG = "py3-none-any";

/** wheel 文件名 `<名>-<版本>(-<build>)?-<py>-<abi>-<平台>.whl` 的 tag（末三段）；不像 wheel 名时为 null。 */
export function wheelTag(wheelName) {
  const parts = wheelName.replace(/\.whl$/, "").split("-");
  return parts.length < 5 ? null : parts.slice(-3).join("-");
}

/** 出包查 wheel：纯 Python tag、METADATA 版本 = 清单版本。 */
function pureWheelFailures(wheelName, wheelBytes, mhVersion) {
  const failures = [];
  if (wheelTag(wheelName) !== PURE_WHEEL_TAG)
    failures.push(`${wheelName} 不是纯 Python wheel（tag 应为 ${PURE_WHEEL_TAG}）`);
  const version = wheelMetadataVersion(wheelBytes);
  if (version !== mhVersion)
    failures.push(`wheel METADATA 版本 ${version} 与 ${BUILD_MANIFEST} 的 ${mhVersion} 不一致`);
  return failures;
}

/** wheel 的 `<dist>.dist-info/METADATA` 里的 Version；读不到为 null。 */
export function wheelMetadataVersion(wheelBytes) {
  const name = zipEntryNames(wheelBytes).find((n) => /^[^/]+\.dist-info\/METADATA$/.test(n));
  if (!name) return null;
  const text = readZipEntries(wheelBytes, [name]).get(name).toString("utf-8");
  return /^Version:\s*(\S+)\s*$/m.exec(text)?.[1] ?? null;
}

/** 规范化 origin：scheme / host 小写、去默认端口、不带路径。不是 http(s) origin 时返回 null。 */
export function normalizeOrigin(value) {
  if (typeof value !== "string") return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (!(url.protocol in DEFAULT_PORTS) || url.username || url.password) return null;
  const port = url.port && url.port !== DEFAULT_PORTS[url.protocol] ? `:${url.port}` : "";
  return `${url.protocol}//${url.hostname.toLowerCase()}${port}`;
}

export function authStylesFailures(doc) {
  const failures = [];
  if (doc?.schema_version !== KNOWN_SCHEMA_VERSION)
    failures.push(`${AUTH_STYLES}: schema_version 宿主不认识`);
  const styles = doc?.styles;
  if (!styles || typeof styles !== "object" || Array.isArray(styles)) {
    return [...failures, `${AUTH_STYLES}: styles 必须是对象`];
  }
  for (const [name, style] of Object.entries(styles)) {
    const where = `${AUTH_STYLES}: ${name}`;
    if (style === null) continue;
    if (style?.self_signed === true && Object.keys(style).length === 1) continue;
    if (style?.placement !== "header") {
      failures.push(`${where} 只认 placement=header / self_signed / null`);
      continue;
    }
    if (typeof style.name !== "string" || !HEADER_TOKEN.test(style.name))
      failures.push(`${where} name 不是合法头名`);
    else if (PROTOCOL_HEADERS.has(style.name.toLowerCase()))
      failures.push(`${where} name 是协议头，不能代填`);
    if (typeof style.prefix !== "string" || /[\r\n\0]/.test(style.prefix)) {
      failures.push(`${where} prefix 必须是不含换行的字符串`);
    }
  }
  return failures;
}

export function presetOriginsFailures(doc) {
  const failures = [];
  if (doc?.schema_version !== KNOWN_SCHEMA_VERSION)
    failures.push(`${PRESET_ORIGINS}: schema_version 宿主不认识`);
  const checkOrigin = (origin, where) => {
    if (normalizeOrigin(origin) !== origin)
      failures.push(`${PRESET_ORIGINS}: ${where} 不是规范化的 origin：${origin}`);
  };
  if (!Array.isArray(doc?.default_origins))
    failures.push(`${PRESET_ORIGINS}: default_origins 必须是数组`);
  else doc.default_origins.forEach((origin, i) => checkOrigin(origin, `default_origins[${i}]`));
  if (!Array.isArray(doc?.local_probes))
    failures.push(`${PRESET_ORIGINS}: local_probes 必须是数组`);
  else {
    doc.local_probes.forEach((probe, i) => {
      checkOrigin(probe?.origin, `local_probes[${i}].origin`);
      const probePath = probe?.path;
      if (typeof probePath !== "string" || !probePath.startsWith("/") || /[?#\s]/.test(probePath)) {
        failures.push(`${PRESET_ORIGINS}: local_probes[${i}].path 必须以 / 开头、不带 query`);
      }
    });
  }
  return failures;
}

/**
 * 依赖清单头里的 `# collect-all: a b c` 行（可多行）：PyInstaller 静态分析会漏的包（延迟 import、
 * 按名字加载、读包内数据文件）。名字只许 import 名字符，和 build_extras 的校验一致。
 */
export function collectAllFromLock(text) {
  const names = [];
  const failures = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^#\s*collect-all:(.*)$/.exec(line.trim());
    if (!match) continue;
    for (const name of match[1].split(/[\s,]+/).filter(Boolean)) {
      if (IMPORT_NAME.test(name)) names.push(name);
      else failures.push(`${REQUIREMENTS_LOCK}: collect-all 里的 ${name} 不是 import 名`);
    }
  }
  return { names, failures };
}

function readJsonFile(file, failures) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch (error) {
    failures.push(`${path.basename(file)} 读不出来：${error.message}`);
    return null;
  }
}

/**
 * 校验组件目录。返回 `{ present, failures, manifest, wheelPath, requirementsPath, collect }`。
 * `collect`：要整包收进 sidecar 的 import 名（stabledge_mh 加上依赖清单头里 `# collect-all:` 列的）。
 * `requireRelease`：出正式可用的包时不收桩包；`requireLock`：出包要依赖清单；
 * `requirePureWheel`：wheel 是 py3-none-any，且 METADATA 版本与清单一致。
 */
export function verifyMhBundle(
  root,
  { requireRelease = false, requireLock = false, requirePureWheel = false } = {},
) {
  const dir = path.join(root, MH_BUNDLE_REL);
  const result = {
    present: fs.existsSync(dir),
    failures: [],
    manifest: null,
    wheelPath: null,
    requirementsPath: null,
    collect: [MH_PACKAGE],
  };
  if (!result.present) return result;
  const { failures } = result;
  const dataDir = path.join(dir, ME_DATA_DIR);
  const manifest = readJsonFile(path.join(dataDir, BUILD_MANIFEST), failures);
  if (!manifest) return result;
  result.manifest = manifest;
  if (manifest.schema_version !== KNOWN_SCHEMA_VERSION)
    failures.push(`${BUILD_MANIFEST}: schema_version 宿主不认识`);
  if (requireRelease && manifest.kind !== KIND_RELEASE)
    failures.push(`组件是 ${manifest.kind} 包，出包要 ${KIND_RELEASE}`);
  const wheelName = manifest.wheel;
  if (
    typeof wheelName !== "string" ||
    path.basename(wheelName) !== wheelName ||
    !wheelName.endsWith(".whl")
  ) {
    failures.push(`${BUILD_MANIFEST}: wheel 文件名不合法`);
    return result;
  }
  result.wheelPath = path.join(dir, wheelName);
  if (!fs.existsSync(result.wheelPath)) {
    failures.push(`缺 wheel：${wheelName}`);
    return result;
  }
  const lock = path.join(dir, REQUIREMENTS_LOCK);
  if (fs.existsSync(lock)) {
    result.requirementsPath = lock;
    const parsed = collectAllFromLock(fs.readFileSync(lock, "utf-8"));
    failures.push(...parsed.failures);
    result.collect = [...new Set([MH_PACKAGE, ...parsed.names])];
  } else if (requireLock) failures.push(`缺 ${REQUIREMENTS_LOCK}`);

  let wheelEntries;
  try {
    const wheelBytes = fs.readFileSync(result.wheelPath);
    wheelEntries = readZipEntries(
      wheelBytes,
      DATA_FILES.map((name) => WHEEL_DATA_PREFIX + name),
    );
    if (requirePureWheel)
      failures.push(...pureWheelFailures(wheelName, wheelBytes, manifest.mh_version));
  } catch (error) {
    failures.push(`wheel 读不出来：${error.message}`);
    return result;
  }
  for (const name of DATA_FILES) {
    const file = path.join(dataDir, name);
    const declared = manifest.files?.[name];
    if (typeof declared !== "string" || !SHA256_HEX.test(declared))
      failures.push(`${BUILD_MANIFEST}: 缺 ${name} 的 sha256`);
    if (!fs.existsSync(file)) {
      failures.push(`缺 ${ME_DATA_DIR}/${name}`);
      continue;
    }
    const bytes = fs.readFileSync(file);
    const inWheel = wheelEntries.get(WHEEL_DATA_PREFIX + name);
    if (sha256(bytes) !== declared)
      failures.push(`${name} 与 ${BUILD_MANIFEST} 记的 sha256 不一致`);
    if (!inWheel) failures.push(`wheel 里缺 ${WHEEL_DATA_PREFIX}${name}`);
    else if (sha256(inWheel) !== sha256(bytes)) failures.push(`${name} 与 wheel 里那份不一致`);
  }
  if (failures.length > 0) return result;
  failures.push(...authStylesFailures(readJsonFile(path.join(dataDir, AUTH_STYLES), failures)));
  failures.push(
    ...presetOriginsFailures(readJsonFile(path.join(dataDir, PRESET_ORIGINS), failures)),
  );
  return result;
}

/**
 * check:me 用：me-data 必须经 Me 配置进包；组件目录在时校验一致性（不进 git，出包时 build-me 再强制）。
 * 返回 `{ failures, summary }`。
 */
export function mhBundleCheck(root, meConf) {
  const failures = [];
  const resources = meConf?.bundle?.resources ?? {};
  if (resources[ME_DATA_RESOURCE_SOURCE] !== ME_DATA_RESOURCE_TARGET) {
    failures.push(
      `tauri.me.conf.json bundle.resources 缺 "${ME_DATA_RESOURCE_SOURCE}": "${ME_DATA_RESOURCE_TARGET}"`,
    );
  }
  const bundle = verifyMhBundle(root);
  if (!bundle.present) {
    return { failures, summary: `${MH_BUNDLE_REL} 不在，跳过组件校验（出包时 build-me 强制）` };
  }
  failures.push(...bundle.failures.map((message) => `组件：${message}`));
  const { mh_version: version, kind } = bundle.manifest ?? {};
  return { failures, summary: `组件：${version ?? "?"}（${kind ?? "?"}）` };
}
