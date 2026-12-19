import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { UPDATER_ENV } from "../release-updater.mjs";
import {
  ALLOWED_ROOTS,
  ENTRY_TYPE,
  POLKIT_ACTIONS_DIR,
  UPDATE_HELPER_CONSTANTS_SOURCE,
  UPDATE_HELPER_CRATE,
  UPDATE_HELPER_DIR,
  UPDATE_HELPER_NAME,
  UPDATE_HELPER_PROGRAM,
  UPDATE_POLICY_FILE,
  UPDATE_POLICY_SOURCE,
} from "./package-constants.mjs";
import {
  HELPER_REFUSAL_EXIT,
  HELPER_REFUSAL_LINE,
  MAX_PUBKEY_CHARS,
  PUBKEY_PREFIX,
  UPDATE_HELPER_MODE,
  UPDATE_POLICY_MODE,
  helperRefused,
  pubkeyFailures,
  pubkeyKeyLine,
  pubkeysIn,
  pubkeysInFile,
  updateHelperEntryFailures,
} from "./package-update-helper.mjs";
import { keyLine, updaterPubkey } from "./update-helper-testkit.mjs";

const read = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf-8");
/** 打包工具生成的公钥原文的长度（公钥文件 114 字节，正好 38 组，没有补位）。 */
const GENERATED_PUBKEY_CHARS = 152;
const KEY_A = updaterPubkey(1);
const KEY_B = updaterPubkey(2);
const SMALL_CHUNK_BYTES = 64;

function file(path, mode) {
  return { path, type: ENTRY_TYPE.FILE, mode, owner: "0", group: "0", size: 1 };
}

const HELPER_ENTRY = file(UPDATE_HELPER_PROGRAM, UPDATE_HELPER_MODE);
const POLICY_ENTRY = file(UPDATE_POLICY_FILE, UPDATE_POLICY_MODE);
const OTHER_ENTRY = file("/usr/bin/stabledge", UPDATE_HELPER_MODE);

test("认公钥：每一把更新公钥的原文都以同一段开头；取出来的是公钥文件的第二行", () => {
  assert.equal(KEY_A.length, GENERATED_PUBKEY_CHARS);
  assert.ok(KEY_A.startsWith(PUBKEY_PREFIX) && KEY_B.startsWith(PUBKEY_PREFIX));
  assert.equal(pubkeyKeyLine(KEY_A), keyLine(1));
  assert.notEqual(pubkeyKeyLine(KEY_A), pubkeyKeyLine(KEY_B));
  // 第一行的说明换一种写法（长度变了，结尾有补位）也认，认出来的还是同一把。
  for (const comment of ["TEST", "x", "", "a much longer comment than the generated one"]) {
    assert.equal(pubkeyKeyLine(updaterPubkey(1, comment)), keyLine(1), comment);
  }
  assert.ok(GENERATED_PUBKEY_CHARS < MAX_PUBKEY_CHARS);
});

test("认公钥：程序里公钥后面紧跟着别的字符串常量，取出来的不变", () => {
  for (const next of [
    "https://u.example/x",
    "a",
    "ab",
    "abc",
    "abcd",
    "abcde",
    "+/",
    "\0\0",
    "=",
  ]) {
    assert.equal(pubkeyKeyLine(`${KEY_A}${next}`), keyLine(1), JSON.stringify(next));
  }
  // 第一行的说明换个长度，原文结尾就有一个或两个补位的等号。
  for (const [comment, padding] of [
    ["", "="],
    ["ab", "=="],
  ]) {
    const padded = updaterPubkey(1, comment);
    assert.ok(padded.endsWith(padding) && !padded.endsWith(`=${padding}`), padded);
    assert.equal(pubkeyKeyLine(`${padded}abcd`), keyLine(1));
  }
});

test("认公钥：不是这个开头、第二行不全、根本没有第二行，都认不出", () => {
  const firstLineOnly = Buffer.from("untrusted comment: only one line").toString("base64");
  const shortSecondLine = Buffer.from(`untrusted comment: x\n${keyLine(1).slice(0, -1)}\n`);
  for (const text of [
    "",
    "PUBKEY",
    KEY_A.slice(1),
    PUBKEY_PREFIX,
    firstLineOnly,
    shortSecondLine.toString("base64"),
    KEY_A.slice(0, GENERATED_PUBKEY_CHARS / 2),
  ]) {
    assert.equal(pubkeyKeyLine(text), null, JSON.stringify(text));
  }
});

