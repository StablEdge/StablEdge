/**
 * signtool 代码签名的单一实现：主程序（sign-main-before-bundle.mjs，bundler 打包前）与
 * 安装器外壳（release.mjs，外壳构建后）、包内 PE 批量签名（sign-bundled-pe.mjs）共用。
 * 参数只含公开值（证书指纹、时间戳地址），
 * 证书在系统证书库里，见 docs/release-signing.md。
 */
import { spawnSync } from "node:child_process";

export const WINDOWS_SIGN_ENV = Object.freeze([
  "WINDOWS_SIGNING_CERT_THUMBPRINT",
  "WINDOWS_SIGNING_TIMESTAMP_URL",
  "WINDOWS_SIGNTOOL_PATH",
]);

// 刚链接出的 exe 常被杀毒软件扫描时短暂独占，signtool 报 "being used by another
// process"；只对这一种错误等待重试，其它错误（证书 / PIN 取消）立即失败，免得反复弹令牌框。
const LOCKED_PATTERN = /being used by another process/i;
const MAX_ATTEMPTS = 5;
const RETRY_DELAY_MS = 3000;
/** signtool 一次签多个文件：每次调用都要连一次时间戳服务、令牌可能再要一次 PIN，批太小就慢。 */
export const SIGN_BATCH_SIZE = 50;

/**
 * `STABLEDGE_RELEASE_SIGNED` 三态（release.mjs 与 sign-bundled-pe.mjs 共用）：
 * `0` 强制不签；`1` 强制签，凭据缺时 `missingCreds` 为真由调用方报错退出；未设时凭据齐就签。
 */
export function resolveSigningModeFor(explicit, credsPresent) {
  if (explicit === "1" && !credsPresent) return { signed: false, credsPresent, missingCreds: true };
  if (explicit === "0") return { signed: false, credsPresent, missingCreds: false };
  return { signed: explicit === "1" || credsPresent, credsPresent, missingCreds: false };
}

/** Windows 凭据齐：证书指纹 + 时间戳地址（signtool 路径缺省时走 PATH）。 */
export function windowsCredsPresent(env = process.env) {
  return Boolean(env.WINDOWS_SIGNING_CERT_THUMBPRINT && env.WINDOWS_SIGNING_TIMESTAMP_URL);
}

export function resolveWindowsSigningMode(env = process.env) {
  return resolveSigningModeFor(env.STABLEDGE_RELEASE_SIGNED, windowsCredsPresent(env));
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * `STABLEDGE_SIGNING_USER_STORE=1`（EV 硬件令牌）时去掉 `/sm`，查当前用户证书库。
 * `files` 可以是一个路径或路径数组，signtool 一次调用签多个文件。
 */
export function signtoolArgs(files, env = process.env) {
  return [
    "sign",
    ...(env.STABLEDGE_SIGNING_USER_STORE === "1" ? [] : ["/sm"]),
    "/sha1",
    env.WINDOWS_SIGNING_CERT_THUMBPRINT,
    "/tr",
    env.WINDOWS_SIGNING_TIMESTAMP_URL,
    "/td",
    "sha256",
    "/fd",
    "sha256",
    ...[files].flat(),
  ];
}

export function chunk(items, size = SIGN_BATCH_SIZE) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** 每次调 signtool 前都打一行醒目提示：硬件令牌会弹 PIN 框，签名的人要在场。 */
export function pinPrompt(label, files) {
  const list = [files].flat();
  const what = list.length === 1 ? list[0] : `${list.length} 个文件（${list[0]} 等）`;
  return `[${label}] >>> 即将签名 ${what}：使用硬件令牌时会弹出 PIN 框，请输入 PIN`;
}

/** 验 Authenticode（默认验证策略，含时间戳链）；不需要证书、不弹 PIN。 */
export function signtoolVerifyArgs(files) {
  return ["verify", "/pa", ...[files].flat()];
}

/**
 * 验一个文件（或一批文件，全部 Valid 才返回 0）的签名，返回 signtool 退出码（0 = Valid）。
 * 输出不回显，失败时由调用方报。
 * 不走 shell：`C:\Program Files (x86)\...` 这类带空格的绝对路径不用加引号。
 */
export function verifyWindowsFile(file, { env = process.env, spawn = spawnSync } = {}) {
  const signtool = env.WINDOWS_SIGNTOOL_PATH || "signtool";
  const result = spawn(signtool, signtoolVerifyArgs(file), {
    stdio: "ignore",
    shell: false,
    windowsHide: true,
    env,
  });
  return typeof result.status === "number" ? result.status : 1;
}

/** 签一个文件（或一批文件）并返回 signtool 退出码；EV 令牌每次调用弹一次 PIN。 */
export function signWindowsFile(
  file,
  { env = process.env, label = "sign", spawn = spawnSync } = {},
) {
  const signtool = env.WINDOWS_SIGNTOOL_PATH || "signtool";
  let status = 1;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    console.log(pinPrompt(label, file));
    const result = spawn(signtool, signtoolArgs(file, env), {
      stdio: ["inherit", "inherit", "pipe"],
      encoding: "utf8",
      shell: false,
      windowsHide: true,
      env,
    });
    if (result.stderr) process.stderr.write(result.stderr);
    status = typeof result.status === "number" ? result.status : 1;
    if (status === 0 || !LOCKED_PATTERN.test(result.stderr ?? "")) break;
    if (attempt < MAX_ATTEMPTS) {
      console.error(
        `[${label}] file locked, retry ${attempt}/${MAX_ATTEMPTS - 1} in ${RETRY_DELAY_MS}ms`,
      );
      sleep(RETRY_DELAY_MS);
    }
  }
  return status;
}

/**
 * 挑出验签不是 Valid 的文件：先整批验（几百个文件省下几百次进程启动），整批不过再逐个验。
 * `verify` 签名同 verifyWindowsFile（接受单个路径或路径数组）。
 */
export function invalidFiles(files, verify = verifyWindowsFile) {
  return chunk(files).flatMap((batch) =>
    verify(batch) === 0 ? [] : batch.filter((file) => verify(file) !== 0),
  );
}

/** 按 SIGN_BATCH_SIZE 分批签；返回签失败的那些批（空数组 = 全部签上）。 */
export function signWindowsFiles(
  files,
  { env = process.env, label = "sign", spawn = spawnSync } = {},
) {
  return chunk(files).filter((batch) => signWindowsFile(batch, { env, label, spawn }) !== 0);
}
