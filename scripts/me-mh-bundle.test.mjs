import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  AUTH_STYLES,
  BUILD_MANIFEST,
  MH_BUNDLE_REL,
  ME_DATA_DIR,
  PRESET_ORIGINS,
  REQUIREMENTS_LOCK,
  WHEEL_DATA_PREFIX,
  ME_DATA_RESOURCE_SOURCE,
  ME_DATA_RESOURCE_TARGET,
  authStylesFailures,
  collectAllFromLock,
  mhBundleCheck,
  normalizeOrigin,
  presetOriginsFailures,
  readZipEntries,
  sha256,
  verifyMhBundle,
  wheelTag,
} from "./me-mh-bundle.mjs";
import { makeZip } from "./me-mh-test-zip.mjs";

const AUTH = JSON.stringify({
  schema_version: 1,
  styles: { bearer: { placement: "header", name: "Authorization", prefix: "Bearer " }, none: null },
});
const ORIGINS = JSON.stringify({
  schema_version: 1,
  default_origins: ["https://api.example.com", "http://127.0.0.1:11434"],
  local_probes: [{ origin: "http://127.0.0.1:11434", path: "/api/version" }],
});
const WHEEL = "stabledge_mh-0.1.0-py3-none-any.whl";

const COMPILED_WHEEL = "stabledge_mh-0.1.0-cp312-cp312-win_amd64.whl";
const MH_VERSION = "0.1.0+abc";
const METADATA = [
  "stabledge_mh-0.1.0.dist-info/METADATA",
  `Name: stabledge-mh\nVersion: ${MH_VERSION}\n`,
];

function bundle({
  kind = "release",
  wheelAuth = AUTH,
  lock = true,
  wheel = WHEEL,
  code = [["stabledge_mh/__init__.py", "x = 1\n"]],
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "me-mh-"));
  const dir = path.join(root, MH_BUNDLE_REL);
  fs.mkdirSync(path.join(dir, ME_DATA_DIR), { recursive: true });
  fs.writeFileSync(
    path.join(dir, wheel),
    makeZip([
      ...code,
      [WHEEL_DATA_PREFIX + AUTH_STYLES, wheelAuth],
      [WHEEL_DATA_PREFIX + PRESET_ORIGINS, ORIGINS],
    ]),
  );
  fs.writeFileSync(path.join(dir, ME_DATA_DIR, AUTH_STYLES), AUTH);
  fs.writeFileSync(path.join(dir, ME_DATA_DIR, PRESET_ORIGINS), ORIGINS);
  if (lock) fs.writeFileSync(path.join(dir, REQUIREMENTS_LOCK), "");
  const manifest = {
    schema_version: 1,
    kind,
    mh_version: MH_VERSION,
    wheel,
    files: { [AUTH_STYLES]: sha256(AUTH), [PRESET_ORIGINS]: sha256(ORIGINS) },
  };
  fs.writeFileSync(path.join(dir, ME_DATA_DIR, BUILD_MANIFEST), JSON.stringify(manifest));
  return root;
}

test("读 zip：deflate 与 stored 都能读，没要的不读", () => {
  const zip = makeZip([
    ["a.txt", "hello"],
    ["b.txt", "world"],
  ]);
  const entries = readZipEntries(zip, ["a.txt", "b.txt"]);
  assert.equal(entries.get("a.txt").toString(), "hello");
  assert.equal(entries.get("b.txt").toString(), "world");
  assert.equal(readZipEntries(zip, ["b.txt"]).size, 1);
  assert.throws(() => readZipEntries(Buffer.from("nope"), []));
});

test("出包只收纯 Python wheel，METADATA 版本要和清单一致（Q-542）", () => {
  const strict = { requireRelease: true, requireLock: true, requirePureWheel: true };
  const failuresOf = (opts) => verifyMhBundle(bundle(opts), strict).failures;
  const source = ["stabledge_mh/__init__.py", "x = 1\n"];
  assert.deepEqual(failuresOf({ code: [source, METADATA] }), []);

  const platform = failuresOf({ wheel: COMPILED_WHEEL, code: [source, METADATA] });
  assert.equal(platform.length, 1);
  assert.match(platform[0], /纯 Python wheel/);
  const other = [METADATA[0], "Version: 0.2.0\n"];
  assert.match(failuresOf({ code: [source, other] })[0], /METADATA 版本 0\.2\.0/);
  assert.match(failuresOf({ code: [source] })[0], /METADATA 版本 null/);
  const loose = bundle({ wheel: COMPILED_WHEEL, code: [source] });
  assert.deepEqual(verifyMhBundle(loose, { requireRelease: true }).failures, []);

  assert.equal(wheelTag(COMPILED_WHEEL), "cp312-cp312-win_amd64");
  assert.equal(wheelTag(WHEEL), "py3-none-any");
  assert.equal(wheelTag("bad.whl"), null);
});