test("在程序里找公钥：出现几把报几把，重复的只算一次，只有开头没有内容的不算", () => {
  const program = Buffer.concat([
    Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0xff, 0x80]),
    Buffer.from(`${KEY_B}endpoint`),
    Buffer.from([0, 0xfe]),
    Buffer.from(`${PUBKEY_PREFIX} not a key `),
    Buffer.from(KEY_A),
    Buffer.from(KEY_B),
  ]);
  assert.deepEqual(pubkeysIn(program), [keyLine(2), keyLine(1)]);
  assert.deepEqual(pubkeysIn(Buffer.from("no key here")), []);
  assert.deepEqual(pubkeysIn(Buffer.alloc(0)), []);
});

test("大文件一段一段找：公钥落在哪里都找得到，跨在两段交界上的也一样；读不满的最后一段不出错", () => {
  const reader = (bytes) => (offset, length) => bytes.subarray(offset, offset + length);
  for (let start = 0; start <= SMALL_CHUNK_BYTES * 3; start += 1) {
    const bytes = Buffer.concat([Buffer.alloc(start, 0x2e), Buffer.from(KEY_A), Buffer.alloc(7)]);
    assert.deepEqual(
      pubkeysInFile(reader(bytes), bytes.length, SMALL_CHUNK_BYTES),
      [keyLine(1)],
      `start=${start}`,
    );
  }
  const two = Buffer.concat([
    Buffer.from(KEY_A),
    Buffer.alloc(SMALL_CHUNK_BYTES),
    Buffer.from(KEY_B),
  ]);
  assert.deepEqual(pubkeysInFile(reader(two), two.length, SMALL_CHUNK_BYTES), [
    keyLine(1),
    keyLine(2),
  ]);
  assert.deepEqual(pubkeysInFile(reader(two), two.length), [keyLine(1), keyLine(2)]);
  assert.deepEqual(pubkeysInFile(reader(Buffer.alloc(0)), 0), []);
});

test("清单：两样都没有、两样都有且权限对，都不报；报出包里各有没有", () => {
  assert.deepEqual(updateHelperEntryFailures([OTHER_ENTRY]), {
    helper: false,
    policy: false,
    failures: [],
  });
  assert.deepEqual(updateHelperEntryFailures([OTHER_ENTRY, HELPER_ENTRY, POLICY_ENTRY]), {
    helper: true,
    policy: true,
    failures: [],
  });
});

test("清单：只带了一样、权限不对、不是普通文件、两个目录里多出别的名字，各报一项", () => {
  const onlyHelper = updateHelperEntryFailures([HELPER_ENTRY]);
  assert.deepEqual([onlyHelper.helper, onlyHelper.policy], [true, false]);
  assert.equal(onlyHelper.failures.length, 1);
  assert.match(onlyHelper.failures[0], /没带授权文件/);
  const onlyPolicy = updateHelperEntryFailures([POLICY_ENTRY]);
  assert.deepEqual([onlyPolicy.helper, onlyPolicy.policy], [false, true]);
  assert.equal(onlyPolicy.failures.length, 1);
  assert.match(onlyPolicy.failures[0], /没带它授权的程序/);

  const wrongModes = updateHelperEntryFailures([
    file(UPDATE_HELPER_PROGRAM, 0o775),
    file(UPDATE_POLICY_FILE, 0o755),
  ]);
  assert.deepEqual(wrongModes.failures, [
    `${UPDATE_HELPER_PROGRAM} 的权限是 775，应为 755`,
    `${UPDATE_POLICY_FILE} 的权限是 755，应为 644`,
  ]);

  const link = { ...HELPER_ENTRY, type: ENTRY_TYPE.LINK };
  assert.deepEqual(updateHelperEntryFailures([link, POLICY_ENTRY]).failures, [
    `${UPDATE_HELPER_PROGRAM} 不是普通文件`,
  ]);

  const strays = [
    file(`${UPDATE_HELPER_DIR}/other`, UPDATE_HELPER_MODE),
    file(`${POLKIT_ACTIONS_DIR}/org.example.policy`, UPDATE_POLICY_MODE),
    file(`${UPDATE_POLICY_FILE}.bak`, UPDATE_POLICY_MODE),
  ];
  const withStrays = updateHelperEntryFailures([HELPER_ENTRY, POLICY_ENTRY, ...strays]);
  assert.deepEqual(withStrays.failures, [
    `${UPDATE_HELPER_DIR} 里多出的名字：${strays[0].path}`,
    `${POLKIT_ACTIONS_DIR} 里多出的名字：${strays[1].path}, ${strays[2].path}`,
  ]);
  // 两个目录本身在清单里是正常的，不算多出来的名字。
  const dirs = [UPDATE_HELPER_DIR, POLKIT_ACTIONS_DIR].map((path) => ({
    ...file(path, UPDATE_HELPER_MODE),
    type: ENTRY_TYPE.DIR,
  }));
  assert.deepEqual(updateHelperEntryFailures([...dirs, HELPER_ENTRY, POLICY_ENTRY]).failures, []);
});

