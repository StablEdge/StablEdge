import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import {
  NODE_EVAL_CHECK,
  NODE_EVAL_OK,
  PYTHON_IMPORT_CHECK,
  PYTHON_IMPORT_OK,
} from "./package-probes.mjs";
import { AFTER_FREEZE_OMIT_RULES } from "./runtimes-constants.mjs";
import {
  PYTHON_SMOKE_ENV,
  STRIP_ARGS,
  STRIP_COMMAND,
  slimPlan,
  smokeProblem,
} from "./slim-runtimes.mjs";

const REPO = path.resolve("/repo");
const RESOURCES = path.join(REPO, "src-tauri", "resources");
const PYTHON3 = path.join(RESOURCES, "python", "bin", "python3");
const NODE = path.join(RESOURCES, "node", "bin", "node");

test("去文件：只做冻结之后那张表里有规则的运行时（现在只有 Python），目录是资源目录下各自的位置", () => {
  const { omit } = slimPlan(REPO);
  assert.deepEqual(omit, [
    {
      name: "python",
      targetDir: path.join(RESOURCES, "python"),
      rules: AFTER_FREEZE_OMIT_RULES.python,
    },
  ]);
});

test("去符号：只去 node；python3 是上游去过符号的，再 strip 会把它弄得起不来（12-03 p1203c），不能进名单", () => {
  const { strip } = slimPlan(REPO);
  assert.deepEqual(strip, [NODE]);
  assert.ok(!strip.includes(PYTHON3));
  assert.equal(STRIP_COMMAND, "strip");
  assert.deepEqual(STRIP_ARGS, ["--strip-all"]);
});

test("冒烟：和装后检查同一句、核同一行；Python 不写字节码缓存、不读用户的库", () => {
  const [python, node] = slimPlan(REPO).smoke;
  assert.equal(python.command, PYTHON3);
  assert.deepEqual(python.args, ["-c", PYTHON_IMPORT_CHECK]);
  assert.equal(python.expect, PYTHON_IMPORT_OK);
  assert.deepEqual(python.env, PYTHON_SMOKE_ENV);
  assert.equal(PYTHON_SMOKE_ENV.PYTHONDONTWRITEBYTECODE, "1");
  assert.equal(node.command, NODE);
  assert.deepEqual(node.args, ["-e", NODE_EVAL_CHECK]);
  assert.equal(node.expect, NODE_EVAL_OK);
});

test("冒烟结果：退出 0 且打出那一行才算过；起不来、非 0、打得不对都带原因报出来", () => {
  const [smoke] = slimPlan(REPO).smoke;
  assert.equal(smokeProblem(smoke, { status: 0, stdout: `${PYTHON_IMPORT_OK}\n` }), null);
  assert.match(
    smokeProblem(smoke, { status: 1, stdout: "", stderr: "ImportError: libssl.so.3" }),
    /exit=1.*标准错误：ImportError: libssl\.so\.3/,
  );
  assert.match(smokeProblem(smoke, { status: 0, stdout: "other" }), /实际 "other"/);
  assert.match(
    smokeProblem(smoke, { status: null, error: new Error("spawn ENOENT") }),
    /spawn ENOENT/,
  );
});
