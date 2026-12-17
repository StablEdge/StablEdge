import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  AGENT_CONF_TEXT,
  CHECKSUMS_NAME,
  MARKER_MAGIC,
  MAX_PASSPHRASE_BYTES,
  NO_PINENTRY_PROGRAM,
  REMOTE_AGENT_CONF_TEXT,
  RELEASE_KEY_FINGERPRINT,
  RELEASE_PUBLIC_KEY,
  WORK_DIR_PREFIX,
  armoredKeyFingerprint,
  checksumsText,
  detachedSignatureProblems,
  filesystemOf,
  findOnPath,
  formatFingerprint,
  leftoverWorkDirs,
  listingDifference,
  markerText,
  outputPaths,
  packageNameProblems,
  processesUsing,
  rehearsalReason,
  passphraseFromBytes,
  remoteModeProblems,
  rpmSignDefines,
  rpmSignatureProblems,
  secretKeyFingerprints,
  secretKeygrips,
  sessionProblems,
  workDirProblems,
} from "./sign-packages-core.mjs";

const REPO_KEY_URL = new URL(`../../${RELEASE_PUBLIC_KEY}`, import.meta.url);
const OTHER_FINGERPRINT = "0123456789ABCDEF0123456789ABCDEF01234567";
const RUNTIME_DIR = "/run/user/1000";
const WORK_DIR = `${RUNTIME_DIR}/${WORK_DIR_PREFIX}Ab12Cd`;

/** 把一段密钥包正文包成公钥文件；newFormat 决定包头用新格式还是旧格式。 */
function armor(body, { newFormat = false, version = body[0], tag = 6 } = {}) {
  const content = Buffer.from(body);
  content[0] = version;
  const header = newFormat
    ? Buffer.from([0xc0 | tag, 255, 0, 0, content.length >> 8, content.length & 0xff])
    : Buffer.from([0x80 | (tag << 2) | 1, content.length >> 8, content.length & 0xff]);
  const base64 = Buffer.concat([header, content]).toString("base64");
  return [
    "-----BEGIN PGP PUBLIC KEY BLOCK-----",
    "Comment: test",
    "",
    ...base64.match(/.{1,64}/g),
    "=AAAA",
    "-----END PGP PUBLIC KEY BLOCK-----",
    "",
  ].join("\n");
}

test("仓库里留的公钥就是钉住指纹的那一把；Windows 换行的同一份文件算出来一样", () => {
  const text = readFileSync(REPO_KEY_URL, "utf8");
  assert.equal(armoredKeyFingerprint(text), RELEASE_KEY_FINGERPRINT);
  assert.equal(armoredKeyFingerprint(text.replace(/\r?\n/g, "\r\n")), RELEASE_KEY_FINGERPRINT);
  assert.equal(
    formatFingerprint(RELEASE_KEY_FINGERPRINT),
    "AFAF A74B 7987 5D8D 63AF 297C 6445 D0D2 F5DD FAEA",
  );
});

test("指纹按 RFC 4880 算，包头新旧两种写法结果一样；不是 v4 公钥的文件不认", () => {
  const body = Buffer.from([4, 1, 2, 3, 4, 1, 0, 8, 0xff, 0, 17, 1, 0, 1]);
  const expected = createHash("sha1")
    .update(Buffer.from([0x99, 0, body.length]))
    .update(body)
    .digest("hex")
    .toUpperCase();
  assert.equal(armoredKeyFingerprint(armor(body)), expected);
  assert.equal(armoredKeyFingerprint(armor(body, { newFormat: true })), expected);
  assert.throws(() => armoredKeyFingerprint(armor(body, { version: 5 })), /只认 v4/);
  assert.throws(() => armoredKeyFingerprint(armor(body, { tag: 2 })), /不是公钥/);
  assert.throws(() => armoredKeyFingerprint("hello"), /不是 ASCII 封装/);
  const truncated = armor(body).split("\n");
  truncated[3] = truncated[3].slice(0, 8);
  assert.throws(() => armoredKeyFingerprint(truncated.join("\n")), /不完整/);
});

