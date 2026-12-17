/**
 * Verification of what we download and unpack:
 *
 * 1. The archive: byte size and sha256 must equal the release manifest.
 * 2. Our own executables after extraction (Windows): Authenticode via
 *    `Get-AuthenticodeSignature`; Status must be Valid and the signer subject must equal
 *    `signerSubject` from package.generated.json exactly. scripts/npm-pack.mjs reads that
 *    subject from the signed stabledge-tui.exe with the same command, so both sides decode
 *    PowerShell output identically.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { LauncherError, EXIT_VERIFY, errorDetail } from "./errors.mjs";

export const SIGNATURE_VALID = "Valid";
/** `System.Management.Automation.SignatureStatus` names by numeric value (if a number leaks out). */
export const SIGNATURE_STATUS_NAMES = Object.freeze([
  "Valid",
  "UnknownError",
  "NotSigned",
  "HashMismatch",
  "NotTrusted",
  "NotSupportedFileFormat",
  "Incompatible",
]);
export const JSON_STATUS_FIELD = "Status";
export const JSON_SUBJECT_FIELD = "Subject";

export const REASON_STATUS = "status";
export const REASON_SUBJECT = "subject";
export const REASON_UNPARSABLE = "unparsable";

export const POWERSHELL_EXE = "powershell.exe";
const POWERSHELL_RELATIVE = ["System32", "WindowsPowerShell", "v1.0", POWERSHELL_EXE];
const SYSTEM_ROOT_ENV_KEYS = ["SystemRoot", "windir"];
export const POWERSHELL_FLAGS = Object.freeze(["-NoProfile", "-NonInteractive", "-Command"]);
export const SIGNATURE_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const BOM = "\uFEFF";
const SINGLE_QUOTE = "'";
const ESCAPED_SINGLE_QUOTE = "''";
const JSON_OPEN = "{";

/**
 * Compare a finished download with the manifest. Pure.
 * @returns {null | { key: string, params: object }} null when it matches
 */
export function checkDownload(actual, expected) {
  if (actual.size !== expected.sizeBytes) {
    return { key: "sizeMismatch", params: { expected: expected.sizeBytes, actual: actual.size } };
  }
  if (actual.sha256.toLowerCase() !== expected.sha256.toLowerCase()) {
    return { key: "hashMismatch", params: {} };
  }
  return null;
}

/** Quote a path as a PowerShell single-quoted literal. */
export function psLiteral(value) {
  return `${SINGLE_QUOTE}${String(value).split(SINGLE_QUOTE).join(ESCAPED_SINGLE_QUOTE)}${SINGLE_QUOTE}`;
}

/** The `-Command` script: one compressed JSON object `{Status, Subject}` on stdout (UTF-8). */
export function signatureScript(file) {
  return [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    `$s = Get-AuthenticodeSignature -LiteralPath ${psLiteral(file)}`,
    "$subject = ''",
    "if ($s.SignerCertificate) { $subject = $s.SignerCertificate.Subject }",
    `[pscustomobject]@{ ${JSON_STATUS_FIELD} = $s.Status.ToString(); ${JSON_SUBJECT_FIELD} = $subject } | ConvertTo-Json -Compress`,
  ].join("; ");
}

/** Absolute path of Windows PowerShell (avoid PATH lookups); falls back to the bare name. */
export function powershellPath(env) {
  const root = SYSTEM_ROOT_ENV_KEYS.map((key) => env[key]).find(Boolean);
  return root ? path.win32.join(root, ...POWERSHELL_RELATIVE) : POWERSHELL_EXE;
}

/**
 * Parse the script output. Pure.
 * @param {string} stdout
 * @returns {{ status: string, subject: string } | null}
 */
export function parseSignatureJson(stdout) {
  const line = String(stdout ?? "")
    .replace(BOM, "")
    .split(/\r?\n/)
    .map((text) => text.trim())
    .filter((text) => text.startsWith(JSON_OPEN))
    .pop();
  if (!line) return null;
  try {
    const data = JSON.parse(line);
    const rawStatus = data[JSON_STATUS_FIELD];
    const status = typeof rawStatus === "number" ? SIGNATURE_STATUS_NAMES[rawStatus] : rawStatus;
    const subject = data[JSON_SUBJECT_FIELD] ?? "";
    if (typeof status !== "string" || typeof subject !== "string") return null;
    return { status, subject };
  } catch {
    return null;
  }
}

/**
 * Judge one executable. Pure.
 * @param {string} stdout PowerShell output
 * @param {string} expectedSubject must match exactly
 * @returns {{ ok: true } | { ok: false, reason: string, status?: string, subject?: string }}
 */
export function judgeSignature(stdout, expectedSubject) {
  const parsed = parseSignatureJson(stdout);
  if (!parsed) return { ok: false, reason: REASON_UNPARSABLE };
  if (parsed.status !== SIGNATURE_VALID) return { ok: false, reason: REASON_STATUS, ...parsed };
  if (parsed.subject !== expectedSubject) return { ok: false, reason: REASON_SUBJECT, ...parsed };
  return { ok: true };
}

/** Run the signature script for one file (hidden window). Resolves with stdout. */
export function readSignature(file, { env = process.env, run = execFile } = {}) {
  return new Promise((resolve, reject) => {
    run(
      powershellPath(env),
      [...POWERSHELL_FLAGS, signatureScript(file)],
      {
        windowsHide: true,
        timeout: SIGNATURE_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
        encoding: "utf8",
      },
      (error, stdout) => (error ? reject(error) : resolve(String(stdout))),
    );
  });
}

/**
 * Verify every own executable under `root`; throws LauncherError on the first failure.
 * @param {string} root directory that contains the executables
 * @param {string[]} executables paths relative to `root`
 * @param {string} expectedSubject
 */
export async function verifyExecutables(root, executables, expectedSubject, deps = {}) {
  for (const rel of executables) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) {
      throw new LauncherError("payloadMissing", { file: rel }, EXIT_VERIFY);
    }
    let stdout;
    try {
      stdout = await readSignature(file, deps);
    } catch (error) {
      throw new LauncherError(
        "signatureCheckFailed",
        { file: rel, detail: errorDetail(error) },
        EXIT_VERIFY,
      );
    }
    const verdict = judgeSignature(stdout, expectedSubject);
    if (verdict.ok) continue;
    if (verdict.reason === REASON_SUBJECT) {
      throw new LauncherError(
        "signerMismatch",
        { file: rel, subject: verdict.subject },
        EXIT_VERIFY,
      );
    }
    if (verdict.reason === REASON_STATUS) {
      throw new LauncherError(
        "signatureInvalid",
        { file: rel, status: verdict.status },
        EXIT_VERIFY,
      );
    }
    throw new LauncherError(
      "signatureCheckFailed",
      { file: rel, detail: REASON_UNPARSABLE },
      EXIT_VERIFY,
    );
  }
}
