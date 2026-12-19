import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { PYTHON_OFFICE_LIBS } from "../check-python-office-libs.mjs";
import { parseLock } from "./python-libs-core.mjs";
import { PYTHON_LIBS_LOCK_PATH, checkPythonLibsLock } from "./runtimes-check.mjs";
import { EXIT } from "./runtimes-constants.mjs";
import { PrepareError } from "./runtimes-core.mjs";
import {
  BUILTIN_SKILLS_REL,
  SKILL_CONSTRAINTS_REL,
  SKILL_REQUIREMENTS_FILE,
  loadPythonLibsPlan,
  parsePins,
  pinnedVersions,
  readSkillPythonDeps,
  requirementSpecs,
  topLevelLibs,
  versionProblems,
} from "./skill-python-deps.mjs";

const DESKTOP_INSTALLER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "install-skill-python-deps.mjs",
);
const OFFICE = [
  { pip: "python-docx", module: "docx" },
  { pip: "pypdf", module: "pypdf" },
];
const SHA = "a".repeat(64);

function tree(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "skill-python-deps-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return root;
}

function requirementsOf(skill) {
  return path.join(BUILTIN_SKILLS_REL, skill, SKILL_REQUIREMENTS_FILE);
}

function declaredBy(skill, text) {
  return parsePins(text, skill).map((pin) => ({ ...pin, skill }));
}

test("读声明：名字==版本，行尾 import 注释给出导入名；空行和注释跳过", () => {
  const pins = parsePins(
    "# 头\n\npython-docx==1.2.0  # import: docx\r\nPyYAML==6.0.3 # import: yaml, _yaml\npypdf==6.21.4\n",
    "x.txt",
  );
  assert.deepEqual(pins, [
    { pip: "python-docx", name: "python-docx", version: "1.2.0", modules: ["docx"] },
    { pip: "PyYAML", name: "pyyaml", version: "6.0.3", modules: ["yaml", "_yaml"] },
    { pip: "pypdf", name: "pypdf", version: "6.21.4", modules: [] },
  ]);
});

test("读声明：范围、环境标记、-r 引用、不像模块名的 import 都报出文件和行号", () => {
  assert.throws(() => parsePins("pypdf>=6\n", "a.txt"), /a\.txt 第 1 行不是「名字==版本」/);
  assert.throws(() => parsePins("\n-r other.txt\n", "a.txt"), /a\.txt 第 2 行/);
  assert.throws(() => parsePins('pypdf==6.21.4; python_version < "3.13"\n', "a.txt"), /第 1 行/);
  assert.throws(() => parsePins("pypdf==6.21.4 # import: os; x\n", "a.txt"), /不是模块名/);
});

test("读仓库：只收有声明文件的技能目录，按技能名排序；约束文件不在时路径是 null", (t) => {
  const root = tree(t, {
    [requirementsOf("xlsx")]: "openpyxl==3.1.5\n",
    [requirementsOf("docx")]: "python-docx==1.2.0  # import: docx\n",
    [path.join(BUILTIN_SKILLS_REL, "empty", "SKILL.md")]: "x",
    [path.join(BUILTIN_SKILLS_REL, "README.md")]: "x",
  });
  const deps = readSkillPythonDeps(root);
  assert.deepEqual(
    deps.declared.map((pin) => [pin.skill, pin.name, pin.version]),
    [
      ["docx", "python-docx", "1.2.0"],
      ["xlsx", "openpyxl", "3.1.5"],
    ],
  );
  assert.deepEqual(deps.constraints, []);
  assert.equal(deps.constraintsPath, null);
  const withConstraints = tree(t, { [SKILL_CONSTRAINTS_REL]: "lxml==6.1.3\n" });
  const constrained = readSkillPythonDeps(withConstraints);
  assert.deepEqual(constrained.declared, []);
  assert.equal(constrained.constraintsPath, path.join(withConstraints, SKILL_CONSTRAINTS_REL));
  assert.equal(constrained.constraints[0].version, "6.1.3");
});

test("没有技能目录的树：读出来是空的，名单就是原来那几个库，一个版本都不钉", (t) => {
  const plan = loadPythonLibsPlan(tree(t, {}), OFFICE);
  assert.deepEqual(plan.libs, [
    { pip: "python-docx", modules: ["docx"] },
    { pip: "pypdf", modules: ["pypdf"] },
  ]);
  assert.equal(plan.pins.size, 0);
  assert.equal(plan.constraintsPath, null);
  assert.deepEqual(requirementSpecs(plan.libs, plan.pins), ["python-docx", "pypdf"]);
});

