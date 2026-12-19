import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { UPDATER_ENV } from "../release-updater.mjs";
import { requiredRevision } from "./apply-revision.mjs";
import { DAB_ENV, MAIN_ROWS, ROWS, packageNames, statePath } from "./register-release-core.mjs";
import {
  OTHER_GPG_PUBLIC_KEY,
  UPLOAD_SECRET,
  adminToken,
  sent,
  startBackend,
  updaterKeyPair,
  updaterSignature,
} from "./register-release-testkit.mjs";
import {
  CHECKSUMS_NAME,
  PUBLISHED_KEY_NAME,
  REHEARSAL_NOTE_NAME,
  RELEASE_PUBLIC_KEY,
  checksumsText,
} from "./sign-packages-core.mjs";

const SCRIPT = fileURLToPath(new URL("./register-release.mjs", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const { version: VERSION } = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf-8"),
);
const NAMES = packageNames(VERSION, requiredRevision(REPO_ROOT));
const TOKEN_SECONDS = 3600;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
/** 子进程要靠这几个变量才起得来（Windows 上缺 SystemRoot 连网络都初始化不了）；别的一概不带。 */
const PASSTHROUGH_ENV = ["PATH", "SystemRoot", "TEMP", "TMP"];
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const KINDS = MAIN_ROWS.map((row) => row.id);

/**
 * 一个像 sign-packages 产物的目录：四个包（纯终端两个没有更新签名）、图形包的更新签名、校验清单、
 * 发布公钥；外加一份更新说明。
 */
function signedDir(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "register-release-cli-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, "signed");
  fs.mkdirSync(dir);
  const keys = updaterKeyPair();
  const entries = ROWS.map(({ id, role }) => {
    const bytes = Buffer.from(`${id} package`);
    const file = path.join(dir, NAMES[id]);
    fs.writeFileSync(file, bytes);
    if (role === "updater") {
      fs.writeFileSync(`${file}.sig`, `${updaterSignature(bytes, keys.privateKey)}\n`);
    }
    return { name: NAMES[id], sha256: sha256(bytes) };
  });
  fs.writeFileSync(path.join(dir, CHECKSUMS_NAME), checksumsText(entries));
  fs.copyFileSync(path.join(REPO_ROOT, RELEASE_PUBLIC_KEY), path.join(dir, PUBLISHED_KEY_NAME));
  const notes = path.join(base, "notes.txt");
  fs.writeFileSync(notes, "fixes\n");
  return { dir, notes, keys, args: ["--dir", dir, "--notes-file", notes] };
}

/** 跑一次脚本。环境是从头搭的：开发机上真的令牌、地址不会被带进测试。 */
async function run(args, env) {
  const base = Object.fromEntries(
    PASSTHROUGH_ENV.filter((name) => process.env[name]).map((name) => [name, process.env[name]]),
  );
  try {
    const out = await promisify(execFile)(process.execPath, [SCRIPT, ...args], {
      env: { ...base, ...env },
    });
    return { code: 0, stdout: out.stdout, stderr: out.stderr };
  } catch (err) {
    return { code: err.code, stdout: err.stdout, stderr: err.stderr };
  }
}

/** token 不给就是「没设令牌」。 */
const backendEnv = (backend, pubkey, token) => ({
  [UPDATER_ENV.PUBKEY]: pubkey,
  [DAB_ENV.BASE_URL]: backend.url,
  [DAB_ENV.ALLOW_INSECURE]: "1",
  ...(token ? { [DAB_ENV.TOKEN]: token } : {}),
});

test("the script registers both packages, and a second run has nothing left to do", async (t) => {
  const backend = await startBackend(t);
  const signed = signedDir(t);
  const token = adminToken(TOKEN_SECONDS);
  const env = backendEnv(backend, signed.keys.pubkey, token);
  const first = await run(signed.args, env);
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, /2 个包都已登记，记录还是草稿/);
  assert.match(first.stdout, /纯终端包这次没登（没加 --with-terminal）/);
  assert.match(first.stdout, /后端校验：pending/);
  assert.deepEqual(
    backend.release.artifacts.map((artifact) => [artifact.filename, artifact.signature]),
    KINDS.map((kind) => [
      NAMES[kind],
      fs.readFileSync(path.join(signed.dir, `${NAMES[kind]}.sig`), "utf-8").trim(),
    ]),
  );
  assert.equal(backend.release.release_notes, "fixes\n");
  assert.equal(sent(backend, "POST", "/publish").length, 0);

  const stateFile = statePath(signed.dir);
  const state = fs.readFileSync(stateFile, "utf-8");
  assert.equal(path.dirname(stateFile), path.dirname(signed.dir));
  assert.deepEqual(Object.keys(JSON.parse(state).packages), KINDS);
  // 令牌和上传地址里的临时签名都不能落到屏幕上或进度文件里。
  for (const text of [first.stdout, first.stderr, state]) {
    assert.equal(text.includes(token), false);
    assert.equal(text.includes(UPLOAD_SECRET), false);
  }

  const second = await run(signed.args, env);
  assert.equal(second.code, 0, second.stderr);
  assert.match(second.stdout, /接着上一次做/);
  assert.equal(sent(backend, "PUT", "").length, 2);
  assert.equal(backend.release.artifacts.length, 2);

  // 后端带 role 的版本上线以后：加上 --with-terminal 再跑一次，在同一条草稿上补登纯终端两行。
  const third = await run([...signed.args, "--with-terminal"], env);
  assert.equal(third.code, 0, third.stderr);
  assert.match(third.stdout, /4 个包都已登记/);
  assert.equal(sent(backend, "PUT", "").length, 4);
  assert.deepEqual(
    backend.release.artifacts.map((artifact) => [
      artifact.filename,
      artifact.role ?? "updater",
      "signature" in artifact,
    ]),
    ROWS.map((row) => [NAMES[row.id], row.role, row.role === "updater"]),
  );
  const saved = JSON.parse(fs.readFileSync(stateFile, "utf-8"));
  assert.deepEqual(
    Object.keys(saved.packages),
    ROWS.map((row) => row.id),
  );
});

