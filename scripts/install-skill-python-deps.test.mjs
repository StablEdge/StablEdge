import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { bundledPythonPath } from "./check-python-office-libs.mjs";
import {
  BUILTIN_SKILLS_REL,
  PIP_INSTALL_ARGS,
  SKILL_CONSTRAINTS_REL,
  SKILL_REQUIREMENTS_FILE,
  collectSkillRequirementFiles,
  installSkillPythonDeps,
  pipInstallArgs,
  withPlatformPipArgs,
} from "./install-skill-python-deps.mjs";

const ROOT = path.join(path.sep, "repo");
const WIN = "win32";
const SKILLS = path.join(ROOT, BUILTIN_SKILLS_REL);
const req = (skill) => path.join(SKILLS, skill, SKILL_REQUIREMENTS_FILE);

/** 假目录：`dirs` 是技能目录名，`declared` 是其中放了声明文件的技能。 */
function fakeTree(dirs, declared, extraFiles = []) {
  const entries = [
    ...dirs.map((name) => ({ name, isDirectory: () => true })),
    ...extraFiles.map((name) => ({ name, isDirectory: () => false })),
  ];
  const existing = new Set([bundledPythonPath(WIN, ROOT), ...declared.map(req)]);
  return {
    readdir: () => entries,
    exists: (p) => existing.has(p),
  };
}

function fakeSpawn(result = {}) {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { status: 0, ...result };
  };
  return { spawn, calls };
}

test("只收有声明文件的技能目录，按技能名排序，忽略普通文件", () => {
  const io = fakeTree(["xlsx", "pdf", "stabledge", "docx"], ["xlsx", "pdf", "docx"], ["README.md"]);
  assert.deepEqual(collectSkillRequirementFiles(ROOT, io), [req("docx"), req("pdf"), req("xlsx")]);
});

test("pip 参数：每个声明一个 -r，约束文件一个 -c，只装二进制轮子", () => {
  const args = pipInstallArgs([req("a"), req("b")], "c.txt");
  assert.deepEqual(args, [...PIP_INSTALL_ARGS, "-r", req("a"), "-r", req("b"), "-c", "c.txt"]);
  assert.ok(args.includes("--only-binary=:all:"));
});

test("用内置解释器安装，隐藏窗口", () => {
  const io = fakeTree(["pdf", "docx"], ["pdf", "docx"]);
  const { spawn, calls } = fakeSpawn();
  const result = installSkillPythonDeps({ platform: WIN, root: ROOT, spawn, ...io });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, bundledPythonPath(WIN, ROOT));
  assert.deepEqual(
    calls[0].args,
    pipInstallArgs([req("docx"), req("pdf")], path.join(ROOT, SKILL_CONSTRAINTS_REL)),
  );
  assert.equal(calls[0].opts.windowsHide, true);
});

test("内置解释器缺失时失败，不调用 pip", () => {
  const io = fakeTree(["pdf"], ["pdf"]);
  const { spawn, calls } = fakeSpawn();
  const result = installSkillPythonDeps({
    platform: WIN,
    root: ROOT,
    spawn,
    readdir: io.readdir,
    exists: () => false,
  });
  assert.equal(result.ok, false);
  assert.equal(calls.length, 0);
});

test("不支持的平台没有内置解释器，失败", () => {
  const io = fakeTree(["pdf"], ["pdf"]);
  const { spawn, calls } = fakeSpawn();
  assert.equal(installSkillPythonDeps({ platform: "linux", root: ROOT, spawn, ...io }).ok, false);
  assert.equal(calls.length, 0);
});

test("没有任何声明时跳过安装", () => {
  const io = fakeTree(["stabledge"], []);
  const { spawn, calls } = fakeSpawn();
  assert.equal(installSkillPythonDeps({ platform: WIN, root: ROOT, spawn, ...io }).ok, true);
  assert.equal(calls.length, 0);
});

test("mac 分支：darwin 加 --break-system-packages（紧跟 install），Windows 不变", () => {
  const args = pipInstallArgs([req("pdf")], path.join(ROOT, SKILL_CONSTRAINTS_REL));
  assert.deepEqual(withPlatformPipArgs(WIN, args), args);
  const mac = withPlatformPipArgs("darwin", args);
  assert.equal(mac.length, args.length + 1);
  assert.equal(mac[mac.indexOf("install") + 1], "--break-system-packages");
  assert.deepEqual(
    mac.filter((arg) => arg !== "--break-system-packages"),
    args,
  );
});

test("pip 失败或起不来都算失败", () => {
  const io = fakeTree(["pdf"], ["pdf"]);
  for (const result of [{ status: 1 }, { status: null, error: new Error("spawn failed") }]) {
    const { spawn } = fakeSpawn(result);
    assert.equal(installSkillPythonDeps({ platform: WIN, root: ROOT, spawn, ...io }).ok, false);
  }
});