test("产物目录算不算演练：有标记文件算；没有标记但随产物的公钥不是发布公钥、读不出、不在，也算", () => {
  const releaseKey = readFileSync(REPO_KEY_URL, "utf8");
  const otherKey = armor(Buffer.from([4, 1, 2, 3, 4, 1, 0, 8, 0xff, 0, 17, 1, 0, 1]));
  assert.equal(rehearsalReason(false, releaseKey), null);
  assert.match(rehearsalReason(true, releaseKey), /REHEARSAL-NOT-FOR-RELEASE\.txt/);
  assert.match(
    rehearsalReason(false, otherKey),
    /不是发布公钥（指纹 [0-9A-F]{4}( [0-9A-F]{4}){9}）/,
  );
  assert.match(rehearsalReason(false, "hello"), /读不出指纹（不是 ASCII 封装/);
  assert.match(rehearsalReason(false, null), /没有公钥文件 stabledge-release\.asc/);
});

test("私钥列表：只取主钥的指纹，子钥的不算", () => {
  const listing = [
    "sec:u:4096:1:6445D0D2F5DDFAEA:1763600000:1826672000::u:::scESC:::+:::23::0:",
    `fpr:::::::::${RELEASE_KEY_FINGERPRINT}:`,
    "grp:::::::::0000000000000000000000000000000000000000:",
    "uid:u::::1763600000::HASH::StablEdge Release Signing <info@stabledge.com>::::::::::0:",
    "ssb:u:4096:1:AAAAAAAAAAAAAAAA:1763600000::::::e:::+:::23:",
    `fpr:::::::::${OTHER_FINGERPRINT}:`,
  ].join("\n");
  assert.deepEqual(secretKeyFingerprints(listing), [RELEASE_KEY_FINGERPRINT]);
  assert.deepEqual(secretKeyFingerprints(""), []);
});

test("keygrip：主钥和子钥各取自己的那一行；公钥列表里的不算", () => {
  const primaryGrip = "C12F63CA3BD019ABD756D5472EA62EE3C086A8C2";
  const subGrip = "1111111111111111111111111111111111111111";
  const listing = [
    "sec:u:4096:1:6445D0D2F5DDFAEA:1763600000:1826672000::u:::scESC:::+:::23::0:",
    `fpr:::::::::${RELEASE_KEY_FINGERPRINT}:`,
    `grp:::::::::${primaryGrip}:`,
    "uid:u::::1763600000::HASH::StablEdge Release Signing <info@stabledge.com>::::::::::0:",
    "ssb:u:4096:1:AAAAAAAAAAAAAAAA:1763600000::::::e:::+:::23:",
    `fpr:::::::::${OTHER_FINGERPRINT}:`,
    `grp:::::::::${subGrip}:`,
    "pub:u:4096:1:BBBBBBBBBBBBBBBB:1763600000:::u:::scESC::::::23::0:",
    `grp:::::::::${"2".repeat(40)}:`,
  ].join("\n");
  assert.deepEqual(secretKeygrips(listing), [primaryGrip, subGrip]);
  assert.deepEqual(secretKeygrips(""), []);
});

test("远程模式的口令：去掉结尾的回车，空的、超长的不收，报错里不带内容", () => {
  const secret = "s3cret-口令";
  assert.equal(passphraseFromBytes(Buffer.from(`${secret}\r`)).toString(), secret);
  assert.equal(passphraseFromBytes(Buffer.from(secret)).toString(), secret);
  const source = Buffer.from(secret);
  const copy = passphraseFromBytes(source);
  source.fill(0);
  assert.equal(copy.toString(), secret, "返回的是副本，调用方清零自己那份不影响");
  assert.throws(() => passphraseFromBytes(Buffer.from("\r")), /空的/);
  assert.throws(() => passphraseFromBytes(Buffer.alloc(0)), /空的/);
  const long = Buffer.alloc(MAX_PASSPHRASE_BYTES + 1, "x");
  assert.throws(
    () => passphraseFromBytes(long),
    (err) => /超过/.test(err.message) && !err.message.includes("xxx"),
  );
  assert.equal(
    passphraseFromBytes(long.subarray(0, MAX_PASSPHRASE_BYTES)).length,
    MAX_PASSPHRASE_BYTES,
  );
});

