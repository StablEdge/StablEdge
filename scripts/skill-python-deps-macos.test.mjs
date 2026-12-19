// mac 分支（保护清单 §64）：内置技能 Python 依赖在 macOS 上的约束改钉与交叉安装。
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { pipInstallArgs, withPlatformPipArgs } from "./install-skill-python-deps.mjs";
import { resolveMacosTarget } from "./macos-target.mjs";
import {
  applyConstraintOverrides,
  crossPipArgs,
  duplicateDistInfos,
  finishMacosCrossInstall,
  planMacosSkillPipInstall,
} from "./skill-python-deps-macos.mjs";

const ARM = resolveMacosTarget({ env: {}, nodeArch: "arm64" });
const INTEL_CROSS = resolveMacosTarget({
  env: { STABLEDGE_MACOS_TARGET: "x86_64" },
  nodeArch: "arm64",
});
const INTEL_NATIVE = resolveMacosTarget({ env: {}, nodeArch: "x64" });
const CONSTRAINTS = "/repo/scripts/skill-python-deps.constraints.txt";
const PY_DIR = "/repo/src-tauri/resources/python";
const BASE = withPlatformPipArgs(
  "darwin",
  pipInstallArgs(["/repo/a/requirements.txt"], CONSTRAINTS),
);

function plan(target, extra = {}) {
  const written = new Map();
  const result = planMacosSkillPipInstall({
    python: `${PY_DIR}/bin/python3`,
    args: BASE,
    constraintsFile: CONSTRAINTS,
    pythonDir: PY_DIR,
    target,
    env: {},
    readFile: () => "# 注释\ncffi==2.1.1\ncryptography==50.0.2\nlxml==6.1.3\n",
    writeFile: (p, s) => written.set(p, s),
    tmpDir: "/tmp/t",
    ...extra,
  });
  return { result, written };
}

test("约束改钉：只换目标包那一行，注释与其它行不动；规范化包名比较；原文件没有的追加", () => {
  const text = "# x\nCryptography==50.0.2\nlxml==6.1.3";
  assert.equal(
    applyConstraintOverrides(text, { cryptography: "48.0.1" }),
    "# x\nCryptography==48.0.1  # mac 分支 §64：macOS x86_64 改钉\nlxml==6.1.3",
  );
  assert.match(
    applyConstraintOverrides("lxml==6.1.3", { cryptography: "48.0.1" }),
    /\ncryptography==48\.0\.1 /,
  );
});

test("arm 本机：参数原样，不写临时约束", () => {
  const { result, written } = plan(ARM);
  assert.deepEqual(result.args, BASE);
  assert.equal(result.python, `${PY_DIR}/bin/python3`);
  assert.equal(result.cross, false);
  assert.equal(result.cleanupBin, null);
  assert.equal(written.size, 0);
});

test("Intel 本机：随包解释器照旧，约束换成改钉后的临时文件", () => {
  const { result, written } = plan(INTEL_NATIVE);
  const tmp = "/tmp/t/stabledge-skill-constraints-x86_64.txt";
  assert.equal(result.python, `${PY_DIR}/bin/python3`);
  assert.equal(result.cross, false);
  assert.equal(result.args[result.args.indexOf("-c") + 1], tmp);
  assert.match(written.get(tmp), /^cryptography==48\.0\.1 /m);
  assert.doesNotMatch(written.get(tmp), /50\.0\.2/);
});

test("arm 交叉编 Intel：本机 python3 + 目标平台 wheel 解进随包 site-packages，去掉 --break-system-packages", () => {
  const { result } = plan(INTEL_CROSS);
  const site = path.join(PY_DIR, "lib", "python3.12", "site-packages");
  assert.equal(result.python, "python3");
  assert.equal(result.cross, true);
  assert.equal(result.cleanupBin, path.join(site, "bin"));
  assert.ok(!result.args.includes("--break-system-packages"));
  const at = result.args.indexOf("install");
  assert.deepEqual(result.args.slice(at + 1, at + 14), [
    "--platform",
    "macosx_13_0_x86_64",
    "--implementation",
    "cp",
    "--python-version",
    "3.12",
    "--abi",
    "cp312",
    "--target",
    site,
    "--upgrade",
    "--no-input",
    "--disable-pip-version-check",
  ]);
  assert.ok(result.args.includes("--only-binary=:all:"));
  assert.equal(
    result.args[result.args.indexOf("-c") + 1],
    "/tmp/t/stabledge-skill-constraints-x86_64.txt",
  );
});

test("交叉安装的解释器可用环境变量指定", () => {
  const { result } = plan(INTEL_CROSS, {
    env: { STABLEDGE_CROSS_PIP_PYTHON: " /x/venv/bin/python " },
  });
  assert.equal(result.python, "/x/venv/bin/python");
});

test("crossPipArgs 只在 install 后插入一次", () => {
  const args = crossPipArgs(["-m", "pip", "install", "-r", "r.txt"], INTEL_CROSS, "/s");
  assert.equal(args.filter((a) => a === "--target").length, 1);
  assert.deepEqual(args.slice(0, 3), ["-m", "pip", "install"]);
  assert.deepEqual(args.slice(-2), ["-r", "r.txt"]);
});

test("残留旧 dist-info 判重（规范化包名）", () => {
  assert.deepEqual(
    duplicateDistInfos([
      "pypdfium2-5.11.0.dist-info",
      "pypdfium2-5.14.0.dist-info",
      "pdfminer_six-20260107.dist-info",
      "lxml",
      "PyYAML-6.0.3.dist-info",
    ]),
    ["pypdfium2"],
  );
  assert.deepEqual(duplicateDistInfos(["pdfminer.six-1.dist-info", "pdfminer_six-2.dist-info"]), [
    "pdfminer-six",
  ]);
});

test("交叉安装收尾：删 bin/，有重复 dist-info 时报问题", () => {
  const removed = [];
  const ok = finishMacosCrossInstall("/s/bin", {
    rm: (p) => removed.push(p),
    readdir: () => ["lxml-6.1.3.dist-info"],
  });
  assert.equal(ok, null);
  assert.deepEqual(removed, ["/s/bin"]);
  const bad = finishMacosCrossInstall("/s/bin", {
    rm: () => {},
    readdir: () => ["a-1.dist-info", "a-2.dist-info"],
  });
  assert.match(bad, /多份 dist-info：a/);
});
