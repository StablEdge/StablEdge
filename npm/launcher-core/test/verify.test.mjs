import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  judgeSignature,
  parseSignatureJson,
  POWERSHELL_FLAGS,
  powershellPath,
  psLiteral,
  REASON_STATUS,
  REASON_SUBJECT,
  REASON_UNPARSABLE,
  signatureScript,
  verifyExecutables,
} from "../lib/verify.mjs";

const SUBJECT = "CN=Example Signer Ltd, O=Example Signer Ltd, L=City, C=CN";
const output = (status, subject) => `${JSON.stringify({ Status: status, Subject: subject })}\r\n`;

test("Valid with the expected subject passes", () => {
  assert.deepEqual(judgeSignature(output("Valid", SUBJECT), SUBJECT), { ok: true });
});

test("NotSigned and HashMismatch fail on status", () => {
  for (const status of ["NotSigned", "HashMismatch", "NotTrusted", "UnknownError"]) {
    const verdict = judgeSignature(output(status, status === "NotSigned" ? "" : SUBJECT), SUBJECT);
    assert.equal(verdict.ok, false);
    assert.equal(verdict.reason, REASON_STATUS);
    assert.equal(verdict.status, status);
  }
});

test("a different subject fails even when the signature is valid", () => {
  const verdict = judgeSignature(output("Valid", "CN=Someone Else"), SUBJECT);
  assert.equal(verdict.reason, REASON_SUBJECT);
  assert.equal(verdict.subject, "CN=Someone Else");
  assert.equal(judgeSignature(output("Valid", `${SUBJECT} `), SUBJECT).reason, REASON_SUBJECT);
});

test("numeric status values are mapped to their names", () => {
  assert.deepEqual(parseSignatureJson(output(0, SUBJECT)), { status: "Valid", subject: SUBJECT });
  assert.equal(parseSignatureJson(output(3, SUBJECT)).status, "HashMismatch");
});

test("BOM, noise lines and non-ASCII subjects are handled", () => {
  const subject = "CN=\u793a\u4f8b\u516c\u53f8";
  const stdout = `\uFEFFWARNING: something\r\n${output("Valid", subject)}`;
  assert.deepEqual(parseSignatureJson(stdout), { status: "Valid", subject });
  assert.equal(judgeSignature(stdout, subject).ok, true);
});

test("garbage output is unparsable", () => {
  for (const stdout of ["", "nothing", "{not json", JSON.stringify({ Status: true })]) {
    assert.equal(judgeSignature(stdout, SUBJECT).reason, REASON_UNPARSABLE, stdout);
  }
});

test("the PowerShell command quotes the path and asks for JSON", () => {
  assert.equal(psLiteral("C:\\a'b\\c.exe"), "'C:\\a''b\\c.exe'");
  const script = signatureScript("C:\\Users\\o'neil\\stabledge-tui.exe");
  assert.match(
    script,
    /Get-AuthenticodeSignature -LiteralPath 'C:\\Users\\o''neil\\stabledge-tui\.exe'/,
  );
  assert.match(script, /ConvertTo-Json -Compress/);
  assert.deepEqual(POWERSHELL_FLAGS, ["-NoProfile", "-NonInteractive", "-Command"]);
  assert.equal(
    powershellPath({ SystemRoot: "C:\\Windows" }),
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  );
  assert.equal(powershellPath({}), "powershell.exe");
});

test("verifyExecutables runs hidden and stops at the first bad file", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stabledge-npm-verify-"));
  try {
    for (const name of ["stabledge-tui.exe", "agent-sidecar.exe"]) {
      fs.writeFileSync(path.join(dir, name), "x");
    }
    const calls = [];
    const run = (file, args, options, callback) => {
      calls.push({ file, args, options });
      const bad = args.at(-1).includes("agent-sidecar");
      callback(null, output(bad ? "HashMismatch" : "Valid", SUBJECT));
    };
    await assert.rejects(
      verifyExecutables(dir, ["stabledge-tui.exe", "agent-sidecar.exe"], SUBJECT, { env: {}, run }),
      (error) => error.key === "signatureInvalid" && error.params.file === "agent-sidecar.exe",
    );
    assert.equal(calls.length, 2);
    assert.ok(calls.every((call) => call.options.windowsHide === true));
    await assert.rejects(
      verifyExecutables(dir, ["missing.exe"], SUBJECT, { env: {}, run }),
      (error) => error.key === "payloadMissing",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
