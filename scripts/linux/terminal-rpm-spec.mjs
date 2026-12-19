/**
 * 从图形 rpm 改出纯终端 rpm 的纯逻辑：读主包的各项 → 纯终端包该有的各项 → rpmbuild 用的 spec 正文。
 * 起 rpm、rpmbuild 的在 terminal-rpm.mjs；逐个条目留不留的规则在 package-flavor.mjs 的 droppedFromTerminal，
 * 要加的在 terminal-stage.mjs。不碰文件系统、不起子进程。
 *
 * 机制 11-25 在出包镜像（rpmbuild 4.17）里用假包验过：文件清单（路径、权限、属主、大小、sha256）和
 * 「主包减去该去掉的」逐项相同，卸载后脚本逐字节相同；Fedora 43、44、45 上装、校验、卸都对。
 */
import {
  ENTRY_TYPE,
  FILE_TYPE_BITS,
  FILE_TYPE_MASK,
  OCTAL,
  PKG_KIND,
  PKG_NAME,
  PLACEHOLDER_TEXTS,
  ROOT_OWNER_NAMES,
  RPM_INFO_SEP,
} from "./package-constants.mjs";
import {
  PKG_FLAVOR,
  TERMINAL_DEPENDS,
  TERMINAL_DROPPED_ROOTS,
  TERMINAL_RECOMMENDS,
  droppedFromTerminal,
  flavorSpec,
} from "./package-flavor.mjs";
import { LINE_FEED } from "./runtimes-constants.mjs";

/** 一次查完的单值标签；DESCRIPTION 有多行，放最后。 */
export const REPACK_INFO_TAGS = [
  "NAME",
  "VERSION",
  "RELEASE",
  "ARCH",
  "EPOCHNUM",
  "SUMMARY",
  "LICENSE",
  "URL",
  "PAYLOADCOMPRESSOR",
  "PAYLOADFLAGS",
  "FILEDIGESTALGO",
  "DESCRIPTION",
];

/** 每个文件一行；名字放最后。 */
export const REPACK_FILE_TAGS = [
  "FILEMODES:octal",
  "FILEUSERNAME",
  "FILEGROUPNAME",
  "FILESIZES",
  "FILEDIGESTS",
  "FILEFLAGS",
  "FILENAMES",
];

/** 能照搬的各阶段脚本：标签 → spec 里的段名。 */
export const SCRIPT_SECTIONS = {
  PREIN: "pre",
  POSTIN: "post",
  PREUN: "preun",
  POSTUN: "postun",
  PRETRANS: "pretrans",
  POSTTRANS: "posttrans",
};
/** 主包带了这些就不改（没法原样搬过去）：校验脚本、各种触发器。 */
export const UNSUPPORTED_SCRIPT_TAGS = [
  "VERIFYSCRIPT",
  "TRIGGERSCRIPTS",
  "FILETRIGGERSCRIPTS",
  "TRANSFILETRIGGERSCRIPTS",
];
/** 主包声明了这几样里的任何一样就不改；值是 rpm 查它用的选项。 */
export const RELATION_QUERIES_REFUSED = { Conflicts: "--conflicts", Obsoletes: "--obsoletes" };

const [NONE] = PLACEHOLDER_TEXTS;
const DEFAULT_INTERPRETER = "/bin/sh";
const NO_EPOCH = "0";
const NO_FLAGS = "0";
/** 主包的负载压缩方式 → rpmbuild 的 _binary_payload 里的写法（级别接在 w 后面）。 */
const PAYLOAD_IO = { gzip: "gzdio", zstd: "zstdio", xz: "xzdio", bzip2: "bzdio" };
/** 没压的负载（测试包）。 */
const PAYLOAD_UNCOMPRESSED = "w.ufdio";
const PAYLOAD_LEVEL = /^\d{1,2}$/;
/**
 * %files 里一行一个名字，按空白分词，带 * ? [ { 的当通配。出包镜像里的 rpmbuild（4.17）不认反斜杠转义
 * （11-25 试过：写成 \[ 就找不到文件），所以 * ? [ 各写成只含它自己的字符组（[*] [?] [[]），照样只配它自己。
 * 带空白、引号、花括号、反斜杠的名字不收：真包里没有（11-25 查过 17865 个名字），字符组的写法对它们也不灵。
 */