test("名单：原来的库在前、顺序不变，技能多声明的按名字排在后面；导入名并上声明里注的", () => {
  const declared = [
    ...declaredBy("pdf", "pypdf==6.21.4\nopenpyxl==3.1.5\n"),
    ...declaredBy("skill-creator", "PyYAML==6.0.3  # import: yaml\n"),
    ...declaredBy("xlsx", "openpyxl==3.1.5\n"),
    ...declaredBy("docx", "python-docx==1.2.0  # import: docx\n"),
  ];
  const libs = topLevelLibs(OFFICE, declared);
  assert.deepEqual(libs, [
    { pip: "python-docx", modules: ["docx"] },
    { pip: "pypdf", modules: ["pypdf"] },
    { pip: "openpyxl", modules: ["openpyxl"] },
    { pip: "PyYAML", modules: ["yaml"] },
  ]);
  const { pins, problems } = pinnedVersions({
    declared,
    constraints: parsePins("lxml==6.1.3\nXlsxWriter==3.3.1\n", "c"),
  });
  assert.deepEqual(problems, []);
  assert.deepEqual(requirementSpecs(libs, pins), [
    "python-docx==1.2.0",
    "pypdf==6.21.4",
    "openpyxl==3.1.5",
    "PyYAML==6.0.3",
  ]);
  assert.equal(pins.get("xlsxwriter"), "3.3.1");
});

test("同一个包钉了两个版本：说出是哪两处；loadPythonLibsPlan 直接抛错", (t) => {
  const root = tree(t, {
    [requirementsOf("pdf")]: "openpyxl==3.1.5\n",
    [requirementsOf("xlsx")]: "openpyxl==3.1.4\n",
    [SKILL_CONSTRAINTS_REL]: "Openpyxl==3.1.5\n",
  });
  const { problems } = pinnedVersions(readSkillPythonDeps(root));
  assert.deepEqual(problems, ["openpyxl 钉了两个版本：3.1.5（技能 pdf）和 3.1.4（技能 xlsx）"]);
  assert.throws(() => loadPythonLibsPlan(root, OFFICE), /自相矛盾：openpyxl 钉了两个版本/);
});

test("锁清单的版本要等于钉的：不一样的报出两边的版本；约束里钉了而锁里没有的包不算", () => {
  const pins = new Map([
    ["pypdf", "6.21.4"],
    ["lxml", "6.1.3"],
    ["not-installed-here", "1.0"],
  ]);
  const entry = (name, version) => ({ name, version, sha256: SHA, file: "" });
  assert.deepEqual(versionProblems([entry("pypdf", "6.21.4"), entry("pip-only", "1")], pins), []);
  assert.deepEqual(versionProblems([entry("pypdf", "7.1.1"), entry("lxml", "6.1.3")], pins), [
    "pypdf 锁的是 7.1.1，技能声明或约束文件钉的是 6.21.4",
  ]);
});

test("打包前的清单检查：技能多声明了库、钉的版本和锁的不一样，都按「锁文件不完整」停下", (t) => {
  const isLockInvalid = (err) => err instanceof PrepareError && err.code === EXIT.LOCK_INVALID;
  const lockText = fs.readFileSync(PYTHON_LIBS_LOCK_PATH, "utf-8");
  const locked = parseLock(lockText).find((entry) => entry.name === "openpyxl");
  const same = tree(t, { [requirementsOf("xlsx")]: `openpyxl==${locked.version}\n` });
  assert.doesNotThrow(() => checkPythonLibsLock(undefined, loadPythonLibsPlan(same)));
  const moved = tree(t, { [requirementsOf("xlsx")]: "openpyxl==0.0.1\n" });
  assert.throws(
    () => checkPythonLibsLock(undefined, loadPythonLibsPlan(moved)),
    (err) => isLockInvalid(err) && /openpyxl 锁的是 .*钉的是 0\.0\.1/.test(err.message),
  );
  const added = tree(t, { [requirementsOf("x")]: "not-in-the-lock==1.0\n" });
  assert.throws(
    () => checkPythonLibsLock(undefined, loadPythonLibsPlan(added)),
    (err) => isLockInvalid(err) && /清单里没有 not-in-the-lock/.test(err.message),
  );
});

test("仓库里的声明和锁清单对得上：读得出来、不矛盾，名单里的库都在锁里且版本相等", () => {
  const plan = loadPythonLibsPlan();
  for (const lib of PYTHON_OFFICE_LIBS) {
    const known = plan.libs.find((candidate) => candidate.pip === lib.pip);
    assert.ok(known?.modules.includes(lib.module), lib.pip);
  }
  assert.doesNotThrow(() => checkPythonLibsLock());
});

test("目录名、文件名和桌面那边装依赖的脚本用的是同一组（那个脚本合进来以后才比）", async (t) => {
  if (!fs.existsSync(DESKTOP_INSTALLER)) {
    t.skip("scripts/install-skill-python-deps.mjs 还不在这棵树上");
    return;
  }
  const desktop = await import(pathToFileURL(DESKTOP_INSTALLER).href);
  assert.equal(BUILTIN_SKILLS_REL, desktop.BUILTIN_SKILLS_REL);
  assert.equal(SKILL_REQUIREMENTS_FILE, desktop.SKILL_REQUIREMENTS_FILE);
  assert.equal(SKILL_CONSTRAINTS_REL, desktop.SKILL_CONSTRAINTS_REL);
});
