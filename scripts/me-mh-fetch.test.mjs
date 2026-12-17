import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  BUILD_MANIFEST,
  ME_DATA_DIR,
  MH_BUNDLE_REL,
  REQUIREMENTS_LOCK,
  sha256,
} from "./me-mh-bundle.mjs";
import {
  MH_LOCK_DIR_REL,
  MH_PIN_REL,
  MH_SOURCE_REL,
  buildMhFromSource,
  currentLockPlatform,
  extractZip,
  fetchMhBundle,
  installMhFrom,
  lockFileName,
  mhReleaseTag,
  parseSha256File,
  pinFailures,
  wheelContentsDigest,
} from "./me-mh-fetch.mjs";
import { makeZip } from "./me-mh-test-zip.mjs";

const VERSION = "0.4.6";
const COMMIT = "99e7f87a6bafe9b05ac7be42f2fdd72fd8b5232b";
const WHEEL = `stabledge_mh-${VERSION}-py3-none-any.whl`;
const LOCK_PLATFORM = "win_amd64";
const LOCK = "# collect-all: openai\nopenai==1.0 \\\n    --hash=sha256:00\n";

function wheel({ version = VERSION, commit = COMMIT, name = WHEEL } = {}) {
  const manifest = JSON.stringify({
    schema_version: 1,
    kind: "release",
    mh_version: version,
    mh_commit: commit,
    wheel: name,
  });
  return makeZip([
    ["stabledge_mh/__init__.py", ""],
    [`stabledge_mh/me_data/${BUILD_MANIFEST}`, manifest],
    ["stabledge_mh/me_data/mh-auth-styles.json", "{}"],
  ]);
}

const shaLine = (bytes, name = WHEEL) => `${sha256(bytes)}  ${name}\n`;

/** 临时 checkout：pin、本地「镜像」目录（wheel + .sha256）、mh/requirements 锁文件。 */
function setup(bytes, { pinSha = sha256(bytes), shaText = shaLine(bytes), lock = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "me-mh-fetch-"));
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  const pin = { mh_version: VERSION, mh_commit: COMMIT, wheel: WHEEL, sha256: pinSha };
  fs.writeFileSync(path.join(root, MH_PIN_REL), JSON.stringify(pin));
  const mirror = path.join(root, "mirror");
  fs.mkdirSync(mirror);
  fs.writeFileSync(path.join(mirror, WHEEL), bytes);
  fs.writeFileSync(path.join(mirror, `${WHEEL}.sha256`), shaText);
  if (lock) {
    fs.mkdirSync(path.join(root, MH_LOCK_DIR_REL), { recursive: true });
    fs.writeFileSync(path.join(root, MH_LOCK_DIR_REL, lockFileName(LOCK_PLATFORM)), LOCK);
  }
  return { root, mirror, dir: path.join(root, MH_BUNDLE_REL) };
}

const fetchOpts = (mirror) => ({ base: mirror, lockPlatform: LOCK_PLATFORM });

test("tag 与 Me 同为 v<版本>；平台对到 MH 锁文件名；.sha256 取第一段", () => {
  assert.equal(mhReleaseTag(VERSION), "v0.4.6");
  assert.equal(mhReleaseTag("0.4.6+t5"), "v0.4.6-t5");
  assert.equal(currentLockPlatform("win32", "x64"), "win_amd64");
  assert.equal(currentLockPlatform("linux", "x64"), "manylinux-x86_64");
  assert.equal(currentLockPlatform("linux", "arm64"), null);
  assert.equal(parseSha256File(`${"A".repeat(64)}  x.whl`), "a".repeat(64));
  assert.equal(parseSha256File("nope"), null);
});

test("pin 校验：wheel 名和 sha256 都要对", () => {
  assert.deepEqual(
    pinFailures({ mh_version: VERSION, mh_commit: COMMIT, wheel: WHEEL, sha256: "a".repeat(64) }),
    [],
  );
  assert.equal(
    pinFailures({ mh_version: VERSION, mh_commit: COMMIT, wheel: "x.zip", sha256: "AB" }).length,
    2,
  );
  assert.equal(pinFailures({}).length, 4);
});

test("哈希、清单都对上：wheel、锁文件、wheel 里的 me-data 拼进组件目录，不留临时目录", async () => {
  const { root, mirror, dir } = setup(wheel());
  const got = await fetchMhBundle(root, fetchOpts(mirror));
  assert.equal(got.source, `v0.4.6/${WHEEL}`);
  assert.ok(fs.existsSync(path.join(dir, WHEEL)));
  assert.equal(fs.readFileSync(path.join(dir, REQUIREMENTS_LOCK), "utf-8"), LOCK);
  assert.ok(fs.existsSync(path.join(dir, ME_DATA_DIR, BUILD_MANIFEST)));
  assert.ok(fs.existsSync(path.join(dir, ME_DATA_DIR, "mh-auth-styles.json")));
  assert.ok(!fs.existsSync(`${dir}.download`));
});

