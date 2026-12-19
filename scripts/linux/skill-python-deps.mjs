/**
 * 内置技能声明的 Python 依赖（约定见 docs/builtin-skill-python-deps.md，声明由桌面那边维护）：读各技能
 * 目录的 requirements.txt 和约束文件，给预装库锁清单的生成（lock-python-libs.mjs）和核对
 * （runtimes-check.mjs）用。
 *
 * Linux 不用 scripts/install-skill-python-deps.mjs 装：它不带哈希，轮子按打包机的 glibc 挑。预装库照旧
 * 只按 python-libs.lock.txt 装，这里只保证锁清单的名单和版本跟声明是同一份——技能改了依赖而锁清单
 * 没重新生成，打包第 3 步就停。
 *
 * 声明还没合进来的树上（没有技能目录、没有约束文件）读出来是空的，名单退回 check-python-office-libs.mjs
 * 那几个库，版本不钉。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PYTHON_OFFICE_LIBS } from "../check-python-office-libs.mjs";
import { normalizeName } from "./python-libs-core.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** 下面三个和 scripts/install-skill-python-deps.mjs 里的同名常量同值（那个文件在时由单测比对）。 */
export const BUILTIN_SKILLS_REL = path.join("python", "app", "skills", "builtin");
export const SKILL_REQUIREMENTS_FILE = "requirements.txt";
export const SKILL_CONSTRAINTS_REL = path.join("scripts", "skill-python-deps.constraints.txt");

export const PIP_CONSTRAINT_FLAG = "--constraint";

const COMMENT_MARK = "#";
const PIN_OPERATOR = "==";
/** 约定只许写「名字==版本」：范围、环境标记、-r 引用都不认，认了锁清单就不止一种解法。 */
const PIN_SPEC = /^([A-Za-z0-9][A-Za-z0-9._-]*)==([A-Za-z0-9][A-Za-z0-9._+!-]*)$/;
/** 行尾注释里的「import: 模块名」，多个用逗号分开。 */
const IMPORT_NOTE = /^import:\s*(.+)$/;
const IMPORT_SEP = ",";
/** 模块名要原样放进 python -c "import …"，只认标识符和点。 */
const MODULE_NAME = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const CONSTRAINTS_SOURCE = "约束文件";

function importModules(note, where) {
  const match = IMPORT_NOTE.exec(note);
  if (!match) return [];
  const modules = match[1]
    .split(IMPORT_SEP)
    .map((name) => name.trim())
    .filter(Boolean);
  const bad = modules.filter((name) => !MODULE_NAME.test(name));
  if (bad.length > 0) throw new Error(`${where} 的 import 注释里不是模块名：${bad.join("、")}`);
  return modules;
}

/**
 * 声明文件或约束文件的文本 → [{ pip, name, version, modules }]。空行和整行注释跳过，其余每一行都必须是
 * 「名字==版本」，看不懂的报出行号，不悄悄跳过。pip 是原样的写法，name 是规范写法（比对用）。
 */
export function parsePins(text, label) {
  const pins = [];
  String(text)
    .split(/\r?\n/)
    .forEach((raw, index) => {
      const [spec, ...note] = raw.split(COMMENT_MARK);
      const trimmed = spec.trim();
      if (!trimmed) return;
      const where = `${label} 第 ${index + 1} 行`;
      const match = PIN_SPEC.exec(trimmed);
      if (!match) throw new Error(`${where}不是「名字${PIN_OPERATOR}版本」：${trimmed}`);
      pins.push({
        pip: match[1],
        name: normalizeName(match[1]),
        version: match[2],
        modules: importModules(note.join(COMMENT_MARK).trim(), where),
      });
    });
  return pins;
}

/**
 * 读仓库里的声明：{ declared, constraints, constraintsPath }。declared 每项多一个 skill（哪个技能声明的），
 * 按技能名排序；约束文件不在时 constraintsPath 是 null。
 */
