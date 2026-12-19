/**
 * 更新安装小程序这一块里要从包里取文件才查得了的几样。这里不用真包：取文件的那一步换成往临时目录里写
 * 指定的内容（造的 ELF、造的公钥，授权文件用仓库里的源文件）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CHECK_EXIT,
  ENTRY_TYPE,
  MAIN_PROGRAM,
  PKG_KIND,
  UPDATE_HELPER_PROGRAM,
  UPDATE_POLICY_FILE,
  UPDATE_POLICY_SOURCE,
} from "./package-constants.mjs";
import { CheckError } from "./package-io.mjs";
import { updateHelperFailures } from "./package-update-helper-io.mjs";
import { UPDATE_HELPER_MODE, UPDATE_POLICY_MODE } from "./package-update-helper.mjs";
import { SEGMENT, elfProgram, staticProgram, updaterPubkey } from "./update-helper-testkit.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** 换掉取文件那一步以后，包文件本身不会被读。 */
const PACKAGE = "not-read.pkg";
const KINDS = Object.values(PKG_KIND);
const KEY_A = updaterPubkey(1);
const KEY_B = updaterPubkey(2);
const POLICY_BYTES = fs.readFileSync(path.join(REPO_ROOT, UPDATE_POLICY_SOURCE));

function entry(file, mode) {
  return { path: file, type: ENTRY_TYPE.FILE, mode, owner: "0", group: "0", size: 1 };
}

const MAIN_ENTRY = entry(MAIN_PROGRAM, UPDATE_HELPER_MODE);
const WITHOUT_UPDATER = [MAIN_ENTRY];
const WITH_UPDATER = [
  MAIN_ENTRY,
  entry(UPDATE_HELPER_PROGRAM, UPDATE_HELPER_MODE),
  entry(UPDATE_POLICY_FILE, UPDATE_POLICY_MODE),
];

/** 一个合格的带更新的包里这三个文件的内容；overrides 换掉其中几个，给 null 表示取不出来。 */
function contents(overrides = {}) {
  return {
    [MAIN_PROGRAM]: staticProgram("config", KEY_A, "https://u.example"),
    [UPDATE_HELPER_PROGRAM]: staticProgram(KEY_A),
    [UPDATE_POLICY_FILE]: POLICY_BYTES,
    ...overrides,
  };
}

/** 顶替「从包里取文件」：installed 不带开头的斜杠（和真的那一个一样）；内容是 null 就什么都不写。 */
function extractorWriting(files, calls = []) {
  return (kind, file, dir, installed) => {
    calls.push({ dir, installed });
    const content = files[`/${installed}`] ?? null;
    if (content === null) return;
    const target = path.join(dir, installed);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };
}

function check(kind, entries, files, calls) {
  return updateHelperFailures(kind, PACKAGE, REPO_ROOT, entries, extractorWriting(files, calls));
}

function assertOneFailure(failures, pattern) {
  assert.equal(failures.length, 1, failures.join(" | "));
  assert.match(failures[0], pattern);
}

test("带更新的包：三样都取出来查，合格时不报；用完的临时目录不留", () => {
  for (const kind of KINDS) {
    const calls = [];
    assert.deepEqual(check(kind, WITH_UPDATER, contents(), calls), [], kind);
    assert.deepEqual(
      calls.map((call) => call.installed),
      [MAIN_PROGRAM, UPDATE_HELPER_PROGRAM, UPDATE_POLICY_FILE].map((file) => file.slice(1)),
    );
    assert.ok(calls.every((call) => !fs.existsSync(call.dir)));
  }
});

test("不带更新的包：只取主程序，里面没有公钥就不报；有公钥却没带小程序要报", () => {
  const calls = [];
  const plain = { [MAIN_PROGRAM]: staticProgram("no key in here") };
  assert.deepEqual(check(PKG_KIND.DEB, WITHOUT_UPDATER, plain, calls), []);
  assert.deepEqual(
    calls.map((call) => call.installed),
    [MAIN_PROGRAM.slice(1)],
  );
  assertOneFailure(check(PKG_KIND.RPM, WITHOUT_UPDATER, contents()), /包里却没有更新安装小程序/);
});

