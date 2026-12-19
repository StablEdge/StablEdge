/**
 * 从图形 rpm 改出纯终端 rpm：读主包、写 spec、起 rpmbuild、把新包里的文件和脚本同该有的逐项对一遍。
 * 规则在 terminal-rpm-spec.mjs、terminal-stage.mjs。要 rpm、rpm2cpio、cpio、rpmbuild 四个命令（出包镜像里都有）。
 *
 * rpmbuild 要把主包的文件解到磁盘上再打一遍（装好有几百 MB），工作目录建在放新包的目录底下，
 * 做完不管成没成都删掉；它不在系统的临时目录里，那里在容器里常常是内存盘。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { MAX_TOOL_OUTPUT_BYTES, PKG_KIND, TOOL } from "./package-constants.mjs";
import { listingDifferences, scriptDifferences } from "./terminal-packages.mjs";
import {
  RELATION_QUERIES_REFUSED,
  SCRIPT_SECTIONS,
  UNSUPPORTED_SCRIPT_TAGS,
  describeRpmFile,
  fileQuery,
  infoQuery,
  interpreterQuery,
  parseFiles,
  parseInfo,
  queryLines,
  repackInstallLines,
  repackProblems,
  requireBuildPath,
  rpmAddedFiles,
  rpmFileName,
  rpmSpecText,
  scriptQuery,
  terminalFacts,
} from "./terminal-rpm-spec.mjs";
import { terminalAdditions } from "./terminal-stage.mjs";

const RPMBUILD = "rpmbuild";
/** rpmbuild 的输出只在失败时带进报错，留结尾这么多字：前面是逐个文件的处理记录。 */
const OUTPUT_TAIL_CHARS = 4000;
const MAIN_RPM_MACRO = "se_main_rpm";
/** 包文件直接落在 _rpmdir 下，不按架构再分一层目录。 */
const RPM_FILE_NAME_MACRO = "%%{NAME}-%%{VERSION}-%%{RELEASE}.%%{ARCH}.rpm";
const WORK_DIR_PREFIX = ".repack-rpm-";
const TOP_SUBDIRS = ["BUILD", "RPMS", "SOURCES", "SPECS", "SRPMS"];
const SCRIPT_FILE_MODE = 0o600;
/** rpm 的 FILEDIGESTALGO（RFC 4880 的编号）→ node 的摘要名。 */
const DIGEST_ALGORITHMS = { 1: "md5", 2: "sha1", 8: "sha256", 9: "sha384", 10: "sha512" };
/** 加上的程序各用哪个宏把磁盘上的位置交给 rpmbuild。 */
const SOURCE_MACRO_PREFIX = "se_added_";

function fileDigest(algorithm, file) {
  return createHash(algorithm).update(fs.readFileSync(file)).digest("hex");
}

/** 要加的条目各补上大小和摘要（按主包的摘要算法）。 */
function measuredAdditions(additions, digestAlgo) {
  const algorithm = DIGEST_ALGORITHMS[digestAlgo];
  if (!algorithm) throw new Error(`主包的文件摘要算法编号是 ${digestAlgo}，不认识`);
  return additions.map((addition) => {
    if (addition.type === "link") return addition;
    if (addition.source) {
      const source = requireBuildPath("要加的程序", path.resolve(addition.source));
      if (!fs.statSync(source).isFile()) throw new Error(`${source} 不是文件`);
      return {
        ...addition,
        source,
        size: fs.statSync(source).size,
        digest: fileDigest(algorithm, source),
      };
    }
    const bytes = Buffer.from(addition.content);
    return {
      ...addition,
      size: bytes.length,
      digest: createHash(algorithm).update(bytes).digest("hex"),
    };
  });
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf-8", maxBuffer: MAX_TOOL_OUTPUT_BYTES });
  if (result.error?.code === "ENOENT") {
    throw new Error(`找不到命令 ${command}；改 rpm 要有 rpm、rpm2cpio、cpio、rpmbuild`);
  }
  if (result.error || result.status !== 0) {
    const reason = result.error?.message ?? `exit=${result.status}`;
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
    throw new Error(`${command} 失败（${reason}）：${output.slice(-OUTPUT_TAIL_CHARS)}`);
  }
  return result.stdout;
}

function query(file, ...args) {
  return run(TOOL.RPM, ["-qp", ...args, file]);
}

