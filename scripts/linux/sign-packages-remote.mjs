/**
 * sign-packages 的远程模式（--remote-passphrase-stdin -）：口令从标准输入读一行，预置进临时钥匙环的签名代理，
 * 之后 rpmsign、deb 签名、校验清单签名都不弹框。用户 12-10 定（经维护者转达）：口令存在发起签名那台机器的钥匙串里，
 * 由那边注入后经 ssh 的标准输入传过来，本机看不到原文。
 *
 * 口令只放在 Buffer 里，用完清零；不进命令行、环境变量、文件和日志，报错信息里也不带。
 * 签名代理在这个模式下的配置见 core 的 REMOTE_AGENT_CONF_TEXT：输入框程序是 /usr/bin/false，
 * 预置没生效或口令不对时直接失败，不会在终端里问、也不会弹框。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { MAX_PASSPHRASE_BYTES, passphraseFromBytes } from "./sign-packages-core.mjs";

export const STDIN_FD = 0;
const NEWLINE = 0x0a;
/** 标准输入是非阻塞的管道时 readSync 会报 EAGAIN，稍等再读。 */
const RETRY_WAIT_MS = 20;
const PRESET_TOOL = "gpg-preset-passphrase";
const PROBE_NAME = "probe.txt";
const PROBE_SIGNATURE_NAME = "probe.txt.sig";
const PROBE_TEXT = "stabledge sign-packages passphrase probe\n";

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)), 0, 0, ms);
}

/**
 * 关掉标准输入，并立刻用 /dev/null 占住 0 号位置。不能只关：0 号空出来以后 Node 会把下一个打开的东西
 * （比如 spawnSync 给子进程建的管道）放到 0 号，关它的时候 libuv 断言失败、进程直接崩掉，收尾走不到、
 * 私钥留在临时目录里（2026-12-11 用测试钥在笔记本上碰到过，uv__close: Assertion `fd > STDERR_FILENO'）。
 */
function closeStdin(fd) {
  fs.closeSync(fd);
  if (fd !== STDIN_FD) return;
  const placeholder = fs.openSync("/dev/null", "r");
  if (placeholder !== STDIN_FD) {
    throw new Error("关掉标准输入以后没能用 /dev/null 占住 0 号位置，不往下做");
  }
}

/**
 * 从 fd 读一行（读到换行或读完为止），读完立即关掉 fd，返回口令（Buffer，调用方用完要 fill(0)）。
 * 一个字节一个字节读，不多读：换行之后的内容留在管道里，随 fd 一起关掉。
 */
export function readPassphraseLine(fd = STDIN_FD) {
  const raw = Buffer.alloc(MAX_PASSPHRASE_BYTES + 1);
  const byte = Buffer.alloc(1);
  let length = 0;
  try {
    for (;;) {
      let got;
      try {
        got = fs.readSync(fd, byte, 0, 1, null);
      } catch (err) {
        if (err.code !== "EAGAIN") {
          throw new Error(`读标准输入失败（${err.code ?? "未知错误"}）`, { cause: err });
        }
        pause(RETRY_WAIT_MS);
        continue;
      }
      if (got === 0 || byte[0] === NEWLINE) break;
      if (length > MAX_PASSPHRASE_BYTES) break;
      raw[length] = byte[0];
      length += 1;
    }
    return passphraseFromBytes(raw.subarray(0, length));
  } finally {
    raw.fill(0);
    byte.fill(0);
    closeStdin(fd);
  }
}

/**
 * 把口令预置进 home 这个钥匙环的签名代理，按 keygrip 各一次；再用一个小文件试签一次（不许问口令），
 * 试签不过就是口令不对或预置没生效，这时一个包都还没碰。
 * gpgconf、gpg 是工具的完整路径；env 里要带 GNUPGHOME=home（gpg-preset-passphrase 只认这个）。
 */
export function presetPassphrase({
  home,
  workDir,
  keygrips,
  fingerprint,
  passphrase,
  gpgconf,
  gpg,
}) {
  const env = { ...process.env, GNUPGHOME: home };
  const quiet = (file, args) => {
    const result = spawnSync(file, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf-8",
    });
    if (result.error || result.status !== 0) {
      const why = result.error ? result.error.message : `退出码 ${result.status}`;
      throw new Error(
        `${path.basename(file)} ${args.join(" ")} 失败（${why}）：${(result.stderr ?? "").trim()}`,
      );
    }
    return result.stdout;
  };
  quiet(gpgconf, ["--homedir", home, "--launch", "gpg-agent"]);
  const libexec = quiet(gpgconf, ["--homedir", home, "--list-dirs", "libexecdir"]).trim();
  const preset = path.join(libexec, PRESET_TOOL);
  if (keygrips.length === 0) throw new Error("临时钥匙环里找不到私钥的 keygrip");
  for (const keygrip of keygrips) {
    const input = Buffer.concat([passphrase, Buffer.from([NEWLINE])]);
    try {
      const result = spawnSync(preset, ["--preset", keygrip], {
        env,
        input,
        stdio: ["pipe", "ignore", "pipe"],
        encoding: "utf-8",
      });
      if (result.error || result.status !== 0) {
        const why = result.error ? result.error.message : `退出码 ${result.status}`;
        throw new Error(`预置口令失败（${PRESET_TOOL}，${why}）：${(result.stderr ?? "").trim()}`);
      }
    } finally {
      input.fill(0);
    }
  }
  const probe = path.join(workDir, PROBE_NAME);
  fs.writeFileSync(probe, PROBE_TEXT);
  const signature = path.join(workDir, PROBE_SIGNATURE_NAME);
  try {
    quiet(gpg, [
      ...["--homedir", home, "--batch", "--pinentry-mode", "error", "--local-user", fingerprint],
      ...["--output", signature, "--detach-sign", probe],
    ]);
  } catch {
    throw new Error("用预置的口令试签没过：口令不对，或者预置没生效。一个包都还没签");
  }
}
