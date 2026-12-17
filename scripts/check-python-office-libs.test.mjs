import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import {
  BUNDLED_PYTHON_REL,
  PYTHON_IMPORT_TIMEOUT_MS,
  PYTHON_OFFICE_STATUS,
  bundledPythonPath,
  checkPythonOfficeLibs,
  describePythonOfficeFailure,
  parseMissingModules,
} from "./check-python-office-libs.mjs";

const ROOT = path.join(path.sep, "repo");
const WIN = "win32";
const MAC = "darwin";

function fakeSpawn(result) {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { status: 0, stdout: "", stderr: "", ...result };
  };
  return { spawn, calls };
}

const exists = () => true;

test("按平台定位内置解释器", () => {
  assert.equal(
    bundledPythonPath(WIN, ROOT),
    path.join(ROOT, "src-tauri", "resources", BUNDLED_PYTHON_REL.win32),
  );
  assert.equal(
    bundledPythonPath(MAC, ROOT),
    path.join(ROOT, "src-tauri", "resources", BUNDLED_PYTHON_REL.darwin),
  );
  assert.equal(bundledPythonPath("linux", ROOT), null);
});

test("三件套都能 import 时通过，模块名经 argv 传入并带超时", () => {
  const { spawn, calls } = fakeSpawn({ stdout: "[]\n" });
  const result = checkPythonOfficeLibs({ platform: WIN, root: ROOT, spawn, exists });
  assert.equal(result.status, PYTHON_OFFICE_STATUS.OK);
  assert.equal(describePythonOfficeFailure(result), null);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args.slice(2), [
    "pptx",
    "docx",
    "openpyxl",
    "pypdf",
    "pdfplumber",
    "pypdfium2",
  ]);
  assert.equal(calls[0].opts.timeout, PYTHON_IMPORT_TIMEOUT_MS);
});

test("缺库时按 pip 包名报告并给出安装命令", () => {
  const { spawn } = fakeSpawn({ stdout: 'warning line\n["pptx", "openpyxl"]\n' });
  const result = checkPythonOfficeLibs({ platform: WIN, root: ROOT, spawn, exists });
  assert.equal(result.status, PYTHON_OFFICE_STATUS.LIBS_MISSING);
  assert.deepEqual(result.missing, ["python-pptx", "openpyxl"]);
  const message = describePythonOfficeFailure(result);
  assert.match(message, /python-pptx, openpyxl/);
  assert.match(message, /-m pip install python-pptx python-docx openpyxl/);
});

test("pdf 技能脚本用到的库缺失时同样报告并给出安装命令", () => {
  const { spawn } = fakeSpawn({ stdout: '["pdfplumber", "pypdfium2"]\n' });
  const result = checkPythonOfficeLibs({ platform: WIN, root: ROOT, spawn, exists });
  assert.equal(result.status, PYTHON_OFFICE_STATUS.LIBS_MISSING);
  assert.deepEqual(result.missing, ["pdfplumber", "pypdfium2"]);
  const message = describePythonOfficeFailure(result);
  assert.match(message, /pdfplumber, pypdfium2/);
  assert.match(
    message,
    /-m pip install python-pptx python-docx openpyxl pypdf pdfplumber pypdfium2/,
  );
});

test("解释器不存在时不启动进程", () => {
  const { spawn, calls } = fakeSpawn({ stdout: "[]" });
  const result = checkPythonOfficeLibs({ platform: MAC, root: ROOT, spawn, exists: () => false });
  assert.equal(result.status, PYTHON_OFFICE_STATUS.PYTHON_MISSING);
  assert.equal(calls.length, 0);
  assert.match(describePythonOfficeFailure(result), /内置 Python 缺失/);
});

test("进程失败、超时或输出无法解析都算检查失败", () => {
  const crashed = checkPythonOfficeLibs({
    platform: WIN,
    root: ROOT,
    spawn: fakeSpawn({ status: 1, stderr: "boom" }).spawn,
    exists,
  });
  assert.equal(crashed.status, PYTHON_OFFICE_STATUS.PROBE_FAILED);
  assert.match(crashed.detail, /boom/);

  const timedOut = checkPythonOfficeLibs({
    platform: WIN,
    root: ROOT,
    spawn: fakeSpawn({ status: null, error: new Error("ETIMEDOUT") }).spawn,
    exists,
  });
  assert.equal(timedOut.status, PYTHON_OFFICE_STATUS.PROBE_FAILED);
  assert.match(describePythonOfficeFailure(timedOut), /ETIMEDOUT/);

  const garbage = checkPythonOfficeLibs({
    platform: WIN,
    root: ROOT,
    spawn: fakeSpawn({ stdout: "not json" }).spawn,
    exists,
  });
  assert.equal(garbage.status, PYTHON_OFFICE_STATUS.PROBE_FAILED);
});

test("parseMissingModules 只接受字符串数组", () => {
  assert.deepEqual(parseMissingModules('["docx"]'), ["docx"]);
  assert.equal(parseMissingModules(""), null);
  assert.equal(parseMissingModules("{}"), null);
  assert.equal(parseMissingModules("[1]"), null);
});