/** 读一个 rpm 的各项；形状见 terminal-rpm-spec.mjs 的 repackProblems。 */
export function readRpm(file) {
  const scripts = {};
  for (const tag of Object.keys(SCRIPT_SECTIONS)) {
    const body = query(file, "--qf", scriptQuery(tag));
    if (body.trim() === "") continue;
    scripts[tag] = { body, interpreter: query(file, "--qf", interpreterQuery(tag)).trim() };
  }
  return {
    info: parseInfo(query(file, "--qf", infoQuery())),
    requires: queryLines(query(file, "--requires")),
    recommends: queryLines(query(file, "--recommends")),
    refusedRelations: Object.fromEntries(
      Object.entries(RELATION_QUERIES_REFUSED).map(([label, flag]) => [
        label,
        queryLines(query(file, flag)),
      ]),
    ),
    files: parseFiles(query(file, "--qf", fileQuery())),
    scripts,
    unsupportedScripts: UNSUPPORTED_SCRIPT_TAGS.filter(
      (tag) => query(file, "--qf", scriptQuery(tag)).trim() !== "",
    ),
  };
}

/** 脚本正文各写成一个文件，spec 里用 -f 指过去。返回 { 标签: { file, interpreter } }。 */
function writeScriptFiles(scripts, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const written = {};
  for (const [tag, script] of Object.entries(scripts)) {
    const file = path.join(dir, tag.toLowerCase());
    fs.writeFileSync(file, script.body, { mode: SCRIPT_FILE_MODE });
    written[tag] = { file, interpreter: script.interpreter };
  }
  return written;
}

/** 起 rpmbuild：workDir 下的 top/ 是它的工作目录，root/ 是构建根；包打到 outDir。extraDefines 是加上的程序的位置。 */
function rpmbuild({ specFile, workDir, outDir, mainRpm, extraDefines }) {
  const top = path.join(workDir, "top");
  for (const sub of TOP_SUBDIRS) fs.mkdirSync(path.join(top, sub), { recursive: true });
  const defines = {
    _topdir: top,
    _rpmdir: outDir,
    _rpmfilename: RPM_FILE_NAME_MACRO,
    [MAIN_RPM_MACRO]: mainRpm,
    ...extraDefines,
  };
  const args = ["-bb", specFile, "--buildroot", path.join(workDir, "root")];
  for (const [name, value] of Object.entries(defines)) args.push("--define", `${name} ${value}`);
  run(RPMBUILD, args);
}

/**
 * 从 mainRpm 改出纯终端包，放到 outDir。programs 是 { 包里的路径: 磁盘上的文件 }（宿主、客户端）。
 * 返回 { file, removed, added, kept }：removed 是去掉的条目，added 是加上的条目，kept 是新包的条数。
 * 主包不是能照这个办法改的样子、打不出来、打出来的和该有的对不上，都抛错，outDir 里不留下对不上的包。
 */
export function buildTerminalRpm({ mainRpm, outDir, programs }) {
  const source = requireBuildPath("主包的路径", path.resolve(mainRpm));
  const target = requireBuildPath("放新包的目录", path.resolve(outDir));
  const main = readRpm(source);
  const problems = repackProblems(main);
  if (problems.length > 0) throw new Error(`这个 rpm 不能照现在的办法改：${problems.join("；")}`);
  const additions = measuredAdditions(
    terminalAdditions(PKG_KIND.RPM, programs),
    main.info.digestAlgo,
  );
  const sourceMacros = {};
  const extraDefines = {};
  additions
    .filter((addition) => addition.source)
    .forEach((addition, index) => {
      const macro = `${SOURCE_MACRO_PREFIX}${index}`;
      sourceMacros[addition.path] = macro;
      extraDefines[macro] = addition.source;
    });
  const facts = terminalFacts(main, rpmAddedFiles(additions));
  const file = path.join(target, rpmFileName(facts));
  if (file === source) throw new Error("新包会盖掉主包，换一个目录放");
  fs.mkdirSync(target, { recursive: true });
  const workDir = fs.mkdtempSync(path.join(target, WORK_DIR_PREFIX));
  let finished = false;
  try {
    const specFile = path.join(workDir, `${facts.name}.spec`);
    const scriptFiles = writeScriptFiles(facts.scripts, path.join(workDir, "scripts"));
    const installLines = repackInstallLines(MAIN_RPM_MACRO, { additions, sourceMacros });
    fs.writeFileSync(specFile, rpmSpecText(facts, { installLines, scriptFiles }));
    fs.rmSync(file, { force: true });
    rpmbuild({ specFile, workDir, outDir: target, mainRpm: source, extraDefines });
    if (!fs.existsSync(file)) throw new Error(`rpmbuild 没有打出 ${file}`);
    const built = readRpm(file);
    const differences = [
      ...listingDifferences(facts.files, built.files, describeRpmFile),
      ...scriptDifferences(facts.scripts, built.scripts),
    ];
    if (differences.length > 0) throw new Error(`新包和该留的对不上：${differences.join("；")}`);
    finished = true;
    return { file, removed: facts.removedFiles, added: facts.addedFiles, kept: facts.files.length };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
    if (!finished) fs.rmSync(file, { force: true });
  }
}
