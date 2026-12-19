// Local persistence for the Local-Computer-mode worker. The host gives this worker no data dir,
// so data lives in %LOCALAPPDATA%\StablEdgeMailAssistant (outside the plugin install dir).
// macOS（§82）：数据在 ~/Library/Application Support/StablEdgeMailAssistant，授权码存钥匙串（keychain.mjs）。
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MailError } from "./errors.mjs";
import { keychainDelete, keychainRead, keychainWrite } from "./keychain.mjs";

const useKeychain = () => process.platform === "darwin";
const KEYCHAIN_PREFIX = "keychain:";

export function dataDir() {
  if (process.env.MAIL_ASSISTANT_DATA_DIR) return process.env.MAIL_ASSISTANT_DATA_DIR;
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "StablEdgeMailAssistant");
  }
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

// `slot`：钥匙串条目名（传邮箱账号 id，同一账号换授权码时覆盖同一条）；只有 macOS 用到。
export async function protectSecret(plain, slot) {
  const base64 = Buffer.from(String(plain), "utf8").toString("base64");
  if (useKeychain()) {
    const account = `mail:${slot || crypto.randomUUID()}`;
    await keychainWrite(account, plain);
    const sealed = `${KEYCHAIN_PREFIX}${account}`;
    plainCache.set(sealed, String(plain));
    return sealed;
  }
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
  } else if (sealed.startsWith(KEYCHAIN_PREFIX)) {
    plain = await keychainRead(sealed.slice(KEYCHAIN_PREFIX.length));
  } else throw new MailError("MAIL_SECRET_FAILED", "unknown format");
  plainCache.set(sealed, plain);
  return plain;
}

// 删除邮箱账号时清掉它的钥匙串条目；DPAPI / b64 的密文就在 config.json 里，随账号记录一起删掉，这里不用管。
export async function forgetSecret(sealed) {
  if (typeof sealed !== "string" || !sealed.startsWith(KEYCHAIN_PREFIX)) return;
  plainCache.delete(sealed);
  await keychainDelete(sealed.slice(KEYCHAIN_PREFIX.length));
}

// macOS：把旧版留下的 `b64:`（非 Windows 曾经明文存放）搬进钥匙串。返回是否改动了账号记录，
// 调用方据此保存 config；写钥匙串失败的保留原样（`revealSecret` 仍能读 `b64:`），下次再试。
// 每个 Worker 进程只试一次：钥匙串写不进去时，不让之后每次读配置都再起一轮 security 子进程。
let legacyMigrationTried = false;
export async function migrateLegacySecrets(accounts) {
  if (!useKeychain() || legacyMigrationTried || !Array.isArray(accounts)) return false;
  legacyMigrationTried = true;
  let changed = false;
  for (const account of accounts) {
    const sealed = account?.auth_sealed;
    if (typeof sealed !== "string" || !sealed.startsWith("b64:")) continue;
    try {
      const plain = Buffer.from(sealed.slice(4), "base64").toString("utf8");
      account.auth_sealed = await protectSecret(plain, account.id);
      changed = true;
    } catch {
      // 保留 b64:，不影响使用。
    }
  }
  return changed;
}