test("校验清单：按文件名排序，格式是 sha256sum -c 认的", () => {
  const text = checksumsText([
    { name: "stabledge_0.4.5-1_amd64.deb", sha256: "b".repeat(64) },
    { name: "stabledge-0.4.5-1.x86_64.rpm", sha256: "a".repeat(64) },
  ]);
  assert.equal(
    text,
    `${"a".repeat(64)}  stabledge-0.4.5-1.x86_64.rpm\n${"b".repeat(64)}  stabledge_0.4.5-1_amd64.deb\n`,
  );
});

test("分离签名：只有「这把钥匙签的、验证通过」才算过", () => {
  const valid = (signer) =>
    `[GNUPG:] VALIDSIG ${signer} 2026-11-20 1763600000 0 4 0 1 10 00 ${signer}`;
  const good = `[GNUPG:] NEWSIG\n[GNUPG:] GOODSIG 6445D0D2F5DDFAEA x\n${valid(RELEASE_KEY_FINGERPRINT)}`;
  assert.deepEqual(detachedSignatureProblems(good, RELEASE_KEY_FINGERPRINT), []);
  assert.match(
    detachedSignatureProblems(valid(OTHER_FINGERPRINT), RELEASE_KEY_FINGERPRINT)[0],
    /不是这把钥匙出的/,
  );
  assert.match(
    detachedSignatureProblems("[GNUPG:] BADSIG 6445D0D2F5DDFAEA x", RELEASE_KEY_FINGERPRINT)[0],
    /BADSIG/,
  );
  assert.match(
    detachedSignatureProblems("[GNUPG:] ERRSIG 6445D0D2F5DDFAEA 1 10 00 1763600000 9", "X")[0],
    /ERRSIG/,
  );
  assert.match(detachedSignatureProblems("gpg: no signature", "X")[0], /没有验证通过的签名/);
});

test("rpm 签名：按指纹结尾认钥匙；没签名、没公钥、别人签的、校验值不对都不算过", () => {
  const output = (signature) =>
    [
      "/out/stabledge-0.4.5-1.x86_64.rpm:",
      `    ${signature}`,
      "    Header SHA256 digest: OK",
      "    Payload SHA256 digest: OK",
    ].join("\n");
  const ok = "Header V4 RSA/SHA512 Signature, key ID f5ddfaea: OK";
  assert.deepEqual(rpmSignatureProblems(output(ok), RELEASE_KEY_FINGERPRINT), []);
  const long = "Header OpenPGP V4 RSA/SHA512 signature, key ID 6445d0d2f5ddfaea: OK";
  assert.deepEqual(rpmSignatureProblems(output(long), RELEASE_KEY_FINGERPRINT), []);
  const noKey = "Header V4 RSA/SHA512 Signature, key ID f5ddfaea: NOKEY";
  assert.match(rpmSignatureProblems(output(noKey), RELEASE_KEY_FINGERPRINT)[0], /没有通过验证/);
  assert.match(rpmSignatureProblems(output(ok), OTHER_FINGERPRINT)[0], /不是这把钥匙出的/);
  assert.match(
    rpmSignatureProblems(output("Header SHA1 digest: OK"), RELEASE_KEY_FINGERPRINT)[0],
    /没有签名/,
  );
  const badDigest = `${output(ok)}\n    MD5 digest: BAD (Expected 1 != 2)`;
  assert.match(rpmSignatureProblems(badDigest, RELEASE_KEY_FINGERPRINT)[0], /校验值不对/);
});

