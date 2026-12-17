// Local persistence for the Local-Computer-mode worker. The host gives this worker no data dir,
// so data lives in %LOCALAPPDATA%\StablEdgeMailAssistant (outside the plugin install dir).
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MailError } from "./errors.mjs";

export function dataDir() {
  if (process.env.MAIL_ASSISTANT_DATA_DIR) return process.env.MAIL_ASSISTANT_DATA_DIR;
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(base, "StablEdgeMailAssistant");
}

const file = (...parts) => path.join(dataDir(), ...parts);

export async function readJson(relative, fallback) {
  try {
    return JSON.parse(await fs.readFile(file(relative), "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return structuredClone(fallback);
    if (error instanceof SyntaxError) {
      // Keep the damaged file for inspection and start clean instead of crashing every call.
      await fs.rename(file(relative), file(`${relative}.broken-${Date.now()}`)).catch(() => {});
      return structuredClone(fallback);
    }
    throw new MailError("MAIL_STORAGE_FAILED", error?.code ?? "read");
  }
}

export async function writeJson(relative, value) {
  const target = file(relative);
  const temp = `${target}.${process.pid}.tmp`;
  try {
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(temp, JSON.stringify(value), "utf8");
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw new MailError("MAIL_STORAGE_FAILED", error?.code ?? "write");
  }
}

export async function removePath(relative) {
  await fs.rm(file(relative), { recursive: true, force: true }).catch(() => {});
}

export async function listDir(relative) {
  try {
    return await fs.readdir(file(relative));
  } catch {
    return [];
  }
}

// ---- secret protection (Windows DPAPI, current user scope) ----

const PROTECT_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$mode = $args[0]
$text = [Console]::In.ReadToEnd().Trim()
$bytes = [Convert]::FromBase64String($text)
$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser
if ($mode -eq 'protect') { $out = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope) }
else { $out = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, $scope) }
[Console]::Out.Write([Convert]::ToBase64String($out))
`;

function runDpapi(mode, base64) {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(`& {${PROTECT_SCRIPT}} ${mode}`, "utf16le").toString("base64");
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }
    );
    let out = "";
    let err = "";
    const timer = setTimeout(() => child.kill(), 20000);
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new MailError("MAIL_SECRET_FAILED", error.code ?? "spawn"));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && out.trim()) resolve(out.trim());
      else reject(new MailError("MAIL_SECRET_FAILED", `dpapi exit ${code}`));
      void err;
    });
    child.stdin.end(base64);
  });
}

const plainCache = new Map();

export async function protectSecret(plain) {
  const base64 = Buffer.from(String(plain), "utf8").toString("base64");
  if (process.platform !== "win32") return `b64:${base64}`;
  const sealed = `dpapi:${await runDpapi("protect", base64)}`;
  plainCache.set(sealed, String(plain));
  return sealed;
}

export async function revealSecret(sealed) {
  if (!sealed) throw new MailError("MAIL_AUTH_MISSING", "no stored authorization code");
  if (plainCache.has(sealed)) return plainCache.get(sealed);
  let plain;
  if (sealed.startsWith("b64:")) plain = Buffer.from(sealed.slice(4), "base64").toString("utf8");
  else if (sealed.startsWith("dpapi:")) {
    plain = Buffer.from(await runDpapi("unprotect", sealed.slice(6)), "base64").toString("utf8");
  } else throw new MailError("MAIL_SECRET_FAILED", "unknown format");
  plainCache.set(sealed, plain);
  return plain;
}
