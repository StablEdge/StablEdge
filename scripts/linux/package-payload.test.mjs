/**
 * 随包文件：哪些要和仓库源文件比内容、比出来怎样算不一致；安装脚本要用的那几个各归各的包。
 * 内容比对这里不用真包：取文件的那一步换成往临时目录里写指定的内容。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CHECK_EXIT,
  ENTRY_TYPE,
  HOOK_PAYLOAD_FILES,
  HOOK_PAYLOAD_MODE,
  PKG_KIND,
  SEPLUGIN_MIME_FILE,
  SHARED_PACKAGE_FILES,
} from "./package-constants.mjs";
import { checkEntries } from "./package-core.mjs";
import { CheckError, payloadContentFailures } from "./package-io.mjs";
import { packagedSources, payloadFailures } from "./package-payload.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** 换掉取文件那一步以后，包文件本身不会被读。 */
const PACKAGE = "not-read.pkg";
const [APPARMOR_PROFILE] = Object.keys(HOOK_PAYLOAD_FILES[PKG_KIND.DEB]);
const KINDS = Object.values(PKG_KIND);

function assertOneFailure(failures, pattern) {
  assert.equal(failures.length, 1, failures.join(" | "));
  assert.match(failures[0], pattern);
}

const sourceBytes = (kind, installed) =>
  fs.readFileSync(path.join(REPO_ROOT, packagedSources(kind)[installed]));

/**
 * 顶替「从包里取文件」：把 body(installed) 给的内容写到临时目录里包内路径对应的位置，给 null 就什么都
 * 不写（cpio 匹配不到时就是这样：不报错，也不取）。calls 记下每次要取的是谁、取到哪个目录。
 */
function extractorWriting(body, calls = []) {
  return (kind, file, dir, installed) => {
    calls.push({ dir, installed });
    const content = body(installed);
    if (content === null) return;
    const target = path.join(dir, installed);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };
}

test("要比内容的文件：deb 是 AppArmor 配置加类型说明文件，rpm 只有类型说明文件", () => {
  assert.deepEqual(packagedSources(PKG_KIND.RPM), SHARED_PACKAGE_FILES);
  assert.deepEqual(packagedSources(PKG_KIND.DEB), {
    ...HOOK_PAYLOAD_FILES[PKG_KIND.DEB],
    ...SHARED_PACKAGE_FILES,
  });
  for (const kind of KINDS) {
    assert.ok(Object.hasOwn(packagedSources(kind), SEPLUGIN_MIME_FILE), kind);
    // 两张登记表里没有同一个路径：合到一起时不会一个盖掉另一个。
    assert.equal(
      Object.keys(packagedSources(kind)).length,
      Object.keys(HOOK_PAYLOAD_FILES[kind]).length + Object.keys(SHARED_PACKAGE_FILES).length,
      kind,
    );
  }
});

test("安装脚本要用的文件：deb 缺了、权限不对各自报错，rpm 带了报错，各归各位时不报", () => {
  const profile = (mode = HOOK_PAYLOAD_MODE, type = ENTRY_TYPE.FILE) => ({
    path: APPARMOR_PROFILE,
    type,
    mode,
    owner: "0",
    group: "0",
    size: 1,
  });
  assert.deepEqual(payloadFailures(PKG_KIND.DEB, [profile()]), []);
  assert.deepEqual(payloadFailures(PKG_KIND.RPM, []), []);
  assertOneFailure(payloadFailures(PKG_KIND.DEB, []), /缺安装脚本要用的文件：.*stabledge-sandbox$/);
  assertOneFailure(
    payloadFailures(PKG_KIND.DEB, [profile(HOOK_PAYLOAD_MODE, ENTRY_TYPE.DIR)]),
    /缺安装脚本要用的文件/,
  );
  assertOneFailure(payloadFailures(PKG_KIND.DEB, [profile(0o755)]), /权限是 755，应为 644/);
  assertOneFailure(payloadFailures(PKG_KIND.RPM, [profile()]), /只该进 deb 的文件/);
  // 放配置的目录在允许位置里，不会被当成越界。
  const located = checkEntries([{ ...profile(), owner: "root", group: "root" }]).failures;
  assert.ok(!located.some((failure) => failure.includes("允许位置之外")), located.join(" | "));
});

test("内容比对：登记的每个文件都取出来比；和源文件一字不差时不报，用完的临时目录不留", () => {
  for (const kind of KINDS) {
    const calls = [];
    const same = extractorWriting((installed) => sourceBytes(kind, installed), calls);
    assert.deepEqual(payloadContentFailures(kind, PACKAGE, REPO_ROOT, same), [], kind);
    assert.deepEqual(
      calls.map((call) => call.installed),
      Object.keys(packagedSources(kind)),
    );
    assert.ok(calls.length > 0, kind);
    for (const { dir } of calls) assert.ok(!fs.existsSync(dir), `临时目录还在：${dir}`);
  }
});

test("内容比对：类型说明文件多了一个字节，两种包都报，别的文件不跟着报", () => {
  for (const kind of KINDS) {
    const tampered = extractorWriting((installed) =>
      installed === SEPLUGIN_MIME_FILE
        ? Buffer.concat([sourceBytes(kind, installed), Buffer.from("\n")])
        : sourceBytes(kind, installed),
    );
    assertOneFailure(
      payloadContentFailures(kind, PACKAGE, REPO_ROOT, tampered),
      /stabledge-seplugin\.xml 的内容和仓库里登记的源文件 src-tauri\/linux\/stabledge-seplugin\.xml 不一致$/,
    );
  }
});

test("内容比对：没取出来、取文件的命令失败，每个文件各报一项；别的错原样抛出，临时目录照样清掉", () => {
  const absent = extractorWriting(() => null);
  assertOneFailure(
    payloadContentFailures(PKG_KIND.RPM, PACKAGE, REPO_ROOT, absent),
    /^取不出 .*stabledge-seplugin\.xml，没法和 .*stabledge-seplugin\.xml 比对内容$/,
  );
  const fromDeb = payloadContentFailures(PKG_KIND.DEB, PACKAGE, REPO_ROOT, absent);
  assert.equal(fromDeb.length, Object.keys(packagedSources(PKG_KIND.DEB)).length);
  assert.ok(
    fromDeb.every((failure) => failure.startsWith("取不出 ")),
    fromDeb.join(" | "),
  );

  const failing = () => {
    throw new CheckError(CHECK_EXIT.FAILED, "tar: Not found in archive");
  };
  assertOneFailure(
    payloadContentFailures(PKG_KIND.RPM, PACKAGE, REPO_ROOT, failing),
    /^取不出 .*stabledge-seplugin\.xml，没法和 .* 比对内容：tar: Not found in archive$/,
  );

  const calls = [];
  const broken = (kind, file, dir, installed) => {
    calls.push({ dir, installed });
    throw new TypeError("boom");
  };
  assert.throws(() => payloadContentFailures(PKG_KIND.RPM, PACKAGE, REPO_ROOT, broken), /boom/);
  assert.equal(calls.length, 1);
  assert.ok(!fs.existsSync(calls[0].dir), `临时目录还在：${calls[0].dir}`);
});