export function readSkillPythonDeps(root = REPO_ROOT) {
  const skillsDir = path.join(root, BUILTIN_SKILLS_REL);
  const skills = fs.existsSync(skillsDir)
    ? fs
        .readdirSync(skillsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
    : [];
  const declared = skills.flatMap((skill) => {
    const file = path.join(skillsDir, skill, SKILL_REQUIREMENTS_FILE);
    if (!fs.existsSync(file)) return [];
    const label = path.join(BUILTIN_SKILLS_REL, skill, SKILL_REQUIREMENTS_FILE);
    return parsePins(fs.readFileSync(file, "utf-8"), label).map((pin) => ({ ...pin, skill }));
  });
  const constraintsPath = path.join(root, SKILL_CONSTRAINTS_REL);
  const hasConstraints = fs.existsSync(constraintsPath);
  return {
    declared,
    constraints: hasConstraints
      ? parsePins(fs.readFileSync(constraintsPath, "utf-8"), SKILL_CONSTRAINTS_REL)
      : [],
    constraintsPath: hasConstraints ? constraintsPath : null,
  };
}

/**
 * 每个包钉在哪个版本：{ pins: Map(规范名 → 版本), problems }。同一个包在两处钉了不同的版本记进 problems
 *（pip 也会报，这里先报是为了不用联网就能看出来）。
 */
export function pinnedVersions({ declared, constraints }) {
  const pins = new Map();
  const sources = new Map();
  const problems = [];
  const all = [
    ...declared.map((pin) => ({ ...pin, source: `技能 ${pin.skill}` })),
    ...constraints.map((pin) => ({ ...pin, source: CONSTRAINTS_SOURCE })),
  ];
  for (const pin of all) {
    const seen = pins.get(pin.name);
    if (seen === undefined) {
      pins.set(pin.name, pin.version);
      sources.set(pin.name, pin.source);
    } else if (seen !== pin.version) {
      problems.push(
        `${pin.name} 钉了两个版本：${seen}（${sources.get(pin.name)}）和 ${pin.version}（${pin.source}）`,
      );
    }
  }
  return { pins, problems };
}

function defaultModule(pip) {
  return pip.replace(/[-.]+/g, "_");
}

/**
 * 锁清单的顶层名单：[{ pip, modules }]。原来那几个库在前、顺序不变（锁清单的 diff 只反映真正的变化），
 * 技能多声明的按名字排在后面。modules 是装好以后要能导入的模块：名单里写的，加声明里注的；声明没注的
 * 新库按约定导入名和发行名相同。
 */
export function topLevelLibs(officeLibs, declared) {
  const libs = officeLibs.map((lib) => ({ pip: lib.pip, modules: [lib.module] }));
  const sorted = [...declared].sort((a, b) => a.name.localeCompare(b.name, "en"));
  for (const pin of sorted) {
    let lib = libs.find((known) => normalizeName(known.pip) === pin.name);
    if (!lib) {
      lib = { pip: pin.pip, modules: pin.modules.length > 0 ? [] : [defaultModule(pin.pip)] };
      libs.push(lib);
    }
    for (const module of pin.modules) {
      if (!lib.modules.includes(module)) lib.modules.push(module);
    }
  }
  return libs;
}

/** 交给 pip 解析的顶层要求：钉了版本的写「名字==版本」，没钉的只写名字（取当时的最新版）。 */
export function requirementSpecs(libs, pins) {
  return libs.map((lib) => {
    const version = pins.get(normalizeName(lib.pip));
    return version === undefined ? lib.pip : `${lib.pip}${PIN_OPERATOR}${version}`;
  });
}

/** 锁清单里哪些包的版本和钉的不一样；都一样返回空数组。约束文件里钉了、锁清单里没有的包不算问题。 */
export function versionProblems(entries, pins) {
  return entries
    .filter((entry) => pins.has(entry.name) && pins.get(entry.name) !== entry.version)
    .map(
      (entry) =>
        `${entry.name} 锁的是 ${entry.version}，技能声明或约束文件钉的是 ${pins.get(entry.name)}`,
    );
}

/**
 * 这棵树上预装库该是什么样：{ libs, pins, constraintsPath }。声明读不懂或自相矛盾时抛错，由调用方按
 * 「锁清单不能用」处理。
 */
export function loadPythonLibsPlan(root = REPO_ROOT, officeLibs = PYTHON_OFFICE_LIBS) {
  const deps = readSkillPythonDeps(root);
  const { pins, problems } = pinnedVersions(deps);
  if (problems.length > 0) {
    throw new Error(`技能的 Python 依赖声明自相矛盾：${problems.join("；")}`);
  }
  return {
    libs: topLevelLibs(officeLibs, deps.declared),
    pins,
    constraintsPath: deps.constraintsPath,
  };
}