test("a terminal package with an update signature beside it is refused", async (t) => {
  const backend = await startBackend(t);
  const signed = signedDir(t);
  const env = backendEnv(backend, signed.keys.pubkey, adminToken(TOKEN_SECONDS));
  const terminalDeb = path.join(signed.dir, NAMES["terminal-deb"]);
  fs.writeFileSync(`${terminalDeb}.sig`, "stray\n");
  // 只登图形包时不看纯终端包；要登它们时，旁边的 .sig 说明签错了包，不联网。
  const dry = await run([...signed.args, "--dry-run"], env);
  assert.equal(dry.code, 0, dry.stderr);
  const refused = await run([...signed.args, "--with-terminal"], env);
  assert.equal(refused.code, EXIT_FAILED);
  assert.match(refused.stderr, /stabledge-tui_.*纯终端包不登记更新签名/);
  assert.equal(backend.requests.length, 0);
});

test("a dry run checks the files and sends nothing, even without a token", async (t) => {
  const backend = await startBackend(t);
  const signed = signedDir(t);
  const env = backendEnv(backend, signed.keys.pubkey);
  const result = await run([...signed.args, "--dry-run"], env);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /将要发出的请求/);
  assert.match(result.stdout, new RegExp(`"filename":"${NAMES.rpm}"`));
  assert.match(result.stdout, new RegExp(`正式运行前要先解决：.*${DAB_ENV.TOKEN}`));
  assert.equal(backend.requests.length, 0);
  assert.equal(fs.existsSync(statePath(signed.dir)), false);
});

