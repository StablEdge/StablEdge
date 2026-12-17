import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { UPDATER_ENV } from "../release-updater.mjs";
import {
  LAUNCHER_BUNDLE_SOURCE,
  STATIC_RUSTFLAG,
  TARGET_TRIPLE,
  TAURI_DIR,
} from "./build-sandbox-launcher.mjs";
import {
  HELPER_BUNDLE_SOURCE,
  PKEXEC_UID_ENV,
  POLICY_BUNDLE_SOURCE,
  buildPlan,
  bundleFilesOverride,
  productProblems,
  pubkeyProblem,
} from "./build-update-helper.mjs";
import {
  PKG_KIND,
  UPDATE_HELPER_CONSTANTS_SOURCE,
  UPDATE_HELPER_NAME,
  UPDATE_HELPER_PROGRAM,
  UPDATE_POLICY_FILE,
  UPDATE_POLICY_NAME,
} from "./package-constants.mjs";
import { UPDATE_HELPER_MODE, UPDATE_POLICY_MODE } from "./package-update-helper.mjs";
import {
  SEGMENT,
  elfProgram,
  keyLine,
  staticProgram,
  updaterPubkey,
} from "./update-helper-testkit.mjs";

const REPO_ROOT_URL = new URL("../../", import.meta.url);
const readJson = (file) => JSON.parse(readFileSync(new URL(file, REPO_ROOT_URL), "utf8"));
const REPO = path.resolve("/repo");
const KEY_A = updaterPubkey(1);
const KEY_B = updaterPubkey(2);

test("构建命令：按锁文件、指定目标和目标目录；静态链接选项接在环境里已有的后面；公钥取自环境", () => {
  const plan = buildPlan(REPO, { PATH: "/usr/bin", [UPDATER_ENV.PUBKEY]: KEY_A });
  const crateDir = path.join(REPO, "src-tauri", "update-helper");
  assert.equal(plan.cwd, crateDir);
  assert.ok(plan.args.includes("--locked") && plan.args.includes("--release"));
  assert.equal(plan.args[plan.args.indexOf("--target") + 1], TARGET_TRIPLE);
  const targetDir = plan.args[plan.args.indexOf("--target-dir") + 1];
  assert.equal(targetDir, path.join(crateDir, "target"));
  assert.equal(plan.product, path.join(targetDir, TARGET_TRIPLE, "release", UPDATE_HELPER_NAME));
  assert.equal(plan.env.RUSTFLAGS, STATIC_RUSTFLAG);
  assert.equal(plan.env.PATH, "/usr/bin");
  // cargo 是从环境里读公钥编进去的，所以环境要原样传下去。
  assert.equal(plan.env[UPDATER_ENV.PUBKEY], KEY_A);
  assert.equal(plan.pubkey, KEY_A);
  const kept = buildPlan(REPO, { RUSTFLAGS: "-C debuginfo=0" });
  assert.equal(kept.env.RUSTFLAGS, `-C debuginfo=0 ${STATIC_RUSTFLAG}`);
  assert.equal(kept.pubkey, "");
});

test("编完放到打包配置取它们的位置，权限写死：小程序 755，授权文件 644", () => {
  const plan = buildPlan(REPO, {});
  const binaries = path.join(REPO, TAURI_DIR, "binaries");
  assert.deepEqual(plan.copies, [
    {
      from: plan.product,
      to: path.join(binaries, UPDATE_HELPER_NAME),
      mode: UPDATE_HELPER_MODE,
    },
    {
      from: path.join(REPO, "src-tauri", "update-helper", "polkit", UPDATE_POLICY_NAME),
      to: path.join(binaries, UPDATE_POLICY_NAME),
      mode: UPDATE_POLICY_MODE,
    },
  ]);
  assert.equal(HELPER_BUNDLE_SOURCE, `binaries/${UPDATE_HELPER_NAME}`);
  assert.equal(POLICY_BUNDLE_SOURCE, `binaries/${UPDATE_POLICY_NAME}`);
});

test("并进打包配置的那一段：两种包各装这两个文件；固定的配置里没有它们，原有的文件不会被盖掉", () => {
  const files = {
    [UPDATE_HELPER_PROGRAM]: HELPER_BUNDLE_SOURCE,
    [UPDATE_POLICY_FILE]: POLICY_BUNDLE_SOURCE,
  };
  assert.deepEqual(bundleFilesOverride(), {
    bundle: { linux: { deb: { files }, rpm: { files } } },
  });
  // 打包工具按键合并两段配置：键不重复，固定配置里装的文件就都还在。
  for (const config of ["tauri.linux.conf.json", "tauri.linux-release.conf.json"]) {
    const { linux } = readJson(`${TAURI_DIR}/${config}`).bundle;
    for (const kind of Object.values(PKG_KIND)) {
      const fixed = linux?.[kind]?.files ?? {};
      for (const installed of Object.keys(files)) {
        assert.ok(!Object.hasOwn(fixed, installed), `${config} ${kind} ${installed}`);
      }
      assert.ok(!Object.values(fixed).includes(HELPER_BUNDLE_SOURCE), `${config} ${kind}`);
    }
  }
  assert.notEqual(HELPER_BUNDLE_SOURCE, LAUNCHER_BUNDLE_SOURCE);
});

test("公钥没给、不是更新公钥的写法，编之前就拦下；给得对不拦", () => {
  assert.equal(pubkeyProblem(KEY_A), null);
  assert.equal(pubkeyProblem(updaterPubkey(1, "TEST")), null);
  assert.match(pubkeyProblem(""), /^没有 STABLEDGE_UPDATER_PUBKEY/);
  assert.match(pubkeyProblem(undefined), /^没有 STABLEDGE_UPDATER_PUBKEY/);
  for (const wrong of ["PUBKEY", keyLine(1), KEY_A.slice(0, 40), ` ${KEY_A}`]) {
    assert.match(pubkeyProblem(wrong), /不是更新公钥的写法/, wrong);
  }
});

test("编出来的程序：静态链接、里面正好是这次给的那一把公钥才合格", () => {
  assert.deepEqual(productProblems(staticProgram("x", KEY_A, "y"), KEY_A), []);
  const one = (problems, pattern) => {
    assert.equal(problems.length, 1, problems.join(" | "));
    assert.match(problems[0], pattern);
  };
  const dynamic = elfProgram([SEGMENT.LOAD, SEGMENT.INTERPRETER], Buffer.from(KEY_A));
  one(productProblems(dynamic, KEY_A), /是动态链接的/);
  one(productProblems(Buffer.from(KEY_A), KEY_A), /读不出链接方式/);
  one(productProblems(staticProgram(KEY_A, KEY_B), KEY_A), /还有别的更新公钥/);
  const missing = productProblems(staticProgram("no key"), KEY_A);
  one(missing, /搜不到这次给的 STABLEDGE_UPDATER_PUBKEY 原文/);
  // 编进去的是另一把：两项都报。
  assert.equal(productProblems(staticProgram(KEY_B), KEY_A).length, 2);
  // 同一把公钥、第一行的说明不同：原文对不上，要报（主程序拿到的是原文，两边得一字不差）。
  one(productProblems(staticProgram(updaterPubkey(1, "TEST")), KEY_A), /搜不到这次给的/);
});

test("试跑时去掉的环境变量就是小程序读发起人的那一个", () => {
  const constants = readFileSync(new URL(UPDATE_HELPER_CONSTANTS_SOURCE, REPO_ROOT_URL), "utf8");
  assert.ok(constants.includes(`pub const ENV_PKEXEC_UID: &str = "${PKEXEC_UID_ENV}";`));
});