test("wheel 哈希和 pin 不对、或 .sha256 和 pin 不对：报错，不建组件目录", async () => {
  const bytes = wheel();
  const bad = setup(bytes, { pinSha: "0".repeat(64) });
  await assert.rejects(fetchMhBundle(bad.root, fetchOpts(bad.mirror)), /pin 是/);
  assert.ok(!fs.existsSync(bad.dir));
  const stale = setup(bytes, { shaText: `${"1".repeat(64)}  ${WHEEL}` });
  await assert.rejects(fetchMhBundle(stale.root, fetchOpts(stale.mirror)), /\.sha256 写的是/);
  assert.ok(!fs.existsSync(stale.dir));
});

test("清单的提交和 pin 不一致：报错，不建组件目录", async () => {
  const { root, mirror, dir } = setup(wheel({ commit: "other" }));
  await assert.rejects(fetchMhBundle(root, fetchOpts(mirror)), /pin 是/);
  assert.ok(!fs.existsSync(dir));
  assert.ok(!fs.existsSync(`${dir}.download`));
});

test("没有锁文件、或没有 pin：报错", async () => {
  const { root, mirror } = setup(wheel(), { lock: false });
  await assert.rejects(fetchMhBundle(root, fetchOpts(mirror)), /缺锁文件/);
  fs.rmSync(path.join(root, MH_PIN_REL));
  await assert.rejects(fetchMhBundle(root, fetchOpts(mirror)), /--mh-from/);
});

test("--mh-from 新形状：一个 wheel + .sha256 + mh/requirements 拼入；.sha256 不对就报错", () => {
  const bytes = wheel();
  const source = fs.mkdtempSync(path.join(os.tmpdir(), "me-mh-from-"));
  fs.writeFileSync(path.join(source, WHEEL), bytes);
  fs.writeFileSync(path.join(source, `${WHEEL}.sha256`), shaLine(bytes));
  fs.mkdirSync(path.join(source, MH_LOCK_DIR_REL), { recursive: true });
  fs.writeFileSync(path.join(source, MH_LOCK_DIR_REL, lockFileName(LOCK_PLATFORM)), LOCK);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "me-mh-root-"));
  assert.match(installMhFrom(root, source, { lockPlatform: LOCK_PLATFORM }), /拼入/);
  assert.ok(fs.existsSync(path.join(root, MH_BUNDLE_REL, ME_DATA_DIR, BUILD_MANIFEST)));
  fs.writeFileSync(path.join(source, `${WHEEL}.sha256`), `${"2".repeat(64)}  ${WHEEL}`);
  assert.throws(() => installMhFrom(root, source, { lockPlatform: LOCK_PLATFORM }), /对不上/);
});

/** 公开仓库形状：pin + mh/pyproject.toml + mh/requirements 锁；buildWheel 用假的，直接写出给定字节。 */
function sourceSetup(
  bytes,
  { pinSha = sha256(bytes), contents = wheelContentsDigest(bytes) } = {},
) {
  const { root, dir } = setup(bytes, { pinSha });
  const pin = JSON.parse(fs.readFileSync(path.join(root, MH_PIN_REL), "utf-8"));
  fs.writeFileSync(
    path.join(root, MH_PIN_REL),
    JSON.stringify({ ...pin, contents_sha256: contents }),
  );
  fs.writeFileSync(path.join(root, MH_SOURCE_REL, "pyproject.toml"), "[project]\n");
  const opts = {
    lockPlatform: LOCK_PLATFORM,
    buildWheel: (_src, outDir) => fs.writeFileSync(path.join(outDir, WHEEL), bytes),
  };
  return { root, dir, opts };
}

test("从 mh/ 源码编：内容指纹和清单对上就拼入；整文件 sha 只差平台元数据时照样通过", () => {
  const bytes = wheel();
  const same = sourceSetup(bytes);
  assert.equal(buildMhFromSource(same.root, same.opts).sameBytes, true);
  assert.ok(fs.existsSync(path.join(same.dir, ME_DATA_DIR, BUILD_MANIFEST)));
  const otherOs = sourceSetup(bytes, { pinSha: "0".repeat(64) });
  assert.equal(buildMhFromSource(otherOs.root, otherOs.opts).sameBytes, false);
});

test("从 mh/ 源码编：内容指纹或清单提交和 pin 不一致就报错，不建组件目录", () => {
  const drift = sourceSetup(wheel(), { contents: "3".repeat(64) });
  assert.throws(() => buildMhFromSource(drift.root, drift.opts), /内容指纹/);
  assert.ok(!fs.existsSync(drift.dir));
  const bytes = wheel({ commit: "other" });
  const stale = sourceSetup(bytes);
  assert.throws(() => buildMhFromSource(stale.root, stale.opts), /pin 是/);
  assert.ok(!fs.existsSync(stale.dir));
});

test("解压拒绝越界路径", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "me-mh-slip-"));
  for (const bad of ["../evil.txt", "a/../../evil.txt", "/abs.txt", "C:/x.txt"]) {
    assert.throws(() => extractZip(makeZip([[bad, "x"]]), dir), /越界/);
  }
});