test("nothing is sent when a package, its update signature or SHA256SUMS disagree", async (t) => {
  const backend = await startBackend(t);
  const token = adminToken(TOKEN_SECONDS);

  // 签完更新签名以后包又变了（比如又做了一次 rpm 签名），校验清单也跟着重出了：更新签名对不上。
  const resigned = signedDir(t);
  const rpm = Buffer.from("rpm package, signed again");
  fs.writeFileSync(path.join(resigned.dir, NAMES.rpm), rpm);
  const deb = fs.readFileSync(path.join(resigned.dir, NAMES.deb));
  const entries = [
    { name: NAMES.deb, sha256: sha256(deb) },
    { name: NAMES.rpm, sha256: sha256(rpm) },
  ];
  fs.writeFileSync(path.join(resigned.dir, CHECKSUMS_NAME), checksumsText(entries));
  const resignedEnv = backendEnv(backend, resigned.keys.pubkey, token);
  const staleSignature = await run(resigned.args, resignedEnv);
  assert.equal(staleSignature.code, EXIT_FAILED);
  assert.match(staleSignature.stderr, /\.rpm 的更新签名（.*）不能用：\.sig 与文件内容对不上/);

  // 更新签名对得上，但包不是校验清单里登记的那个（不是 GPG 签名时的文件）。
  const swapped = signedDir(t);
  const stale = [
    { name: NAMES.deb, sha256: sha256(Buffer.from("another deb")) },
    { name: NAMES.rpm, sha256: sha256(Buffer.from("rpm package")) },
  ];
  fs.writeFileSync(path.join(swapped.dir, CHECKSUMS_NAME), checksumsText(stale));
  const swappedEnv = backendEnv(backend, swapped.keys.pubkey, token);
  const staleChecksums = await run(swapped.args, swappedEnv);
  assert.equal(staleChecksums.code, EXIT_FAILED);
  assert.match(staleChecksums.stderr, /\.deb 和校验清单对不上/);

  // 别的更新密钥签的。
  const otherKey = signedDir(t);
  const wrongKey = await run(otherKey.args, resignedEnv);
  assert.equal(wrongKey.code, EXIT_FAILED);
  assert.match(wrongKey.stderr, /更新签名（.*）不能用/);

  assert.equal(backend.requests.length, 0);
});

test("rehearsal output needs an explicit flag; missing options are usage errors", async (t) => {
  const backend = await startBackend(t);
  const signed = signedDir(t);
  fs.writeFileSync(path.join(signed.dir, REHEARSAL_NOTE_NAME), "rehearsal\n");
  const env = backendEnv(backend, signed.keys.pubkey, adminToken(TOKEN_SECONDS));
  const refused = await run(signed.args, env);
  assert.equal(refused.code, EXIT_FAILED);
  assert.match(refused.stderr, /是演练签名的产物/);
  assert.equal(backend.requests.length, 0);

  // 标记文件被删了，但随产物放的公钥不是发布公钥，或者公钥也不在了：一样按演练算。
  const keyFile = path.join(signed.dir, PUBLISHED_KEY_NAME);
  fs.rmSync(path.join(signed.dir, REHEARSAL_NOTE_NAME));
  fs.writeFileSync(keyFile, OTHER_GPG_PUBLIC_KEY);
  const otherKey = await run(signed.args, env);
  assert.equal(otherKey.code, EXIT_FAILED);
  assert.match(otherKey.stderr, /是演练签名的产物（.*不是发布公钥/);
  fs.rmSync(keyFile);
  const noKey = await run(signed.args, env);
  assert.equal(noKey.code, EXIT_FAILED);
  assert.match(noKey.stderr, /是演练签名的产物（.*没有公钥文件/);
  assert.equal(backend.requests.length, 0);

  const allowed = await run([...signed.args, "--allow-rehearsal"], env);
  assert.equal(allowed.code, 0, allowed.stderr);
  assert.match(allowed.stdout, /只能登记到测试环境/);

  const usage = await run(["--dir", signed.dir], env);
  assert.equal(usage.code, EXIT_USAGE);
  assert.match(usage.stderr, /缺参数：--notes-file/);
  const unknown = await run([...signed.args, "--token", "x"], env);
  assert.equal(unknown.code, EXIT_USAGE);
});
