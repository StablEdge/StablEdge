/**
 * 冻结辅助程序（sidecar、connector）时 pip 约束清单的纯逻辑：这一次按不按约束装、约束文件怎么读怎么写、
 * 实际装的和约束差在哪、差到什么程度算失败。不碰磁盘，不起进程。
 *
 * 为什么要有：python/requirements-build.txt 里多数依赖只写了下限，同一个提交隔一阵再出包，pip 会装到
 * 不同的版本。那份文件 Windows 出包也用，这里不改它，只在 Linux 出包跑 python/build.py 的那一个子进程上
 * 加一份约束（scripts/linux/sidecar-build.constraints.txt）。
 */
import path from "node:path";

import { normalizeName } from "./python-libs-core.mjs";
import { LINE_FEED } from "./runtimes-constants.mjs";

/** 约束文件，相对仓库根。 */
export const CONSTRAINTS_FILE = "scripts/linux/sidecar-build.constraints.txt";
/** pip 自己认的环境变量：值是约束文件的路径，多个路径用空白隔开。 */
export const PIP_CONSTRAINT_ENV = "PIP_CONSTRAINT";
/** 每个版本开头放开一次用的开关：值是 float 时这一次不带约束去装，差异照样列出来，但不算失败。 */
export const DEPS_MODE_ENV = "STABLEDGE_LINUX_SIDECAR_DEPS";
export const DEPS_MODE_FLOAT = "float";
/** 放开时出包日志里固定打的一句：事后靠它认出哪一份包是放开出的，这一份包的说明里也要留这一句。 */
export const FLOAT_NOTICE = "这一份是放开辅助程序依赖约束出的";
export const CONSTRAINTS_OPTION = {
  CHECK: "check",
  WRITE: "write",
  PYTHON: "python",
  HELP: "help",
};

/**
 * pip list 里有、但不归约束管的包。pip：构建虚拟环境建出来时带的就是内置 Python 自带的那一份，
 * python/build.py 不升级它，版本跟着 runtimes.lock.json 里的 Python 走。
 */
const NOT_CONSTRAINED = ["pip"];
const PIN_OPERATOR = "==";
const COMMENT_MARK = "#";
const PIN_LINE = new RegExp(`^([A-Za-z0-9][A-Za-z0-9._-]*)${PIN_OPERATOR}([^\\s#;]+)$`);
const HAS_WHITESPACE = /\s/;
const NAME_SEPARATOR = "、";

function byName(a, b) {
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  return 0;
}

/**
 * 这一次按不按约束装。开关没给或是空的：按约束装。别的值一律当没给，并在 note 里说一句，
 * 不能因为写错一个字就悄悄放开。
 */
export function resolveDepsMode(env) {
  const value = env[DEPS_MODE_ENV];
  if (value === undefined || value === "") return { float: false, note: null };
  if (value === DEPS_MODE_FLOAT) return { float: true, note: null };
  return {
    float: false,
    note: `${DEPS_MODE_ENV}=${value} 是不认识的值，当没给：照常按约束装（放开只认 ${DEPS_MODE_FLOAT}）`,
  };
}

/** 约束文件的绝对路径。file 是相对仓库根的路径，不给就是官方版那份（产品形态的 sidecarConstraints）。 */
export function constraintsPath(repoRoot, file = CONSTRAINTS_FILE) {
  return path.join(repoRoot, ...file.split("/"));
}

/**
 * 出包一开头就该拦下的情形；返回问题清单，空的就是没有。
 * 调用方的环境里带着 PIP_CONSTRAINT：出包起的每个子进程都会继承它，装随包 Python 库的那一步也在内，
 * 而那一步有自己带哈希的锁清单，两边钉的不是同一套版本。
 */