test("完整一致的组件目录通过；没有目录时视为不存在", () => {
  const ok = verifyMhBundle(bundle(), { requireRelease: true, requireLock: true });
  assert.deepEqual(ok.failures, []);
  assert.ok(ok.wheelPath.endsWith(WHEEL));
  assert.ok(ok.requirementsPath.endsWith(REQUIREMENTS_LOCK));
  const missing = verifyMhBundle(fs.mkdtempSync(path.join(os.tmpdir(), "me-mh-")));
  assert.equal(missing.present, false);
  assert.deepEqual(missing.failures, []);
});

test("wheel 里那份不一致、桩包、缺依赖清单都拦", () => {
  const drift = verifyMhBundle(bundle({ wheelAuth: AUTH.replace("Bearer ", "Token ") }));
  assert.ok(drift.failures.some((f) => f.includes("wheel 里那份不一致")));
  const stub = verifyMhBundle(bundle({ kind: "stub" }), { requireRelease: true });
  assert.ok(stub.failures.some((f) => f.includes("stub")));
  assert.deepEqual(verifyMhBundle(bundle({ kind: "stub" })).failures, []);
  const noLock = verifyMhBundle(bundle({ lock: false }), { requireLock: true });
  assert.ok(noLock.failures.some((f) => f.includes(REQUIREMENTS_LOCK)));
});

test("check:me：me-data 必须经 Me 配置进包，组件不在时跳过校验", () => {
  const conf = { bundle: { resources: { [ME_DATA_RESOURCE_SOURCE]: ME_DATA_RESOURCE_TARGET } } };
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "me-mh-"));
  assert.deepEqual(mhBundleCheck(empty, conf).failures, []);
  assert.equal(mhBundleCheck(empty, {}).failures.length, 1);
  assert.deepEqual(mhBundleCheck(bundle(), conf).failures, []);
  const drift = mhBundleCheck(bundle({ wheelAuth: "{}" }), conf);
  assert.ok(drift.failures.every((f) => f.startsWith("组件：")) && drift.failures.length > 0);
});

test("依赖清单头的 collect-all 行并进整包收集，非法名字拦下", () => {
  const parsed = collectAllFromLock(
    "# generated\n# collect-all: google.genai google.auth\n#collect-all: jiter, stabledge_mh\nhttpx==0.29.0\n",
  );
  assert.deepEqual(parsed, {
    names: ["google.genai", "google.auth", "jiter", "stabledge_mh"],
    failures: [],
  });
  assert.equal(collectAllFromLock("# collect-all: ok bad;rm\n").failures.length, 1);
  const root = bundle();
  const lock = path.join(root, MH_BUNDLE_REL, REQUIREMENTS_LOCK);
  fs.writeFileSync(lock, "# collect-all: google.genai stabledge_mh\n");
  assert.deepEqual(verifyMhBundle(root).collect, ["stabledge_mh", "google.genai"]);
  assert.deepEqual(verifyMhBundle(bundle({ lock: false })).collect, ["stabledge_mh"]);
});

test("鉴权描述：协议头、非法头名、带换行的 prefix、未知版本都拦", () => {
  assert.deepEqual(authStylesFailures(JSON.parse(AUTH)), []);
  assert.deepEqual(
    authStylesFailures({ schema_version: 1, styles: { s: { self_signed: true } } }),
    [],
  );
  for (const style of [
    { placement: "header", name: "Host", prefix: "" },
    { placement: "header", name: "bad name", prefix: "" },
    { placement: "header", name: "x-key", prefix: "a\r\nb" },
    { placement: "query", name: "key", prefix: "" },
  ]) {
    assert.equal(
      authStylesFailures({ schema_version: 1, styles: { s: style } }).length,
      1,
      JSON.stringify(style),
    );
  }
  assert.equal(authStylesFailures({ schema_version: 2, styles: {} }).length, 1);
});

test("预设地址：origin 必须已规范化，探测路径不带 query", () => {
  assert.deepEqual(presetOriginsFailures(JSON.parse(ORIGINS)), []);
  assert.equal(normalizeOrigin("HTTPS://API.Example.com:443/v1"), "https://api.example.com");
  assert.equal(normalizeOrigin("ftp://x"), null);
  const bad = presetOriginsFailures({
    schema_version: 1,
    default_origins: ["https://api.example.com/", "https://API.example.com"],
    local_probes: [{ origin: "http://127.0.0.1:80", path: "/v1/models?x=1" }],
  });
  assert.equal(bad.length, 4);
});
