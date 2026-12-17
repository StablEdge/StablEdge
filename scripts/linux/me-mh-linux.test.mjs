import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { MH_BUNDLE_REL } from "../me-mh-bundle.mjs";
import { TASK, buildSteps } from "./build-packages-core.mjs";
import { LINUX_PRODUCT, linuxProduct } from "./linux-product.mjs";
import {
  MANYLINUX_LOCK,
  ME_BASE_CONSTRAINTS,
  MH_SIDECAR_ENV,
  resolveMhSidecarEnv,
} from "./me-mh-linux.mjs";
import {
  PIP_CONSTRAINT_ENV,
  constraintsPath,
  parseConstraints,
} from "./sidecar-constraints-core.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const OFFICIAL = linuxProduct(LINUX_PRODUCT.OFFICIAL);
const ME = linuxProduct(LINUX_PRODUCT.ME);
const WHEEL = "stabledge_mh-0.1.0-py3-none-any.whl";
const COLLECT = ["stabledge_mh", "openai", "google.genai"];
const MANIFEST = { mh_version: "0.1.0+abc", mh_commit: "abc" };
const LANG_PREFIXES = ME.forbiddenPythonDists;

/** 一个只有 manylinux 锁的组件目录；verify 换成桩，给出 verifyMhBundle 的结果。 */
function fixture({ manylinux = true, failures = [] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "me-mh-linux-"));
  const dir = path.join(root, MH_BUNDLE_REL);
  fs.mkdirSync(dir, { recursive: true });
  if (manylinux) fs.writeFileSync(path.join(dir, MANYLINUX_LOCK), "");
  const verify = () => ({
    present: true,
    failures,
    manifest: MANIFEST,
    wheelPath: path.join(dir, WHEEL),
    requirementsPath: path.join(dir, "requirements.lock.txt"),
    collect: COLLECT,
  });
  return { root, dir, verify };
}

function freezeEnv(product, mhSidecarEnv) {
  const steps = buildSteps({
    repoRoot: REPO_ROOT,
    node: "/opt/node/bin/node",
    cacheDir: null,
    version: "0.1.0",
    rpmRelease: {},
    updater: { enabled: false },
    updaterOverride: null,
    artifacts: {},
    env: {},
    product,
    mhSidecarEnv,
  });
  const task = steps
    .flatMap((step) => step.tasks)
    .find((item) => item.kind === TASK.RUN && item.label === "python build.py");
  return task;
}

test("官方版不带本地模型组件：不查目录、不多给变量", () => {
  const missing = fs.mkdtempSync(path.join(os.tmpdir(), "me-mh-linux-"));
  assert.deepEqual(resolveMhSidecarEnv(missing, OFFICIAL), {
    problems: [],
    env: {},
    summary: null,
  });
});

test("Me 缺组件目录就不出包", () => {
  const missing = fs.mkdtempSync(path.join(os.tmpdir(), "me-mh-linux-"));
  const result = resolveMhSidecarEnv(missing, ME);
  assert.equal(result.problems.length, 1);
  assert.ok(result.problems[0].includes(MH_BUNDLE_REL));
});

test("Me 的组件依赖按 manylinux 锁装，收集名取自组件校验，基础快照用 Me 那份", () => {
  const { root, dir, verify } = fixture();
  const result = resolveMhSidecarEnv(root, ME, verify);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.env, {
    [MH_SIDECAR_ENV.WHEELS]: path.join(dir, WHEEL),
    [MH_SIDECAR_ENV.REQUIREMENTS]: path.join(dir, MANYLINUX_LOCK),
    [MH_SIDECAR_ENV.COLLECT]: COLLECT.join(","),
    [MH_SIDECAR_ENV.BASE_CONSTRAINTS]: path.join(root, ...ME_BASE_CONSTRAINTS.split("/")),
  });
  assert.ok(result.summary.includes(MANIFEST.mh_commit));
});

test("Me 的组件缺 manylinux 锁或校验不过都拦下", () => {
  const noLock = fixture({ manylinux: false });
  assert.match(resolveMhSidecarEnv(noLock.root, ME, noLock.verify).problems[0], /manylinux/);
  const bad = fixture({ failures: ["组件是 dev 包，出包要 release"] });
  assert.match(resolveMhSidecarEnv(bad.root, ME, bad.verify).problems[0], /dev 包/);
});

test("冻结那一步：各形态用自己的约束清单，组件变量只给 Me 且只给这一步", () => {
  const { root, verify } = fixture();
  const { env: mhEnv } = resolveMhSidecarEnv(root, ME, verify);
  const me = freezeEnv(ME, mhEnv);
  assert.equal(me.env[PIP_CONSTRAINT_ENV], constraintsPath(REPO_ROOT, ME.sidecarConstraints));
  for (const [name, value] of Object.entries(mhEnv)) assert.equal(me.env[name], value);
  assert.ok(me.reportEnv.includes(MH_SIDECAR_ENV.REQUIREMENTS));
  const official = freezeEnv(OFFICIAL, undefined);
  assert.equal(
    official.env[PIP_CONSTRAINT_ENV],
    constraintsPath(REPO_ROOT, OFFICIAL.sidecarConstraints),
  );
  for (const name of Object.values(MH_SIDECAR_ENV)) assert.equal(official.env[name], undefined);
  assert.notEqual(ME.sidecarConstraints, OFFICIAL.sidecarConstraints);
  // build.py 和运行时读同一个形态变量（python/app/flavor.py）：Me 不设成 me，团队版路由就会被打进 Me 的二进制。
  assert.equal(me.env.STABLEDGE_FLAVOR, "me");
  assert.equal(official.env.STABLEDGE_FLAVOR, "release");
  assert.ok(me.reportEnv.includes("STABLEDGE_FLAVOR"));
});

test("Me 的约束清单读得通，不钉 lang 系，和 Me 的基础快照同名同版本", () => {
  const read = (relative) =>
    parseConstraints(fs.readFileSync(constraintsPath(REPO_ROOT, relative), "utf8"));
  const me = read(ME.sidecarConstraints).entries;
  assert.ok(me.length > 0);
  for (const { name } of me) {
    assert.ok(!LANG_PREFIXES.some((prefix) => name.startsWith(prefix)), `${name} 是 lang 系`);
  }
  const base = new Map(
    fs
      .readFileSync(path.join(REPO_ROOT, ...ME_BASE_CONSTRAINTS.split("/")), "utf8")
      .split(/\r?\n/)
      .map((line) => /^([A-Za-z0-9._-]+)==(\S+)$/.exec(line.trim()))
      .filter(Boolean)
      .map(([, name, version]) => [name.toLowerCase().replace(/[-_.]+/g, "-"), version]),
  );
  for (const { name, version } of me) {
    if (base.has(name))
      assert.equal(version, base.get(name), `${name} 和 ${ME_BASE_CONSTRAINTS} 不一致`);
  }
});
