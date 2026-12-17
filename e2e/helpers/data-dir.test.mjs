import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  E2E_KEEP_DATA_ENV,
  E2E_KEEP_DATA_ON,
  keepE2eData,
  parseE2eCredentialTargets,
  removeE2eDataDir,
} from "./data-dir.mjs";

const CRLF = "\r\n";

function cmdkeyListing(label, targets) {
  const header = ["", "当前保存的凭据:", ""];
  const blocks = targets.flatMap((target) => [
    `    ${label}: LegacyGeneric:target=${target}`,
    "    类型: 普通",
    "    用户: x",
    "    本地机器持续时间",
    "",
  ]);
  return [...header, ...blocks].join(CRLF);
}

const MIXED_TARGETS = [
  "a.stabedge",
  "default:abcd:session:v2.stabedge",
  "u.stabedge-e2e",
  "default:abcd:session:v2.stabedge-e2e",
  "x.stabedge-e2e.bak",
  "stabedge-e2e",
];
const EXPECTED_E2E = ["u.stabedge-e2e", "default:abcd:session:v2.stabedge-e2e"];

for (const label of ["目标", "Target"]) {
  test(`parseE2eCredentialTargets 只选中 <user>.stabedge-e2e（${label}，CRLF）`, () => {
    const listing = cmdkeyListing(label, MIXED_TARGETS);
    assert.ok(listing.includes(CRLF));
    const targets = parseE2eCredentialTargets(listing);
    assert.deepEqual(targets, EXPECTED_E2E);
    assert.equal(targets.filter((t) => t.endsWith(".stabedge")).length, 0);
  });
}

test("parseE2eCredentialTargets 同样适用于 LF 与末行无换行", () => {
  const listing =
    "    Target: LegacyGeneric:target=a.stabedge\n    Target: LegacyGeneric:target=u.stabedge-e2e";
  assert.deepEqual(parseE2eCredentialTargets(listing), ["u.stabedge-e2e"]);
});

test("parseE2eCredentialTargets 多次调用结果一致（全局正则无 lastIndex 残留）", () => {
  const listing = cmdkeyListing("Target", MIXED_TARGETS);
  assert.deepEqual(parseE2eCredentialTargets(listing), EXPECTED_E2E);
  assert.deepEqual(parseE2eCredentialTargets(listing), EXPECTED_E2E);
});

test("parseE2eCredentialTargets 仅有正式版条目时返回空", () => {
  const listing = cmdkeyListing("目标", ["a.stabedge", "default:abcd:session:v2.stabedge"]);
  assert.deepEqual(parseE2eCredentialTargets(listing), []);
  assert.deepEqual(parseE2eCredentialTargets(""), []);
});

function withKeepEnv(value, fn) {
  const saved = process.env[E2E_KEEP_DATA_ENV];
  try {
    if (value === undefined) delete process.env[E2E_KEEP_DATA_ENV];
    else process.env[E2E_KEEP_DATA_ENV] = value;
    return fn();
  } finally {
    if (saved === undefined) delete process.env[E2E_KEEP_DATA_ENV];
    else process.env[E2E_KEEP_DATA_ENV] = saved;
  }
}

test("keepE2eData 仅在 STABLEDGE_E2E_KEEP_DATA=1 时为真", () => {
  withKeepEnv(undefined, () => assert.equal(keepE2eData(), false));
  withKeepEnv("0", () => assert.equal(keepE2eData(), false));
  withKeepEnv("true", () => assert.equal(keepE2eData(), false));
  withKeepEnv(E2E_KEEP_DATA_ON, () => assert.equal(keepE2eData(), true));
});

test("removeE2eDataDir 传空值什么都不做", () => {
  withKeepEnv(undefined, () => {
    assert.doesNotThrow(() => removeE2eDataDir(null));
    assert.doesNotThrow(() => removeE2eDataDir(undefined));
    assert.doesNotThrow(() => removeE2eDataDir(""));
  });
});

test("removeE2eDataDir 可重复调用", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stabledge-e2e-test-"));
  fs.writeFileSync(path.join(dir, "probe.txt"), "x");
  withKeepEnv(undefined, () => {
    removeE2eDataDir(dir);
    assert.equal(fs.existsSync(dir), false);
    assert.doesNotThrow(() => removeE2eDataDir(dir));
  });
});

test("removeE2eDataDir 在 KEEP=1 时保留目录", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stabledge-e2e-test-"));
  try {
    withKeepEnv(E2E_KEEP_DATA_ON, () => removeE2eDataDir(dir));
    assert.equal(fs.existsSync(dir), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