test("rpmsign 用的 gpg 和钥匙环目录都明着给；工具只从 PATH 的绝对目录里找", () => {
  const keyring = "/run/user/1000/stabledge-sign.AbCdEf/gnupg";
  assert.deepEqual(rpmSignDefines(RELEASE_KEY_FINGERPRINT, "/usr/bin/gpg", keyring), [
    "__gpg /usr/bin/gpg",
    `_gpg_path ${keyring}`,
    `_gpg_name ${RELEASE_KEY_FINGERPRINT}`,
    "_gpg_digest_algo sha512",
  ]);
  const present = ["/usr/local/bin/gpg", "/usr/bin/gpg", "gpg", "bin/gpg"];
  const isExecutable = (file) => present.includes(file);
  const searchPath = ":bin:/opt/x:/usr/bin:/usr/local/bin";
  assert.equal(findOnPath("gpg", searchPath, isExecutable), "/usr/bin/gpg");
  assert.equal(findOnPath("gpg2", "/usr/bin:/usr/local/bin", isExecutable), null);
  assert.equal(findOnPath("gpg", undefined, isExecutable), null);
});

test("内存目录：按最长的挂载点判文件系统", () => {
  const mounts = [
    "/dev/mapper/vg-lv / ext4 rw,relatime 0 0",
    "tmpfs /run tmpfs rw,nosuid 0 0",
    "tmpfs /run/user/1000 tmpfs rw,nosuid,nodev 0 0",
    "/dev/sda1 /run/media ext4 rw 0 0",
    "",
  ].join("\n");
  assert.equal(filesystemOf(mounts, RUNTIME_DIR), "tmpfs");
  assert.equal(filesystemOf(mounts, "/run/media/usb"), "ext4");
  assert.equal(filesystemOf(mounts, "/home/u"), "ext4");
  assert.equal(filesystemOf("", "/home/u"), null);
});

test("删临时目录之前：位置、名字、标记三样都对才放行", () => {
  const marker = markerText(WORK_DIR);
  assert.ok(marker.startsWith(MARKER_MAGIC));
  assert.deepEqual(workDirProblems(WORK_DIR, RUNTIME_DIR, marker), []);
  assert.deepEqual(workDirProblems(WORK_DIR, `${RUNTIME_DIR}/`, marker), []);
  for (const [dir, markerGiven, pattern] of [
    [WORK_DIR, null, /标记/],
    [WORK_DIR, markerText(`${WORK_DIR}x`), /标记/],
    [`${RUNTIME_DIR}/gnupg`, markerText(`${RUNTIME_DIR}/gnupg`), /开头/],
    [`/home/u/${WORK_DIR_PREFIX}x`, markerText(`/home/u/${WORK_DIR_PREFIX}x`), /不在内存目录/],
    [`${WORK_DIR}/sub`, markerText(`${WORK_DIR}/sub`), /不在内存目录/],
    [`${RUNTIME_DIR}/x/../${WORK_DIR_PREFIX}y`, marker, /不是规范的绝对路径/],
    [`${WORK_DIR}/`, marker, /不是规范的绝对路径/],
    [`${WORK_DIR_PREFIX}y`, marker, /不是规范的绝对路径/],
    [RUNTIME_DIR, markerText(RUNTIME_DIR), /不在内存目录/],
  ]) {
    assert.match(workDirProblems(dir, RUNTIME_DIR, markerGiven)[0], pattern, dir);
  }
  assert.match(workDirProblems(WORK_DIR, undefined, marker)[0], /不在内存目录/);
});

