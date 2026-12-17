/**
 * prepare-runtimes 的纯逻辑：参数解析、锁文件校验、下载地址拼接、sha256 比对、
 * 目标目录判定、首行改写。全部不碰网络和磁盘，供单测直接调用。
 */
import path from "node:path";
import { parseArgs } from "node:util";

import {
  ALLOWED_PREEXISTING,
  ARCH_KEYS,
  BYTES_PER_MIB,
  CLI_OPTION,
  EXIT,
  LINE_FEED,
  LOCK_REQUIRED_ARCH_FIELDS,
  LOCK_REQUIRED_ENTRY_FIELDS,
  LOCK_SCHEMA_VERSION,
  MIRROR_ENV,
  PLACEHOLDER_PATTERN,
  PYTHON_LICENSE_FILE,
  RELOCATABLE_HEADER,
  RUNTIME,
  RUNTIME_NAMES,
  SHA256_PATTERN,
  SHEBANG_MARK,
  SH_WRAPPER_END_LINE,
  SH_WRAPPER_EXEC_PREFIX,
  SH_WRAPPER_FIRST_LINE,
  SH_WRAPPER_LINES,
  SUPPORTED_PLATFORM,
  TAR_BASE_FLAGS,
  TARGET_REL,
  TEMPLATE_FILE_VAR,
} from "./runtimes-constants.mjs";

/** 带退出码的预期失败；main 按 code 退出，其余异常一律算 UNEXPECTED。 */
export class PrepareError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PrepareError";
    this.code = code;
  }
}

export function parseCliArgs(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        [CLI_OPTION.ONLY]: { type: "string" },
        [CLI_OPTION.DRY_RUN]: { type: "boolean", default: false },
        [CLI_OPTION.CACHE_DIR]: { type: "string" },
        [CLI_OPTION.RESOURCES_DIR]: { type: "string" },
        [CLI_OPTION.HELP]: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    throw new PrepareError(EXIT.USAGE, err instanceof Error ? err.message : String(err));
  }
  const values = parsed.values;
  const only = values[CLI_OPTION.ONLY];
  if (only !== undefined && !RUNTIME_NAMES.includes(only)) {
    throw new PrepareError(
      EXIT.USAGE,
      `--${CLI_OPTION.ONLY} 只接受 ${RUNTIME_NAMES.join("|")}，收到 "${only}"`,
    );
  }
  for (const key of [CLI_OPTION.CACHE_DIR, CLI_OPTION.RESOURCES_DIR]) {
    if (values[key] !== undefined && values[key].trim() === "") {
      throw new PrepareError(EXIT.USAGE, `--${key} 不能为空`);
    }
  }
  return {
    runtimes: only ? [only] : [...RUNTIME_NAMES],
    dryRun: values[CLI_OPTION.DRY_RUN],
    cacheDir: values[CLI_OPTION.CACHE_DIR] ?? null,
    resourcesDir: values[CLI_OPTION.RESOURCES_DIR] ?? null,
    help: values[CLI_OPTION.HELP],
  };
}

export function assertSupportedPlatform(platform) {
  if (platform !== SUPPORTED_PLATFORM) {
    throw new PrepareError(
      EXIT.UNSUPPORTED_PLATFORM,
      `只能在 ${SUPPORTED_PLATFORM} 上运行，当前平台 ${platform}`,
    );
  }
}

export function resolveArchKey(nodeArch) {
  const key = ARCH_KEYS[nodeArch];
  if (!key) {
    throw new PrepareError(EXIT.UNSUPPORTED_PLATFORM, `不支持的 CPU 架构 ${nodeArch}`);
  }
  return key;
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}

function placeholdersOf(template) {
  return [...String(template).matchAll(PLACEHOLDER_PATTERN)].map((m) => m[1]);
}

/** 模板可用的变量：条目与对应架构的全部字符串字段（架构字段优先）。 */
export function templateVars(entry, archEntry) {
  const vars = {};
  for (const source of [entry, archEntry]) {
    for (const [key, value] of Object.entries(source ?? {})) {
      if (typeof value === "string") vars[key] = value.trim();
    }
  }
  return vars;
}

