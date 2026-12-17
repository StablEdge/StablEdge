import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  SIG_EXT,
  embeddedOffset,
  installedBytes,
  parseInstalledFiles,
  renameKernel,
  sha256Hex,
  shellKernelIssues,
  verifyUpdaterSignature,
  windowsArtifactNames,
} from "./installer-shell-release.mjs";

const VERSION = "0.4.5";

test("the shell takes the public setup name and the kernel moves to -nsis", () => {
  assert.deepEqual(windowsArtifactNames(VERSION), {
    setup: "StablEdge_0.4.5_x64-setup.exe",
    kernel: "StablEdge_0.4.5_x64-nsis.exe",
  });
});

// ── 安装后文件总字节数 ───────────────────────────────────────

const MAIN = "D:\\repo\\src-tauri\\target\\release\\agent-desktop.exe";
const SIDECAR = "D:\\repo\\src-tauri\\binaries\\agent-sidecar-x86_64-pc-windows-msvc.exe";
const RESOURCE = "D:\\repo\\src-tauri\\..\\node_modules\\pkg\\index.js";
const NSI = [
  "\uFEFFUnicode true",
  `!define MAINBINARYSRCPATH "${MAIN}"`,
  '!define WEBVIEW2BOOTSTRAPPERPATH ""',
  "Section WebView2",
  '        File "/oname=$TEMP\\MicrosoftEdgeWebview2Setup.exe" "${WEBVIEW2BOOTSTRAPPERPATH}"',
  '        File "/oname=$TEMP\\MicrosoftEdgeWebView2RuntimeInstaller.exe" "${WEBVIEW2INSTALLERPATH}"',
  "SectionEnd",
  "Section Install",
  '  File "${MAINBINARYSRCPATH}"',
  `    File /a "/oname=skill-runtime\\node_modules\\pkg\\index.js" "${RESOURCE}"`,
  `    File /a "/oname=agent-sidecar.exe" "${SIDECAR}"`,
  '  ; File "commented out"',
  "SectionEnd",
].join("\r\n");
const nsiReplace = (from, to) => {
  assert.ok(NSI.includes(from), `fixture text not found: ${from}`);
  return NSI.replace(from, to);
};

test("installed files are the main binary plus every resource and sidecar", () => {
  assert.deepEqual(parseInstalledFiles(NSI), [
    { dest: "agent-desktop.exe", source: MAIN },
    { dest: "skill-runtime\\node_modules\\pkg\\index.js", source: RESOURCE },
    { dest: "agent-sidecar.exe", source: SIDECAR },
  ]);
});

test("the byte total sums the source files", () => {
  const sizes = { [MAIN]: 30, [SIDECAR]: 20, [RESOURCE]: 5 };
  assert.equal(
    installedBytes(parseInstalledFiles(NSI), (file) => sizes[file]),
    55,
  );
});

test("unknown File forms, a missing main binary and duplicate targets stop the build", () => {
  const unknown = nsiReplace(
    `File /a "/oname=agent-sidecar.exe"`,
    `File /r "/oname=agent-sidecar.exe"`,
  );
  assert.throws(() => parseInstalledFiles(unknown), /unrecognized File line/);
  const noMain = nsiReplace('  File "${MAINBINARYSRCPATH}"\r\n', "");
  assert.throws(() => parseInstalledFiles(noMain), /expected one main binary, found 0/);
  const noDefine = nsiReplace(`!define MAINBINARYSRCPATH "${MAIN}"\r\n`, "");
  assert.throws(() => parseInstalledFiles(noDefine), /expected one main binary/);
  const twice = nsiReplace("/oname=agent-sidecar.exe", "/oname=Agent-Desktop.exe");
  assert.throws(() => parseInstalledFiles(twice), /duplicate install destination/);
});

// ── 内核改名 ─────────────────────────────────────────────────

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), "stabledge-i4-test-"));

test("renaming moves the kernel and its updater signature byte for byte", (t) => {
  const dir = scratch();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const names = windowsArtifactNames(VERSION);
  fs.writeFileSync(path.join(dir, names.setup), "kernel");
  fs.writeFileSync(path.join(dir, `${names.setup}${SIG_EXT}`), "sig");
  const kernel = renameKernel(dir, names);
  assert.equal(kernel, path.join(dir, names.kernel));
  assert.equal(fs.readFileSync(kernel, "utf8"), "kernel");
  assert.equal(fs.readFileSync(`${kernel}${SIG_EXT}`, "utf8"), "sig");
  assert.deepEqual(fs.readdirSync(dir).sort(), [names.kernel, `${names.kernel}${SIG_EXT}`]);
});

test("renaming works without an updater signature", (t) => {
  const dir = scratch();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const names = windowsArtifactNames(VERSION);
  fs.writeFileSync(path.join(dir, names.setup), "kernel");
  renameKernel(dir, names);
  assert.deepEqual(fs.readdirSync(dir), [names.kernel]);
});