test("允许的位置：只放行小程序自己的目录和那一个授权文件，不放行整个授权文件目录", () => {
  assert.ok(ALLOWED_ROOTS.includes(`${UPDATE_HELPER_DIR}/`));
  assert.ok(ALLOWED_ROOTS.includes(UPDATE_POLICY_FILE));
  assert.ok(
    !ALLOWED_ROOTS.some((root) => `${POLKIT_ACTIONS_DIR}/org.example.policy`.startsWith(root)),
  );
});

test("公钥三样同有同无：不带更新的包什么都没有；带更新的包两个程序里是同一把", () => {
  const [a, b] = [keyLine(1), keyLine(2)];
  const check = (helperPresent, mainKeys, helperKeys) =>
    pubkeyFailures({ helperPresent, mainKeys, helperKeys });
  assert.deepEqual(check(false, [], null), []);
  assert.deepEqual(check(true, [a], [a]), []);
  assert.deepEqual(check(true, [a, b], [b, a]), []);

  const one = (failures, pattern) => {
    assert.equal(failures.length, 1, failures.join(" | "));
    assert.match(failures[0], pattern);
  };
  one(check(false, [a], null), /包里却没有更新安装小程序/);
  one(check(true, [], [a]), /主程序里却找不到更新公钥/);
  one(check(true, [a], []), /里找不到更新公钥：它会拒绝一切请求$/);
  one(check(true, [], []), /里找不到更新公钥：它会拒绝一切请求$/);
  one(check(true, [a], [b]), /不是同一把/);
  one(check(true, [a, b], [a]), /不是同一把/);
  one(check(true, [a], [a, b]), /不是同一把/);
  assert.ok(check(true, [a], [b])[0].includes(a) && check(true, [a], [b])[0].includes(b));
});

test("公钥比对：哪个程序没取出来就不下结论（取不出那一项别处已经报了）", () => {
  const a = keyLine(1);
  assert.deepEqual(pubkeyFailures({ helperPresent: true, mainKeys: null, helperKeys: [a] }), []);
  assert.deepEqual(pubkeyFailures({ helperPresent: false, mainKeys: null, helperKeys: null }), []);
  assert.deepEqual(pubkeyFailures({ helperPresent: true, mainKeys: [a], helperKeys: null }), []);
});

test("试跑一次怎么算过：输出里要有那一行拒绝，前后夹着别的不影响", () => {
  assert.ok(helperRefused(`${HELPER_REFUSAL_LINE}\n`));
  assert.ok(
    helperRefused(
      `exit=${HELPER_REFUSAL_EXIT} ${HELPER_REFUSAL_LINE}\n${UPDATE_HELPER_NAME}: bad_request: x`,
    ),
  );
  assert.ok(!helperRefused('{"v":1,"code":14,"result":"bad_system_state","detail":""}'));
  assert.ok(!helperRefused(`exit=127 ${UPDATE_HELPER_PROGRAM}: not found`));
  assert.ok(!helperRefused(""));
  assert.ok(!helperRefused(undefined));
});

test("照抄的写法和小程序的源码一致：程序名、授权的路径、拒绝时的码和那一行、读公钥的环境变量", () => {
  const manifest = read(`${UPDATE_HELPER_CRATE}/Cargo.toml`);
  assert.equal(manifest.split(`name = "${UPDATE_HELPER_NAME}"`).length, 3);
  // 授权文件按绝对路径授权：这里装到的位置和它写的不一样，pkexec 就不认。
  const policy = read(UPDATE_POLICY_SOURCE);
  const annotated = /<annotate key="org\.freedesktop\.policykit\.exec\.path">([^<]+)<\/annotate>/g;
  assert.deepEqual(
    [...policy.matchAll(annotated)].map((match) => match[1]),
    [UPDATE_HELPER_PROGRAM],
  );
  const report = read(`${UPDATE_HELPER_CRATE}/src/report.rs`);
  assert.ok(report.includes(`Outcome::BadRequest => ${HELPER_REFUSAL_EXIT},`));
  assert.ok(report.includes('Outcome::BadRequest => "bad_request",'));
  assert.ok(report.includes("const REPORT_SCHEMA_VERSION: u32 = 1;"));
  const format = String.raw`"{{\"v\":{},\"code\":{},\"result\":\"{}\",\"detail\":\"{}\"}}\n"`;
  assert.ok(report.includes(format));
  assert.deepEqual(JSON.parse(HELPER_REFUSAL_LINE), {
    v: 1,
    code: HELPER_REFUSAL_EXIT,
    result: "bad_request",
    detail: "",
  });
  const constants = read(UPDATE_HELPER_CONSTANTS_SOURCE);
  assert.ok(constants.includes(`option_env!("${UPDATER_ENV.PUBKEY}")`));
});