function validateEntry(name, entry, arch) {
  if (!isPlainObject(entry)) return [`runtimes.${name}`];
  const problems = [];
  for (const field of LOCK_REQUIRED_ENTRY_FIELDS) {
    if (!isNonEmptyString(entry[field])) problems.push(`${name}.${field}`);
  }
  const prefix = entry.versionPrefix;
  if (isNonEmptyString(prefix) && isNonEmptyString(entry.version)) {
    if (!entry.version.trim().startsWith(prefix)) {
      problems.push(`${name}.version（应以 "${prefix}" 开头）`);
    }
  }
  if (!Number.isInteger(entry.stripComponents) || entry.stripComponents < 0) {
    problems.push(`${name}.stripComponents（应为非负整数）`);
  }
  const members = entry.members ?? [];
  if (!Array.isArray(members) || !members.every(isNonEmptyString)) {
    problems.push(`${name}.members（应为非空字符串数组）`);
  }
  const archEntry = isPlainObject(entry.archs) ? entry.archs[arch] : undefined;
  if (!isPlainObject(archEntry)) return [...problems, `${name}.archs.${arch}`];
  for (const field of LOCK_REQUIRED_ARCH_FIELDS) {
    if (!isNonEmptyString(archEntry[field])) problems.push(`${name}.archs.${arch}.${field}`);
  }
  if (isNonEmptyString(archEntry.sha256) && !SHA256_PATTERN.test(archEntry.sha256.trim())) {
    problems.push(`${name}.archs.${arch}.sha256（应为 64 位十六进制）`);
  }
  const vars = templateVars(entry, archEntry);
  const templates = [
    entry.pathTemplate,
    entry.fileTemplate,
    ...(Array.isArray(members) ? members : []),
  ];
  for (const variable of new Set(templates.flatMap(placeholdersOf))) {
    if (variable === TEMPLATE_FILE_VAR || isNonEmptyString(vars[variable])) continue;
    const owner = variable in archEntry ? `${name}.archs.${arch}` : name;
    const label = `${owner}.${variable}`;
    if (!problems.includes(label)) problems.push(label);
  }
  return problems;
}

/** 只校验本次要准备的运行时与当前架构；返回有问题的字段路径，空数组表示通过。 */
export function validateLock(lock, { runtimes, arch }) {
  if (!isPlainObject(lock)) return ["(锁文件不是 JSON 对象)"];
  const problems = [];
  if (lock.schemaVersion !== LOCK_SCHEMA_VERSION) {
    problems.push(`schemaVersion（应为 ${LOCK_SCHEMA_VERSION}）`);
  }
  if (!isPlainObject(lock.runtimes)) return [...problems, "runtimes"];
  for (const name of runtimes) {
    problems.push(...validateEntry(name, lock.runtimes[name], arch));
  }
  return problems;
}

export function fillTemplate(template, vars, { encode = false } = {}) {
  return String(template).replace(PLACEHOLDER_PATTERN, (_, key) => {
    if (!isNonEmptyString(vars[key])) {
      throw new PrepareError(EXIT.LOCK_INVALID, `模板 "${template}" 的占位符 {${key}} 没有值`);
    }
    return encode ? encodeURIComponent(vars[key]) : vars[key];
  });
}

function trimTrailingSlashes(value) {
  return value.trim().replace(/\/+$/, "");
}

/** 下载地址 = <镜像前缀>/<pathTemplate>；镜像前缀默认取锁文件，可被环境变量整体替换。 */
export function resolveDownload(name, entry, arch, env) {
  const archEntry = entry.archs[arch];
  const vars = templateVars(entry, archEntry);
  const file = fillTemplate(entry.fileTemplate, vars);
  const mirrorEnv = MIRROR_ENV[name];
  const override = isNonEmptyString(env?.[mirrorEnv]) ? env[mirrorEnv] : "";
  const mirror = trimTrailingSlashes(override || entry.defaultMirror);
  const pathVars = { ...vars, [TEMPLATE_FILE_VAR]: file };
  const urlPath = fillTemplate(entry.pathTemplate, pathVars, { encode: true });
  return {
    file,
    url: `${mirror}/${urlPath}`,
    mirrorEnv,
    overridden: override !== "",
    sha256: archEntry.sha256.trim().toLowerCase(),
    stripComponents: entry.stripComponents,
    members: (entry.members ?? []).map((member) => fillTemplate(member, vars)),
  };
}

export function sha256Matches(expected, actual) {
  if (typeof expected !== "string" || typeof actual !== "string") return false;
  const want = expected.trim();
  const got = actual.trim();
  return (
    SHA256_PATTERN.test(want) &&
    SHA256_PATTERN.test(got) &&
    want.toLowerCase() === got.toLowerCase()
  );
}

/** 目标目录里挡住解压的条目（除 README.md 外的一切），已排序。 */
export function blockingEntries(names) {
  return names.filter((name) => !ALLOWED_PREEXISTING.includes(name)).sort();
}

function isUnder(filePath, prefixes) {
  return prefixes.some((prefix) => filePath.startsWith(`${trimTrailingSlashes(prefix)}/`));
}