test("开始签名前：内存目录第一层里名字是本脚本临时目录前缀的都算留下的，别的不算", () => {
  const names = ["bus", "gnupg", `${WORK_DIR_PREFIX}Zz9`, "systemd", `${WORK_DIR_PREFIX}Ab12Cd`];
  assert.deepEqual(leftoverWorkDirs(names), [`${WORK_DIR_PREFIX}Ab12Cd`, `${WORK_DIR_PREFIX}Zz9`]);
  assert.deepEqual(leftoverWorkDirs(["bus", "gnupg", `x${WORK_DIR_PREFIX}y`]), []);
  assert.deepEqual(leftoverWorkDirs([]), []);
});

test("收尾查 ~/.gnupg：前后两份名字清单多出来的、少掉的各自列出；一样时都是空的", () => {
  const before = ["/home/u/.gnupg/", "/home/u/.gnupg/pubring.kbx", "/home/u/.gnupg/S.gpg-agent"];
  const after = ["/home/u/.gnupg/", "/home/u/.gnupg/pubring.kbx", "/home/u/.gnupg/public-keys.d/"];
  assert.deepEqual(listingDifference(before, after), {
    added: ["/home/u/.gnupg/public-keys.d/"],
    removed: ["/home/u/.gnupg/S.gpg-agent"],
  });
  assert.deepEqual(listingDifference(before, [...before].reverse()), { added: [], removed: [] });
  // 目录原先不存在（空清单）、签完多出来：连目录本身一起报。
  assert.deepEqual(listingDifference([], ["/home/u/.gnupg/x", "/home/u/.gnupg/"]), {
    added: ["/home/u/.gnupg/", "/home/u/.gnupg/x"],
    removed: [],
  });
  assert.deepEqual(listingDifference([], []), { added: [], removed: [] });
});

test("还在用临时目录的进程：命令行里提到它或它下面的路径才算", () => {
  const processes = [
    { pid: "10", argv: ["gpg-agent", "--homedir", `${WORK_DIR}/gnupg`, "--daemon"] },
    { pid: "11", argv: ["keyboxd", `--homedir=${WORK_DIR}`] },
    { pid: "12", argv: ["gpg-agent", "--homedir", "/home/u/.gnupg"] },
    { pid: "13", argv: ["ls", `${WORK_DIR}-other`] },
    { pid: "14", argv: [] },
  ];
  assert.deepEqual(processesUsing(processes, WORK_DIR), ["10", "11"]);
});

test("用发布密钥时必须本人在机器前的终端里；演练不限制", () => {
  const remote = { SSH_CONNECTION: "a b c d", SSH_TTY: "/dev/pts/1" };
  assert.deepEqual(sessionProblems({ releaseKey: true, env: {}, interactive: true }), []);
  assert.deepEqual(sessionProblems({ releaseKey: false, env: remote, interactive: false }), []);
  const overSsh = sessionProblems({ releaseKey: true, env: remote, interactive: true });
  assert.equal(overSsh.length, 1);
  assert.match(overSsh[0], /远程登录的会话（SSH_CONNECTION、SSH_TTY）/);
  const piped = sessionProblems({ releaseKey: true, env: {}, interactive: false });
  assert.match(piped[0], /不是终端/);
  // 远程模式（用户 12-10 放开）不查这两条，改查 remoteModeProblems。
  const remoteMode = { releaseKey: true, env: remote, interactive: false, remotePassphrase: true };
  assert.deepEqual(sessionProblems(remoteMode), []);
});

test("远程模式：口令要经管道给，并且必须在命令行上确认收尾删除", () => {
  assert.deepEqual(remoteModeProblems({ interactive: false, confirmRemove: true }), []);
  const fromTerminal = remoteModeProblems({ interactive: true, confirmRemove: true });
  assert.equal(fromTerminal.length, 1);
  assert.match(fromTerminal[0], /回显/);
  const unconfirmed = remoteModeProblems({ interactive: false, confirmRemove: false });
  assert.equal(unconfirmed.length, 1);
  assert.match(unconfirmed[0], /--confirm-remove-work-dir/);
});

