// macOS 钥匙串存取授权码（mac 分支 §82；Windows 走 store.mjs 里的 DPAPI，不经这里）。
//
// 经系统自带的 /usr/bin/security：
// - 写：`security -i` 从 stdin 读命令行，授权码不出现在进程参数里（ps 看不到）；值先转 base64，
//   命令里只有 [A-Za-z0-9+/=]，不依赖 security 的引号转义规则；
// - 读：`find-generic-password -w`，结果走 stdout；
// - 删：`delete-generic-password`。
// 条目由 /usr/bin/security 创建，ACL 默认信任它自己，之后读取不弹授权框。
import { spawn } from "node:child_process";
import { MailError } from "./errors.mjs";

const SECURITY = "/usr/bin/security";
export const KEYCHAIN_SERVICE = "StablEdge Mail Assistant";
const TIMEOUT_MS = 20000;
/** errSecItemNotFound 时 security 的退出码。 */
const NOT_FOUND_EXIT = 44;

function runSecurity(args, input = "") {
  return new Promise((resolve, reject) => {
    const child = spawn(SECURITY, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let out = "";
    const timer = setTimeout(() => child.kill(), TIMEOUT_MS);
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", () => {});
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new MailError("MAIL_SECRET_FAILED", error.code ?? "spawn"));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
    child.stdin.end(input);
  });
}

/** security 交互模式的参数引号：双引号包起来，内部的 `\` 与 `"` 加反斜杠。 */
export const quoteArg = (value) => `"${String(value).replace(/[\\"]/g, (c) => `\\${c}`)}"`;

/** 交给 `security -i` 的写入命令（一行）；`base64` 是授权码 UTF-8 字节的 base64。 */
export function addCommand(account, base64) {
  return `add-generic-password -U -s ${quoteArg(KEYCHAIN_SERVICE)} -a ${quoteArg(account)} -w ${quoteArg(base64)}\n`;
}

export async function keychainRead(account) {
  const { code, out } = await runSecurity(["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"]);
  if (code === NOT_FOUND_EXIT) throw new MailError("MAIL_AUTH_MISSING", "keychain item not found");
  if (code !== 0 || !out.trim()) throw new MailError("MAIL_SECRET_FAILED", `keychain read exit ${code}`);
  return Buffer.from(out.trim(), "base64").toString("utf8");
}

export async function keychainWrite(account, plain) {
  const base64 = Buffer.from(String(plain), "utf8").toString("base64");
  const { code } = await runSecurity(["-i"], addCommand(account, base64));
  if (code !== 0) throw new MailError("MAIL_SECRET_FAILED", `keychain write exit ${code}`);
  // `security -i` 里单条命令失败整体仍退出 0：读回比对，确认真的写进去了。
  const back = await keychainRead(account).catch(() => null);
  if (back !== String(plain)) throw new MailError("MAIL_SECRET_FAILED", "keychain write not persisted");
}

export async function keychainDelete(account) {
  await runSecurity(["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account]).catch(() => {});
}
