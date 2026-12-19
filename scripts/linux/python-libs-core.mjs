/**
 * 内置 Python 预装库锁清单的纯逻辑：pip 的解析报告 → 条目，条目 → 清单文本，清单文本 → 条目，
 * 以及条目是否齐全、挑中的文件在最老的系统上装不装得了。不碰磁盘，不起进程。
 */
import { compareDotted } from "./package-elf.mjs";
import { LINE_FEED, SHA256_PATTERN } from "./runtimes-constants.mjs";

const HASH_ALGORITHM = "sha256";
const HASH_OPTION = `--hash=${HASH_ALGORITHM}:`;
const PIN_OPERATOR = "==";
const COMMENT_PREFIX = "# ";
const COMMENT_MARK = "#";
const LOCK_LINE = new RegExp(`^(\\S+)${PIN_OPERATOR}(\\S+) ${HASH_OPTION}([0-9a-f]{64})$`);
const DEPENDENCIES_NOTE = "以下是被上面几个库带进来的依赖。";
/** 清单里每个包上面那行注释是 pip 挑中的文件名；这个文件要求哪版 glibc 只能从名字里看出来。 */
const FILE_COMMENT = new RegExp(`^${COMMENT_MARK}\\s*(\\S+\\.(?:whl|tar\\.gz|zip))$`);
const WHEEL_SUFFIX = ".whl";
const WHEEL_FIELD_SEP = "-";
const PLATFORM_TAG_SEP = ".";
const ANY_PLATFORM = "any";
const MANYLINUX_TAG = /^manylinux_(\d+)_(\d+)_/;
/** 2021 年以前的写法各自对应的 glibc 版本（PEP 600）。 */
const LEGACY_MANYLINUX = [
  [/^manylinux2014_/, "2.17"],
  [/^manylinux2010_/, "2.12"],
  [/^manylinux1_/, "2.5"],
];

/** 包名的规范写法（PEP 503）：pip 认为 typing_extensions 和 typing-extensions 是同一个包。 */
export function normalizeName(name) {
  return String(name)
    .toLowerCase()
    .replace(/[-_.]+/g, "-");
}

function fileNameFromUrl(url) {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop());
  } catch {
    return "";
  }
}

/**
 * pip install --dry-run --report 的报告 → 条目。缺版本或哈希的直接报错：那说明这一项不是从
 * 包索引下载的文件（本地目录、版本库地址），写不进带哈希的清单。
 */
export function entriesFromReport(report) {
  const items = report?.install;
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("pip 的报告里没有要安装的包");
  }
  return items.map((item) => {
    const name = item?.metadata?.name;
    const version = item?.metadata?.version;
    const sha256 = item?.download_info?.archive_info?.hashes?.[HASH_ALGORITHM];
    if (!name || !version || !SHA256_PATTERN.test(sha256 ?? "")) {
      throw new Error(`pip 的报告里 ${name ?? "（没有名字的一项）"} 缺版本或 ${HASH_ALGORITHM}`);
    }
    return {
      name: normalizeName(name),
      version,
      sha256: sha256.toLowerCase(),
      file: fileNameFromUrl(item.download_info.url),
    };
  });
}

/** 顶层库缺了哪个、哪个包出现了两次；都没有返回空数组。 */
export function lockProblems(entries, topLevelNames) {
  const names = entries.map((entry) => entry.name);
  const missing = topLevelNames.map(normalizeName).filter((name) => !names.includes(name));
  const repeated = [...new Set(names.filter((name, index) => names.indexOf(name) !== index))];
  return [
    ...missing.map((name) => `清单里没有 ${name}`),
    ...repeated.map((name) => `${name} 在清单里出现了不止一次`),
  ];
}

function tagGlibc(tag) {
  const modern = MANYLINUX_TAG.exec(tag);
  if (modern) return `${modern[1]}.${modern[2]}`;
  return LEGACY_MANYLINUX.find(([pattern]) => pattern.test(tag))?.[1] ?? null;
}

/**
 * wheel 文件名 → 装它最低要哪版 glibc；和平台无关的返回 null。平台标签可以写好几个，系统满足
 * 其中任何一个就装得上，所以取最低的那个。看不出来的（不是 wheel、没有 manylinux 标签）抛错，
 * 不当成“没有要求”。
 */
export function wheelGlibcFloor(file) {
  if (!file.endsWith(WHEEL_SUFFIX)) {
    throw new Error(`${file || "（清单里没写文件名）"} 不是 wheel，看不出要求的 glibc`);
  }
  const fields = file.slice(0, -WHEEL_SUFFIX.length).split(WHEEL_FIELD_SEP);
  const tags = fields[fields.length - 1].split(PLATFORM_TAG_SEP);
  if (tags.includes(ANY_PLATFORM)) return null;
  const floors = tags.map(tagGlibc).filter(Boolean).sort(compareDotted);
  if (floors.length === 0) throw new Error(`${file} 没有 manylinux 标签，看不出要求的 glibc`);
  return floors[0];
}

/** 哪些包挑中的文件在 glibc 为 limit 的系统上装不了，或者看不出来装不装得了；都没有返回空数组。 */
export function glibcProblems(entries, limit) {
  return entries.flatMap((entry) => {
    let floor;
    try {
      floor = wheelGlibcFloor(entry.file ?? "");
    } catch (err) {
      return [`${entry.name}：${err.message}`];
    }
    if (floor === null || compareDotted(floor, limit) <= 0) return [];
    return [`${entry.name} 挑中的 ${entry.file} 要求 glibc ${floor}，高于上限 ${limit}`];
  });
}

function entryLines(entry) {
  const pin = `${entry.name}${PIN_OPERATOR}${entry.version} ${HASH_OPTION}${entry.sha256}`;
  // 文件名里有 manylinux 标签，评审时一眼能看出这个文件要求的最低 glibc。
  return entry.file ? [`${COMMENT_PREFIX}${entry.file}`, pin] : [pin];
}

/** 顶层库按名单的顺序排在前面，带进来的依赖按名字排在后面，重新生成时 diff 只反映真正的变化。 */
export function renderLock(headerLines, entries, topLevelNames) {
  const order = topLevelNames.map(normalizeName);
  const top = order.flatMap((name) => entries.filter((entry) => entry.name === name));
  const rest = entries
    .filter((entry) => !order.includes(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
  return [
    ...headerLines.map((line) => (line ? `${COMMENT_PREFIX}${line}` : COMMENT_MARK)),
    "",
    ...top.flatMap(entryLines),
    "",
    `${COMMENT_PREFIX}${DEPENDENCIES_NOTE}`,
    ...rest.flatMap(entryLines),
    "",
  ].join(LINE_FEED);
}

/**
 * 清单文本 → 条目；注释和空行跳过，其余每一行都必须是“名字==版本 --hash=sha256:…”。
 * 紧挨在上面的文件名注释记进条目的 file，没有就是空字符串。
 */
export function parseLock(text) {
  const entries = [];
  let file = "";
  String(text)
    .split(/\r?\n/)
    .forEach((raw, index) => {
      const line = raw.trim();
      const fileComment = FILE_COMMENT.exec(line);
      if (fileComment || !line || line.startsWith(COMMENT_MARK)) {
        file = fileComment?.[1] ?? "";
        return;
      }
      const match = LOCK_LINE.exec(line);
      if (!match) throw new Error(`第 ${index + 1} 行看不懂：${line}`);
      entries.push({ name: normalizeName(match[1]), version: match[2], sha256: match[3], file });
      file = "";
    });
  return entries;
}