// ── 外壳内嵌内核 ─────────────────────────────────────────────

const KERNEL = randomBytes(100 * 1024);
const shellWith = (...parts) => Buffer.concat(parts);
const hashText = (bytes) => Buffer.from(sha256Hex(bytes), "ascii");

test("the kernel is found byte for byte even after a decoy of its head", () => {
  const decoy = shellWith(KERNEL.subarray(0, 64 * 1024), randomBytes(16));
  const prefix = randomBytes(333);
  const shell = shellWith(prefix, decoy, KERNEL, randomBytes(50));
  assert.equal(embeddedOffset(shell, KERNEL), prefix.length + decoy.length);
});

test("a missing, truncated or empty kernel is not found", () => {
  assert.equal(embeddedOffset(randomBytes(4096), KERNEL), -1);
  assert.equal(embeddedOffset(shellWith(randomBytes(10), KERNEL.subarray(0, -1)), KERNEL), -1);
  assert.equal(embeddedOffset(KERNEL, Buffer.alloc(0)), -1);
});

test("the shell must carry the kernel and its hash constant", () => {
  const good = shellWith(randomBytes(64), hashText(KERNEL), randomBytes(64), KERNEL);
  assert.deepEqual(shellKernelIssues(good, KERNEL), []);
  const noHash = shellWith(randomBytes(64), KERNEL);
  assert.equal(shellKernelIssues(noHash, KERNEL).length, 1);
  const other = Buffer.from(KERNEL);
  other[other.length - 1] ^= 0xff;
  const rebuilt = shellWith(hashText(other), other);
  assert.equal(shellKernelIssues(rebuilt, KERNEL).length, 2);
});

// ── updater 签名 ─────────────────────────────────────────────

const KEY_ID = Buffer.from("0123456789abcdef", "hex");
const TRUSTED = "timestamp:1763100000\tfile:StablEdge_0.4.5_x64-setup.exe";
const b64 = (text) => Buffer.from(text, "utf8").toString("base64");

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  const line = Buffer.concat([Buffer.from("Ed"), KEY_ID, raw]).toString("base64");
  return { privateKey, pubkey: b64(`untrusted comment: minisign public key: TEST\n${line}\n`) };
}

/** 与 tauri bundler 相同的产物形态：minisign 四行文本再整体 base64。 */
function minisign(data, privateKey, { prehashed = true, keyId = KEY_ID, trusted = TRUSTED } = {}) {
  const message = prehashed ? createHash("blake2b512").update(data).digest() : data;
  const signature = sign(null, message, privateKey);
  const global = sign(null, Buffer.concat([signature, Buffer.from(trusted, "utf8")]), privateKey);
  const alg = Buffer.from(prehashed ? "ED" : "Ed");
  const first = Buffer.concat([alg, keyId, signature]).toString("base64");
  return b64(
    `untrusted comment: signature from tauri secret key\n${first}\n` +
      `trusted comment: ${trusted}\n${global.toString("base64")}\n`,
  );
}

test("a prehashed or legacy signature over the kernel verifies", () => {
  const { privateKey, pubkey } = keyPair();
  assert.equal(verifyUpdaterSignature(KERNEL, minisign(KERNEL, privateKey), pubkey), null);
  const legacy = minisign(KERNEL, privateKey, { prehashed: false });
  assert.equal(verifyUpdaterSignature(KERNEL, legacy, pubkey), null);
});

test("a kernel changed after signing fails verification", () => {
  const { privateKey, pubkey } = keyPair();
  const sig = minisign(KERNEL, privateKey);
  const resigned = Buffer.concat([KERNEL, Buffer.from("authenticode")]);
  assert.match(verifyUpdaterSignature(resigned, sig, pubkey), /对不上/);
});

test("another key, a forged trusted comment or garbage is rejected", () => {
  const { privateKey, pubkey } = keyPair();
  // 别的私钥签、却冒用同一个 key id：key id 对得上，Ed25519 验不过。
  const foreign = minisign(KERNEL, keyPair().privateKey);
  assert.match(verifyUpdaterSignature(KERNEL, foreign, pubkey), /对不上/);
  const otherId = minisign(KERNEL, privateKey, { keyId: Buffer.alloc(8) });
  assert.match(verifyUpdaterSignature(KERNEL, otherId, pubkey), /不是这把发行公钥/);
  const lines = Buffer.from(minisign(KERNEL, privateKey), "base64").toString("utf8");
  const forged = b64(lines.replace("file:StablEdge", "file:Other"));
  assert.match(verifyUpdaterSignature(KERNEL, forged, pubkey), /可信注释/);
  assert.match(verifyUpdaterSignature(KERNEL, b64("not a signature"), pubkey), /格式不对/);
  assert.match(verifyUpdaterSignature(KERNEL, minisign(KERNEL, privateKey), b64("x")), /公钥/);
});