test("小程序：动态链接的、不是 ELF 的各报一项；公钥和主程序不是同一把、没有公钥也各报一项", () => {
  const dynamic = elfProgram([SEGMENT.LOAD, SEGMENT.INTERPRETER], Buffer.from(KEY_A));
  assertOneFailure(
    check(PKG_KIND.DEB, WITH_UPDATER, contents({ [UPDATE_HELPER_PROGRAM]: dynamic })),
    /是动态链接的，必须静态链接/,
  );
  const script = Buffer.from(`#!/bin/sh\n# ${KEY_A}\n`);
  assertOneFailure(
    check(PKG_KIND.DEB, WITH_UPDATER, contents({ [UPDATE_HELPER_PROGRAM]: script })),
    /读不出 .*stabledge-update-helper 的链接方式：不是 64 位小端 ELF 文件$/,
  );
  assertOneFailure(
    check(PKG_KIND.RPM, WITH_UPDATER, contents({ [UPDATE_HELPER_PROGRAM]: staticProgram(KEY_B) })),
    /不是同一把/,
  );
  assertOneFailure(
    check(PKG_KIND.RPM, WITH_UPDATER, contents({ [UPDATE_HELPER_PROGRAM]: staticProgram() })),
    /里找不到更新公钥：它会拒绝一切请求$/,
  );
  assertOneFailure(
    check(PKG_KIND.RPM, WITH_UPDATER, contents({ [MAIN_PROGRAM]: staticProgram("plain") })),
    /主程序里却找不到更新公钥/,
  );
});

test("授权文件：和仓库里的源文件差一个字节就报", () => {
  const tampered = Buffer.concat([POLICY_BYTES, Buffer.from("\n")]);
  assertOneFailure(
    check(PKG_KIND.DEB, WITH_UPDATER, contents({ [UPDATE_POLICY_FILE]: tampered })),
    /com\.stabledge\.update\.policy 的内容和仓库里的源文件 .*com\.stabledge\.update\.policy 不一致$/,
  );
});

test("取不出来：小程序、授权文件各报一项，不再拿「没有公钥」下结论；主程序取不出时这里不报", () => {
  assertOneFailure(
    check(PKG_KIND.RPM, WITH_UPDATER, contents({ [UPDATE_HELPER_PROGRAM]: null })),
    /^取不出 .*stabledge-update-helper，没法查它的链接方式和内置的更新公钥$/,
  );
  assertOneFailure(
    check(PKG_KIND.RPM, WITH_UPDATER, contents({ [UPDATE_POLICY_FILE]: null })),
    /^取不出 .*com\.stabledge\.update\.policy，没法和 .* 比对内容$/,
  );
  assert.deepEqual(check(PKG_KIND.RPM, WITH_UPDATER, contents({ [MAIN_PROGRAM]: null })), []);
  assert.deepEqual(check(PKG_KIND.DEB, WITHOUT_UPDATER, {}), []);

  // 取文件的命令失败（tar 找不到这个名字）和匹配不到一样处理。
  const failing = () => {
    throw new CheckError(CHECK_EXIT.FAILED, "tar: Not found in archive");
  };
  const fromTar = updateHelperFailures(PKG_KIND.DEB, PACKAGE, REPO_ROOT, WITH_UPDATER, failing);
  assert.equal(fromTar.length, 2, fromTar.join(" | "));
  assert.ok(fromTar.every((failure) => failure.startsWith("取不出 ")));
});

test("清单上的问题一并带出来；别的错原样抛出，临时目录照样清掉", () => {
  const onlyHelper = WITH_UPDATER.filter((item) => item.path !== UPDATE_POLICY_FILE);
  assertOneFailure(check(PKG_KIND.DEB, onlyHelper, contents()), /没带授权文件/);

  const calls = [];
  const broken = (kind, file, dir, installed) => {
    calls.push({ dir, installed });
    throw new TypeError("boom");
  };
  assert.throws(
    () => updateHelperFailures(PKG_KIND.RPM, PACKAGE, REPO_ROOT, WITH_UPDATER, broken),
    /boom/,
  );
  assert.equal(calls.length, 1);
  assert.ok(!fs.existsSync(calls[0].dir));
});