const UNSAFE_FILE_NAME = /[\s"{}\\]/;
const GLOB_CHARS = /[*?[]/g;
/**
 * 路径要写进 spec 和 rpmbuild 的 --define（会做宏展开），还要放进 %install 里一对双引号中间交给 sh：
 * 带这些字符的路径不收。
 */
const UNSAFE_BUILD_PATH = /[\s%"'$`\\]/;

export function infoQuery() {
  return REPACK_INFO_TAGS.map((tag) => `%{${tag}}`).join(RPM_INFO_SEP);
}

export function fileQuery() {
  return `[${REPACK_FILE_TAGS.map((tag) => `%{${tag}}`).join(RPM_INFO_SEP)}${LINE_FEED}]`;
}

/** 标签不在时 rpm 打 (none)；方括号让它什么都不打。 */
export function scriptQuery(tag) {
  return `[%{${tag}}]`;
}

/** 脚本的解释器是一个数组（程序和它的参数），一项后面跟一个空格打出来。 */
export function interpreterQuery(tag) {
  return `[%{${tag}PROG} ]`;
}

/** rpm 一行一条的输出 → 去掉空行、去掉两头空白的各行。 */
export function queryLines(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

function noneAsEmpty(value) {
  return value === NONE ? "" : value;
}

export function parseInfo(text) {
  const parts = String(text ?? "").split(RPM_INFO_SEP);
  if (parts.length !== REPACK_INFO_TAGS.length) {
    throw new Error(
      `看不懂的 rpm 查询结果：分出 ${parts.length} 段，应为 ${REPACK_INFO_TAGS.length} 段`,
    );
  }
  const byTag = Object.fromEntries(REPACK_INFO_TAGS.map((tag, index) => [tag, parts[index]]));
  return {
    name: byTag.NAME,
    version: byTag.VERSION,
    release: byTag.RELEASE,
    arch: byTag.ARCH,
    epoch: byTag.EPOCHNUM,
    summary: byTag.SUMMARY,
    license: byTag.LICENSE,
    url: byTag.URL,
    payloadCompressor: noneAsEmpty(byTag.PAYLOADCOMPRESSOR),
    payloadFlags: noneAsEmpty(byTag.PAYLOADFLAGS),
    digestAlgo: byTag.FILEDIGESTALGO,
    description: byTag.DESCRIPTION.replace(/\s+$/, ""),
  };
}

/** fileQuery() 的输出 → [{ path, mode（带类型位）, owner, group, size, digest, flags }]。 */
export function parseFiles(text) {
  return String(text ?? "")
    .split(LINE_FEED)
    .filter((line) => line !== "")
    .map((line) => {
      const parts = line.split(RPM_INFO_SEP);
      const [rawMode, owner, group, size, digest, flags, filePath] = parts;
      const mode = Number.parseInt(rawMode, OCTAL);
      if (parts.length !== REPACK_FILE_TAGS.length || !Number.isInteger(mode)) {
        throw new Error(`看不懂的 rpm 文件清单行：${line}`);
      }
      return { path: filePath, mode, owner, group, size: Number(size), digest, flags };
    });
}

function typeOf(file) {
  return FILE_TYPE_BITS[file.mode & FILE_TYPE_MASK] ?? ENTRY_TYPE.OTHER;
}

export function isDir(file) {
  return typeOf(file) === ENTRY_TYPE.DIR;
}

/**
 * 主包能不能照这个办法改；返回不能改的理由，空的就是能改。
 * main 是 { info, requires, recommends, refusedRelations, files, scripts, unsupportedScripts }。
 */
export function repackProblems(main) {
  const problems = [];
  const { info } = main;
  if (info.name !== PKG_NAME) problems.push(`包名是 "${info.name}"，应为 ${PKG_NAME}`);
  if (info.epoch !== NO_EPOCH) problems.push(`带着 epoch（${info.epoch}）`);
  if (info.payloadCompressor !== "" && !Object.hasOwn(PAYLOAD_IO, info.payloadCompressor)) {
    problems.push(`负载的压缩方式是 ${info.payloadCompressor}，不认识`);
  }
  const rules = [
    ["不是普通文件或目录", (file) => ![ENTRY_TYPE.FILE, ENTRY_TYPE.DIR].includes(typeOf(file))],
    [
      "属主不是 root",
      (file) => !ROOT_OWNER_NAMES.includes(file.owner) || !ROOT_OWNER_NAMES.includes(file.group),
    ],
    ["带着文件标记（配置、文档、占位等）", (file) => file.flags !== NO_FLAGS],
    ["名字里有空白、引号、花括号或反斜杠", (file) => UNSAFE_FILE_NAME.test(file.path)],
  ];
  for (const [label, isBad] of rules) {
    const bad = main.files.filter(isBad);
    if (bad.length > 0) problems.push(`${label}：${bad[0].path} 等 ${bad.length} 个`);
  }
  for (const [tag, script] of Object.entries(main.scripts)) {
    if (/\s/.test(script.interpreter)) {
      problems.push(`脚本 ${tag} 的解释器带参数（${script.interpreter}），没法原样搬`);
    }
  }
  if (main.unsupportedScripts.length > 0) {
    problems.push(`带着没法原样搬的脚本：${main.unsupportedScripts.join(", ")}`);
  }
  for (const [label, list] of Object.entries(main.refusedRelations)) {
    if (list.length > 0) problems.push(`主包自己声明了 ${label}（${list.join(", ")}）`);
  }
  if (!main.files.some((file) => droppedFromTerminal(file.path, isDir(file)))) {
    problems.push("里面没有纯终端包该去掉的东西（桌面入口、图标、主程序……），它不像图形包");
  }
  return problems;
}

/** 类型位：加上的条目只有普通文件和软链。 */
const TYPE_BITS = { file: 0o100000, link: 0o120000 };
const ROOT = ROOT_OWNER_NAMES[0];

/**
 * 要加的条目（terminal-stage.mjs 的 terminalAdditions，各多一个 size、digest：普通文件是它的大小和按主包的
 * 摘要算法算的摘要）→ 和 parseFiles 同形的条目。软链在 rpm 里的大小是指向的字节数，摘要是空的。
 */
export function rpmAddedFiles(additions) {
  return additions.map((addition) => {
    const link = addition.type === "link";
    return {
      path: addition.path,
      mode: TYPE_BITS[addition.type] | addition.mode,
      owner: ROOT,
      group: ROOT,
      size: link ? Buffer.byteLength(addition.link) : addition.size,
      digest: link ? "" : addition.digest,
      flags: NO_FLAGS,
    };
  });
}

/**
 * 纯终端包该有的各项。依赖：整栏是纯终端包自己的（requires；主包的是图形主程序要的，一条也不带过来）；
 * 推荐依赖：只有纯终端包自己的那几条（recommended）；文件：去掉纯终端包不带的，加上 added（rpmAddedFiles 的结果）。
 */
export function terminalFacts(
  main,
  added,
  requires = TERMINAL_DEPENDS[PKG_KIND.RPM],
  recommended = TERMINAL_RECOMMENDS[PKG_KIND.RPM],
) {
  const spec = flavorSpec(PKG_FLAVOR.TERMINAL);
  const removed = (file) => droppedFromTerminal(file.path, isDir(file));
  return {
    ...main.info,
    name: spec.name,
    summary: spec.summary,
    requires: [...requires],
    recommends: [...recommended],
    conflicts: spec.conflicts,
    files: [...main.files.filter((file) => !removed(file)), ...added],
    removedFiles: main.files.filter(removed),
    addedFiles: added,
    scripts: main.scripts,
  };
}

/** 路径能不能写进 spec、--define 和 %install；不能就抛错。what 是报错里对它的称呼。 */
export function requireBuildPath(what, value) {
  if (UNSAFE_BUILD_PATH.test(value)) {
    throw new Error(
      `${what}（${value}）带着空白、引号、% $ \` 或反斜杠，rpmbuild 的 spec 里写不了`,
    );
  }
  return value;
}

/** spec 里凡是会做宏展开的地方，% 要写成 %%。 */
export function specLiteral(text) {
  return String(text).replace(/%/g, "%%");
}

/** %files 里的一个名字，rpmbuild 按字面认它。 */
export function specFilePath(filePath) {
  if (UNSAFE_FILE_NAME.test(filePath)) throw new Error(`名字 %files 里写不了：${filePath}`);
  return specLiteral(filePath).replace(GLOB_CHARS, "[$&]");
}

/** 新包的负载照主包的压：主包没压就不压（测试包），压了就用同一种、同一级。 */
export function payloadMacro(compressor, flags) {
  if (compressor === "") return PAYLOAD_UNCOMPRESSED;
  if (!Object.hasOwn(PAYLOAD_IO, compressor)) throw new Error(`不认识的负载压缩方式 ${compressor}`);
  return `w${PAYLOAD_LEVEL.test(flags) ? flags : ""}.${PAYLOAD_IO[compressor]}`;
}

/** 要加的一个条目在 %install 里怎么放。来源文件的路径由 rpmbuild 的 --define 给（sourceMacros：包里的路径 → 宏名）。 */
function additionLines(addition, sourceMacros) {
  const target = requireBuildPath("要加的位置", `.${addition.path}`);
  const mode = addition.mode.toString(OCTAL).padStart(4, "0");
  if (addition.type === "link") {
    return [`ln -s -- "${requireBuildPath("软链的指向", addition.link)}" "${target}"`];
  }
  if (addition.source) {
    const macro = sourceMacros[addition.path];
    if (!macro) throw new Error(`${addition.path} 没有给来源文件的宏`);
    return [`install -m ${mode} -- "%{${macro}}" "${target}"`];
  }
  // 标记文件的内容只有 deb、rpm 这样的小写字母，不带换行。
  if (!/^[a-z]+$/.test(addition.content)) throw new Error(`${addition.path} 的内容写不进 spec`);
  return [`printf '%%s' '${addition.content}' > "${target}"`, `chmod ${mode} "${target}"`];
}

/**
 * %install 的正文：把主包的负载取到构建根下，删掉纯终端包不带的，放上要加的。主包的路径由 rpmbuild 的
 * --define 给（宏名 mainRpmMacro）。removeRoots 是绝对路径，以 / 结尾的是整个目录；它们是仓库里写死的常量，
 * 只有字母、数字、点、横线和斜杠，这里再核一遍，免得以后加进一个要转义的。
 */
export function repackInstallLines(
  mainRpmMacro,
  { additions = [], sourceMacros = {}, removeRoots = TERMINAL_DROPPED_ROOTS } = {},
) {
  const targets = removeRoots.map((root) => `.${root.replace(/\/+$/, "")}`);
  for (const target of targets) requireBuildPath("要去掉的位置", target);
  return [
    'rm -rf "$RPM_BUILD_ROOT"',
    'mkdir -p "$RPM_BUILD_ROOT"',
    'cd "$RPM_BUILD_ROOT"',
    `rpm2cpio "%{${mainRpmMacro}}" | cpio -idm --quiet --no-absolute-filenames`,
    ...targets.map((target) => `rm -rf -- "${target}"`),
    ...additions.flatMap((addition) => additionLines(addition, sourceMacros)),
  ];
}

/**
 * spec 正文。facts 是 terminalFacts 的结果；installLines 是 %install 的正文，一行一条；scriptFiles 是
 * { 标签: { file: 放着脚本正文的文件（绝对路径）, interpreter } }——脚本正文不进 spec，免得被当宏展开。
 */
export function rpmSpecText(facts, { installLines, scriptFiles }) {
  const dirs = facts.files.filter(isDir);
  const files = facts.files.filter((file) => !isDir(file));
  const out = [
    // 负载原样进包：不剥符号、不压手册页、不重编字节码、不生成调试信息包、不建 build-id 链接。
    "%global __os_install_post %{nil}",
    "%global debug_package %{nil}",
    "%global _build_id_links none",
    `%global _binary_payload ${payloadMacro(facts.payloadCompressor, facts.payloadFlags)}`,
    `%global _binary_filedigest_algorithm ${facts.digestAlgo}`,
    "",
    `Name: ${facts.name}`,
    `Version: ${facts.version}`,
    `Release: ${facts.release}`,
    `Summary: ${specLiteral(facts.summary)}`,
    `License: ${specLiteral(facts.license)}`,
    `URL: ${specLiteral(facts.url)}`,
    // 依赖照主包的写，不让 rpmbuild 自己再扫一遍文件去加。
    "AutoReqProv: no",
    ...facts.requires.map((line) => `Requires: ${specLiteral(line)}`),
    ...facts.recommends.map((line) => `Recommends: ${specLiteral(line)}`),
    ...facts.conflicts.map((line) => `Conflicts: ${specLiteral(line)}`),
    "",
    "%description",
    specLiteral(facts.description),
    "",
    "%install",
    ...installLines,
    "",
    "%files",
    "%defattr(-,root,root,-)",
    ...dirs.map((dir) => `%dir ${specFilePath(dir.path)}`),
    ...files.map((file) => specFilePath(file.path)),
  ];
  for (const [tag, section] of Object.entries(SCRIPT_SECTIONS)) {
    const script = scriptFiles[tag];
    if (!script) continue;
    const interpreter = script.interpreter || DEFAULT_INTERPRETER;
    const file = requireBuildPath("放脚本正文的文件", script.file);
    out.push("", `%${section} -p ${specLiteral(interpreter)} -f ${file}`);
  }
  return `${out.join(LINE_FEED)}${LINE_FEED}`;
}

/** 比两个包里的条目时，一个条目要比的各项写成一句话：类型和权限、属主、大小、内容的摘要。 */
export function describeRpmFile(file) {
  const content = isDir(file) ? "" : ` ${file.size} 字节 ${file.digest}`;
  return `${file.mode.toString(OCTAL)} ${file.owner}:${file.group}${content}`;
}

export function rpmFileName(facts) {
  return `${facts.name}-${facts.version}-${facts.release}.${facts.arch}.rpm`;
}