export function depsPreflightProblems({ env, repoRoot, file = CONSTRAINTS_FILE }) {
  const problems = [];
  if (env[PIP_CONSTRAINT_ENV]) {
    problems.push(
      `环境里带着 ${PIP_CONSTRAINT_ENV}，装随包 Python 库的那一步也会被它管到：去掉它再出包` +
        "（辅助程序的约束由出包脚本自己给，只给冻结那一步）",
    );
  }
  const absolute = constraintsPath(repoRoot, file);
  if (!resolveDepsMode(env).float && HAS_WHITESPACE.test(absolute)) {
    // pip 把这个变量的值按空白拆成几个路径，路径里有空白时它读到的就不是这个文件。
    problems.push(`约束文件的路径里有空白，${PIP_CONSTRAINT_ENV} 传不过去：${absolute}`);
  }
  return problems;
}

/** 只给跑 python/build.py 的那一个子进程的环境变量；放开时是空的。 */
export function freezeConstraintEnv(repoRoot, env, file = CONSTRAINTS_FILE) {
  if (resolveDepsMode(env).float) return {};
  return { [PIP_CONSTRAINT_ENV]: constraintsPath(repoRoot, file) };
}

/**
 * 约束文件 → { header, entries }。header 是文件开头连着的注释行（原样，重写时照搬）；
 * 文件头以后每一行必须是「名字==版本」，只有文件末尾可以留空行。名字按 pip 的规则归一。
 * 文件头以后不许再有注释和空行：重写（renderConstraints）只写「文件头＋清单」，读的时候放过去，
 * 下一次重写就把它们悄悄丢了。
 */
export function parseConstraints(text) {
  const lines = String(text).split(/\r?\n/);
  const headerEnd = lines.findIndex((line) => !line.startsWith(COMMENT_MARK));
  const header = headerEnd < 0 ? lines : lines.slice(0, headerEnd);
  const lastFilled = lines.findLastIndex((line) => line.trim() !== "");
  const entries = [];
  lines.forEach((raw, index) => {
    if (index < header.length || index > lastFilled) return;
    const line = raw.trim();
    if (!line || line.startsWith(COMMENT_MARK)) {
      const what = `约束文件第 ${index + 1} 行是${line ? "注释" : "空行"}`;
      const why = "重写清单时只照搬文件开头连着的注释行，别处的会丢";
      throw new Error(`${what}：文件头以后只能是「名字==版本」（${why}）`);
    }
    const match = PIN_LINE.exec(line);
    if (!match) {
      throw new Error(`约束文件第 ${index + 1} 行看不懂（只认「名字==版本」）：${line}`);
    }
    entries.push({ name: normalizeName(match[1]), version: match[2] });
  });
  if (entries.length === 0) throw new Error("约束文件里一项都没有");
  const names = entries.map((entry) => entry.name);
  const repeated = [...new Set(names.filter((name, index) => names.indexOf(name) !== index))];
  if (repeated.length > 0) {
    throw new Error(`约束文件里出现了不止一次：${repeated.join(NAME_SEPARATOR)}`);
  }
  return { header, entries };
}

/** pip list --format=json 的结果 → 条目（名字归一、按名字排序，去掉不归约束管的）。 */
export function installedFromPipList(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("pip list 没有给出任何包");
  }
  const entries = items.map((item) => {
    const name = item?.name;
    const version = item?.version;
    if (typeof name !== "string" || typeof version !== "string" || !name || !version) {
      throw new Error(`pip list 里有一项缺名字或版本：${JSON.stringify(item)}`);
    }
    return { name: normalizeName(name), version };
  });
  return entries.filter((entry) => !NOT_CONSTRAINED.includes(entry.name)).sort(byName);
}

/**
 * 随辅助程序一起装、另有把关的组件（Me 的本地模型组件 wheel）先拿出来，不和约束对、也不写进约束：它的版本号带着
 * MH 的提交号，写进清单的话 MH 一换提交就成了「版本不同」，而它的内容已经按组件清单的 sha256 核过（me-mh-bundle.mjs）。
 * bundled 是分发名（不必归一）；返回 { kept, setAside }，都保持原来的顺序。
 */