/** 首行是 `#!` 且解释器路径落在 prefixes 之一下面。prefixes 是 POSIX 绝对路径。 */
export function shebangPointsInto(firstLine, prefixes) {
  if (!firstLine.startsWith(SHEBANG_MARK)) return false;
  return isUnder(firstLine.slice(SHEBANG_MARK.length).trim(), prefixes);
}

/**
 * pip（distlib）在解释器路径过长或含空格时不写 `#!<python>`，改写成
 * `#!/bin/sh` + `'''exec' "<python>" "$0" "$@"` + `' '''` 三行，同样写死了绝对路径。
 */
function shWrapperPointsInto(lines, prefixes) {
  const [first, exec, end] = lines;
  if (first?.trim() !== SH_WRAPPER_FIRST_LINE || end?.trim() !== SH_WRAPPER_END_LINE) return false;
  if (!exec?.startsWith(SH_WRAPPER_EXEC_PREFIX)) return false;
  const quoted = exec.slice(SH_WRAPPER_EXEC_PREFIX.length).match(/^"([^"]+)"/);
  return quoted !== null && isUnder(quoted[1], prefixes);
}

/** 文件开头（不必完整）是否把解释器写死在本次安装目录下，两种 pip 写法都认。 */
export function scriptPointsInto(text, prefixes) {
  const lines = text.split(LINE_FEED, SH_WRAPPER_LINES);
  return shebangPointsInto(lines[0], prefixes) || shWrapperPointsInto(lines, prefixes);
}

/**
 * 把指向本次安装目录的解释器头换成可重定位写法；不适用时返回 null。
 * `#!<python> <参数>` 形式不改（换掉会丢参数），交给调用方当作残留报告。
 */
export function relocateShebang(text, prefixes) {
  const lines = text.split(LINE_FEED);
  let headerLines;
  if (shebangPointsInto(lines[0], prefixes)) {
    const tokens = lines[0].slice(SHEBANG_MARK.length).trim().split(/\s+/);
    if (tokens.length !== 1) return null;
    headerLines = 1;
  } else if (shWrapperPointsInto(lines, prefixes)) {
    headerLines = SH_WRAPPER_LINES;
  } else {
    return null;
  }
  return [RELOCATABLE_HEADER, ...lines.slice(headerLines)].join(LINE_FEED);
}

export function buildTarArgs(archivePath, targetDir, stripComponents, members) {
  return [
    ...TAR_BASE_FLAGS,
    `--file=${archivePath}`,
    `--directory=${targetDir}`,
    `--strip-components=${stripComponents}`,
    ...members,
  ];
}

export function targetDirFor(resourcesDir, name) {
  return path.join(resourcesDir, ...TARGET_REL[name]);
}

/**
 * 上游 Python 包里许可文件的相对路径（POSIX 分段）：lib/python<主.次>/LICENSE.txt。
 * 主.次来自锁文件的 versionPrefix（形如 "3.12."），不从 version 猜，免得写成 3.12.10。
 */
export function pythonLicenseSegments(entry) {
  const prefix = String(entry?.versionPrefix ?? "")
    .trim()
    .replace(/\.+$/, "");
  if (!/^[0-9]+\.[0-9]+$/.test(prefix)) {
    throw new PrepareError(
      EXIT.LOCK_INVALID,
      `python.versionPrefix 应形如 "3.12."（用来定位许可文件），收到 "${entry?.versionPrefix ?? ""}"`,
    );
  }
  return ["lib", `python${prefix}`, PYTHON_LICENSE_FILE];
}

/** dry-run 打印与正式执行共用的计划。 */
export function buildPlan(lock, { runtimes, arch, env, resourcesDir, cacheDir }) {
  return runtimes.map((name) => {
    const entry = lock.runtimes[name];
    const download = resolveDownload(name, entry, arch, env);
    const archivePath = path.join(cacheDir, download.file);
    const targetDir = targetDirFor(resourcesDir, name);
    return {
      name,
      version: entry.version.trim(),
      download,
      archivePath,
      targetDir,
      tarArgs: buildTarArgs(archivePath, targetDir, download.stripComponents, download.members),
      licenseSegments: name === RUNTIME.PYTHON ? pythonLicenseSegments(entry) : null,
    };
  });
}

/** 版本输出首行里有一个词恰好等于期望版本（容许 v 前缀）；避免 3.12.1 误配 3.12.10。 */
export function versionOutputMatches(output, version) {
  const firstLine = String(output ?? "")
    .trim()
    .split(LINE_FEED, 1)[0];
  return firstLine.split(/\s+/).some((token) => token === version || token === `v${version}`);
}

export function formatMiB(bytes) {
  return `${(bytes / BYTES_PER_MIB).toFixed(1)} MiB`;
}
