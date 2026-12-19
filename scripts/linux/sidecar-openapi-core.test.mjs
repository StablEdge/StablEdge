import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { REFERENCE_VENV_DIR, TASK, buildSteps } from "./build-packages-core.mjs";
import { LINUX_PRODUCT, linuxProduct } from "./linux-product.mjs";
import { PIP_CONSTRAINT_ENV, constraintsPath } from "./sidecar-constraints-core.mjs";
import { DRIFT_KIND, driftLine, judgeDrift, openapiDrift } from "./sidecar-openapi-core.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const OFFICIAL = linuxProduct(LINUX_PRODUCT.OFFICIAL);
const ME = linuxProduct(LINUX_PRODUCT.ME);
const UPLOAD = "Body_upload_api_v1_kb_upload_post";
const NODE = "/opt/node/bin/node";

/** 12-15 实测的那一处：fastapi 0.165.2 给上传文件的字段多写 format。 */
function spec(fileField) {
  return {
    openapi: "3.1.0",
    components: { schemas: { [UPLOAD]: { properties: { file: fileField }, required: ["file"] } } },
  };
}
const OLD_FILE = { type: "string", title: "File" };
const NEW_FILE = { ...OLD_FILE, format: "binary" };

test("逐项比出多了、少了、变了三种差异，数组按下标比", () => {
  const reference = { a: 1, b: { c: [1, 2] }, d: "x" };
  const product = { a: 2, b: { c: [1, 3] }, e: true };
  assert.deepEqual(openapiDrift(reference, product), [
    { kind: DRIFT_KIND.CHANGED, path: "/a", reference: 1, product: 2 },
    { kind: DRIFT_KIND.CHANGED, path: "/b/c[1]", reference: 2, product: 3 },
    { kind: DRIFT_KIND.REMOVED, path: "/d", reference: "x" },
    { kind: DRIFT_KIND.ADDED, path: "/e", product: true },
  ]);
  assert.deepEqual(openapiDrift(reference, reference), []);
});

test("Me 的放行清单正好放过实测的那一处", () => {
  const drift = openapiDrift(spec(OLD_FILE), spec(NEW_FILE));
  assert.equal(drift.length, 1);
  const verdict = judgeDrift(drift, ME.openapiAllowedDrift);
  assert.equal(verdict.failed, false);
  assert.equal(verdict.allowed.length, 1);
  assert.match(driftLine(drift[0]), /format：（没有） → "binary"$/);
});

test("放行清单以外多一处就失败，值不一样也不放行", () => {
  const extra = { ...spec(NEW_FILE), info: { title: "x" } };
  assert.equal(
    judgeDrift(openapiDrift(spec(OLD_FILE), extra), ME.openapiAllowedDrift).failed,
    true,
  );
  const other = spec({ ...OLD_FILE, format: "byte" });
  const verdict = judgeDrift(openapiDrift(spec(OLD_FILE), other), ME.openapiAllowedDrift);
  assert.equal(verdict.unexpected.length, 1);
  assert.equal(verdict.stale.length, 1);
});

test("清单里写了却没出现也失败：依赖对齐以后要把清单删掉", () => {
  const verdict = judgeDrift(openapiDrift(spec(OLD_FILE), spec(OLD_FILE)), ME.openapiAllowedDrift);
  assert.equal(verdict.failed, true);
  assert.equal(verdict.stale.length, 1);
  assert.deepEqual(OFFICIAL.openapiAllowedDrift, []);
});

function buildGates(product) {
  const steps = buildSteps({
    repoRoot: REPO_ROOT,
    node: NODE,
    cacheDir: null,
    version: "0.1.0",
    rpmRelease: {},
    updater: { enabled: false },
    updaterOverride: null,
    artifacts: {},
    env: {},
    product,
  });
  return steps.find((step) => step.id === "build-gates").tasks;
}

test("Me 的生成代码检查用按官方版约束另建的虚拟环境，检查完再比两套依赖下的 OpenAPI", () => {
  const venv = path.join(REPO_ROOT, ...REFERENCE_VENV_DIR);
  const python = path.join(venv, "bin", "python");
  const tasks = buildGates(ME);
  assert.deepEqual(
    tasks.slice(0, 4).map((task) => task.label),
    ["reference-venv", "reference-venv-deps", "check:codegen", "sidecar-openapi-drift"],
  );
  assert.deepEqual(tasks[0].args.slice(-2), ["--clear", venv]);
  assert.equal(tasks[1].command, python);
  assert.equal(
    tasks[1].env[PIP_CONSTRAINT_ENV],
    constraintsPath(REPO_ROOT, OFFICIAL.sidecarConstraints),
  );
  assert.equal(tasks[2].env.PYTHON, python);
  assert.equal(tasks[3].command, NODE);
  assert.deepEqual(tasks[3].args.slice(1), [
    "--reference-python",
    python,
    "--product-python",
    path.join(REPO_ROOT, "python", "build_venv", "bin", "python"),
  ]);
  assert.ok(tasks.every((task) => task.kind === TASK.RUN));
});

test("官方版照旧：生成代码检查用构建虚拟环境，不另建、不比", () => {
  const tasks = buildGates(OFFICIAL);
  assert.equal(tasks[0].label, "check:codegen");
  assert.equal(tasks[0].env.PYTHON, path.join(REPO_ROOT, "python", "build_venv", "bin", "python"));
  assert.ok(!tasks.some((task) => task.label.startsWith("reference-venv")));
  assert.ok(!tasks.some((task) => task.label === "sidecar-openapi-drift"));
});