export function setAsideBundled(installed, bundled) {
  const names = new Set(bundled.map(normalizeName));
  return {
    kept: installed.filter((entry) => !names.has(entry.name)),
    setAside: installed.filter((entry) => names.has(entry.name)),
  };
}

/** 拿出来的那几项在出包日志里打一行，看得见；没有就返回 null。 */
export function setAsideLine(setAside) {
  if (setAside.length === 0) return null;
  const items = setAside.map((entry) => `${entry.name} ${entry.version}`).join(NAME_SEPARATOR);
  return `辅助程序依赖：另有把关、不和约束对的 ${setAside.length} 项：${items}`;
}

/**
 * 实际装的和约束逐项对，分三类：different 两边都有但版本不同（{ name, wanted, installed }），
 * extra 装了但约束里没有，missing 约束里有但没装（后两类是 { name, version }）。各自按名字排序。
 */
export function compareDeps(installed, constraints) {
  const wanted = new Map(constraints.map((entry) => [entry.name, entry.version]));
  const got = new Map(installed.map((entry) => [entry.name, entry.version]));
  return {
    different: installed
      .filter((entry) => wanted.has(entry.name) && wanted.get(entry.name) !== entry.version)
      .map((entry) => ({
        name: entry.name,
        wanted: wanted.get(entry.name),
        installed: entry.version,
      }))
      .sort(byName),
    extra: installed.filter((entry) => !wanted.has(entry.name)).sort(byName),
    missing: constraints.filter((entry) => !got.has(entry.name)).sort(byName),
  };
}

function differentLine(item) {
  return `  版本不同：${item.name} 约束 ${item.wanted}，实际 ${item.installed}`;
}

/** 对照结果写成出包日志里的几行：一致时一行，不一致时三类逐项列出，最后一行是各类的个数。 */
export function comparisonLines(diff, installedCount) {
  const { different, extra, missing } = diff;
  if (different.length + extra.length + missing.length === 0) {
    return [`辅助程序依赖：实际装了 ${installedCount} 项，和约束逐项一致`];
  }
  return [
    `辅助程序依赖：实际装了 ${installedCount} 项，和约束不一致的有：`,
    ...different.map(differentLine),
    ...extra.map((item) => `  约束外（装了但约束里没有）：${item.name} ${item.version}`),
    ...missing.map((item) => `  约束里有但没装：${item.name} ${item.version}`),
    `  合计：版本不同 ${different.length}，约束外 ${extra.length}，约束里有但没装 ${missing.length}`,
  ];
}

/**
 * 出包最后「出包完成」那几行里补的一句：约束外的、没装的不算失败，明细打在冻结那一步，
 * 埋在一个多小时的日志中间没人看得见，而正式出包要求这两个数都是 0。都是 0 时返回 null，不打。
 */
export function driftSummaryLine(diff) {
  const { extra, missing } = diff;
  if (extra.length + missing.length === 0) return null;
  return (
    `辅助程序依赖和约束清单有出入：约束外 ${extra.length} 项，约束里有但没装 ${missing.length} 项` +
    "（明细见上面「辅助程序依赖」几行；正式出包这两个数都应为 0）"
  );
}

/**
 * 算不算失败。按约束装还装出了别的版本，说明约束没起作用，失败；约束外的、没装的不失败：
 * 别人给 requirements-build.txt 加一个依赖不该卡住 Linux 出包，但日志里要看得见。放开时都不失败。
 */
export function comparisonFails(diff, float) {
  return !float && diff.different.length > 0;
}

/**
 * 文件头照搬，清单按实际装的重写。installed 是 installedFromPipList 的结果（名字已归一、已排序），
 * 这里再排一次：同一套版本不管传进来什么顺序，写出来逐字节相同。
 */
export function renderConstraints(header, installed) {
  const sorted = [...installed].sort(byName);
  const pins = sorted.map((entry) => `${entry.name}${PIN_OPERATOR}${entry.version}`);
  return [...header, ...pins, ""].join(LINE_FEED);
}