test("产物的名字；签名代理不缓存口令", () => {
  const deb = "stabledge_0.4.5-1_amd64.deb";
  const rpm = "stabledge-0.4.5-1.x86_64.rpm";
  const out = outputPaths("/out", `/b/deb/${deb}`, `/b/rpm/${rpm}`);
  // 拿 path.join 比：脚本只在 Linux 上跑，但这组测试在 Windows 上也跑。
  assert.deepEqual(out, {
    deb: path.join("/out", deb),
    debSignature: path.join("/out", `${deb}.asc`),
    rpm: path.join("/out", rpm),
    terminal: null,
    checksums: path.join("/out", CHECKSUMS_NAME),
    checksumsSignature: path.join("/out", `${CHECKSUMS_NAME}.asc`),
    publicKey: path.join("/out", "stabledge-release.asc"),
    rehearsalNote: path.join("/out", "REHEARSAL-NOT-FOR-RELEASE.txt"),
  });
  // 纯终端包放同一个目录，deb 一样出 .asc；校验清单和公钥还是那一份。
  const tuiDeb = "stabledge-tui_0.4.5-1_amd64.deb";
  const tuiRpm = "stabledge-tui-0.4.5-1.x86_64.rpm";
  const terminal = { deb: `/b/terminal/${tuiDeb}`, rpm: `/b/terminal/${tuiRpm}` };
  const both = outputPaths("/out", `/b/deb/${deb}`, `/b/rpm/${rpm}`, terminal);
  assert.deepEqual(both.terminal, {
    deb: path.join("/out", tuiDeb),
    debSignature: path.join("/out", `${tuiDeb}.asc`),
    rpm: path.join("/out", tuiRpm),
  });
  assert.equal(both.checksums, out.checksums);
  assert.match(AGENT_CONF_TEXT, /^default-cache-ttl 0$/m);
  assert.match(AGENT_CONF_TEXT, /^max-cache-ttl 0$/m);
  assert.doesNotMatch(AGENT_CONF_TEXT, /allow-preset-passphrase|pinentry-program/);
  // 远程模式：允许预置口令；输入框程序直接失败，口令不对时不会去问人。
  assert.match(REMOTE_AGENT_CONF_TEXT, /^allow-preset-passphrase$/m);
  assert.match(
    REMOTE_AGENT_CONF_TEXT,
    new RegExp(`^pinentry-program ${NO_PINENTRY_PROGRAM}$`, "m"),
  );
  assert.match(REMOTE_AGENT_CONF_TEXT, /^default-cache-ttl [1-9]\d*$/m);
});

test("包按文件名认位置：图形包、纯终端包放反了不签", () => {
  const files = {
    deb: "/b/stabledge_0.4.6-1_amd64.deb",
    rpm: "/b/stabledge-0.4.6-1.x86_64.rpm",
    terminalDeb: "/b/stabledge-tui_0.4.6-1_amd64.deb",
    terminalRpm: "/b/stabledge-tui-0.4.6-1.x86_64.rpm",
  };
  assert.deepEqual(packageNameProblems(files), []);
  assert.deepEqual(packageNameProblems({ deb: files.deb, rpm: files.rpm }), []);
  // 纯终端 rpm 也是 stabledge- 开头，但后面不是数字，不能当图形 rpm。
  const swapped = { deb: files.terminalDeb, rpm: files.terminalRpm };
  assert.deepEqual(packageNameProblems(swapped), [
    "stabledge-tui_0.4.6-1_amd64.deb 看文件名不是图形 deb",
    "stabledge-tui-0.4.6-1.x86_64.rpm 看文件名不是图形 rpm",
  ]);
  const reversed = { ...files, terminalDeb: files.deb };
  assert.match(
    packageNameProblems(reversed)[0],
    /stabledge_0\.4\.6-1_amd64\.deb 看文件名不是纯终端 deb/,
  );
  const half = { ...files, terminalRpm: null };
  assert.deepEqual(packageNameProblems(half), ["纯终端的 deb、rpm 要一起给，或者都不给"]);
});
