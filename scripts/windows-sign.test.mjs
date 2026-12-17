import assert from "node:assert/strict";
import test from "node:test";

import {
  chunk,
  invalidFiles,
  pinPrompt,
  resolveSigningModeFor,
  resolveWindowsSigningMode,
  SIGN_BATCH_SIZE,
  signtoolArgs,
  signtoolVerifyArgs,
  signWindowsFiles,
  verifyWindowsFile,
} from "./windows-sign.mjs";

const ENV = {
  WINDOWS_SIGNING_CERT_THUMBPRINT: "ABCDEF0123456789",
  WINDOWS_SIGNING_TIMESTAMP_URL: "http://timestamp.example.test",
};
const TAIL = ["/sha1", ENV.WINDOWS_SIGNING_CERT_THUMBPRINT];
const STAMP = ["/tr", ENV.WINDOWS_SIGNING_TIMESTAMP_URL, "/td", "sha256", "/fd", "sha256"];

test("signtool uses the machine store unless the user store is requested", () => {
  assert.deepEqual(signtoolArgs("a.exe", ENV), ["sign", "/sm", ...TAIL, ...STAMP, "a.exe"]);
  const user = { ...ENV, STABLEDGE_SIGNING_USER_STORE: "1" };
  assert.deepEqual(signtoolArgs("a.exe", user), ["sign", ...TAIL, ...STAMP, "a.exe"]);
});

test("the file to sign is always the last argument", () => {
  const file = "C:\\Program Files\\StablEdge Setup\\stabledge-setup.exe";
  assert.equal(signtoolArgs(file, ENV).at(-1), file);
});

test("verify uses the default Authenticode policy and never signs", () => {
  assert.deepEqual(signtoolVerifyArgs("a.exe"), ["verify", "/pa", "a.exe"]);
  const calls = [];
  const spawn = (cmd, args) => {
    calls.push([cmd, args]);
    return { status: 0 };
  };
  const env = { WINDOWS_SIGNTOOL_PATH: "C:\\SDK\\signtool.exe" };
  assert.equal(verifyWindowsFile("a.exe", { env, spawn }), 0);
  assert.deepEqual(calls, [[env.WINDOWS_SIGNTOOL_PATH, ["verify", "/pa", "a.exe"]]]);
  assert.equal(verifyWindowsFile("a.exe", { env, spawn: () => ({ status: null }) }), 1);
});

test("every signing call announces the file and the PIN prompt", () => {
  const line = pinPrompt("sign-shell", "bundle\\nsis\\StablEdge_0.4.5_x64-setup.exe");
  assert.match(line, /^\[sign-shell\] /);
  assert.ok(line.includes("StablEdge_0.4.5_x64-setup.exe"));
  assert.ok(line.includes("PIN"));
  const batch = pinPrompt("sign-bundled-pe", ["a.pyd", "b.dll", "c.exe"]);
  assert.ok(batch.includes("3") && batch.includes("a.pyd") && batch.includes("PIN"));
});

test("several files go into one signtool call, after the signing options", () => {
  const files = ["a.pyd", "C:\\x y\\b.dll"];
  assert.deepEqual(signtoolArgs(files, ENV), ["sign", "/sm", ...TAIL, ...STAMP, ...files]);
  assert.deepEqual(signtoolVerifyArgs(files), ["verify", "/pa", ...files]);
});

test("batch signing splits into SIGN_BATCH_SIZE chunks, hides the window, reports failed batches", () => {
  const files = Array.from({ length: SIGN_BATCH_SIZE * 2 + 3 }, (_, i) => `f${i}.dll`);
  assert.deepEqual(
    chunk(files).map((b) => b.length),
    [SIGN_BATCH_SIZE, SIGN_BATCH_SIZE, 3],
  );
  const calls = [];
  const spawn = (cmd, args, opts) => {
    calls.push({ args, opts });
    return { status: calls.length === 2 ? 1 : 0, stderr: "" };
  };
  const failed = signWindowsFiles(files, { env: ENV, label: "t", spawn });
  assert.equal(calls.length, 3);
  assert.ok(calls.every((c) => c.opts.windowsHide === true && c.opts.shell === false));
  assert.deepEqual(calls[2].args.slice(-3), files.slice(-3));
  assert.deepEqual(failed, [files.slice(SIGN_BATCH_SIZE, SIGN_BATCH_SIZE * 2)]);
});

test("invalidFiles verifies a whole batch first and only falls back per file when it fails", () => {
  const valid = new Set(["a.dll", "c.dll"]);
  const seen = [];
  const verify = (f) => {
    seen.push(f);
    return [f].flat().every((x) => valid.has(x)) ? 0 : 1;
  };
  assert.deepEqual(invalidFiles(["a.dll", "b.dll", "c.dll"], verify), ["b.dll"]);
  assert.deepEqual(seen[0], ["a.dll", "b.dll", "c.dll"]);
  seen.length = 0;
  assert.deepEqual(invalidFiles(["a.dll", "c.dll"], verify), []);
  assert.equal(seen.length, 1);
});

test("signing mode follows the STABLEDGE_RELEASE_SIGNED tri-state shared with release.mjs", () => {
  assert.deepEqual(resolveSigningModeFor(undefined, true), {
    signed: true,
    credsPresent: true,
    missingCreds: false,
  });
  assert.equal(resolveSigningModeFor(undefined, false).signed, false);
  assert.equal(resolveSigningModeFor("0", true).signed, false);
  assert.equal(resolveSigningModeFor("1", true).signed, true);
  assert.equal(resolveSigningModeFor("1", false).missingCreds, true);
  assert.equal(resolveWindowsSigningMode(ENV).signed, true);
  assert.equal(resolveWindowsSigningMode({ ...ENV, STABLEDGE_RELEASE_SIGNED: "0" }).signed, false);
  const partial = { WINDOWS_SIGNING_CERT_THUMBPRINT: "AB" };
  assert.equal(resolveWindowsSigningMode(partial).signed, false);
  assert.equal(
    resolveWindowsSigningMode({ ...partial, STABLEDGE_RELEASE_SIGNED: "1" }).missingCreds,
    true,
  );
});
