/**
 * sign-packages 收尾的那一段：把放过私钥的临时目录删掉，并查它确实删干净了。
 * 单独成一个文件，是因为这是整个签名流程里唯一会删东西的地方：只删本脚本自己建的目录，
 * 删之前给人看清单、等本人确认。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

import {
  listingDifference,
  processesUsing,
  workDirProblems,
  MARKER_NAME,
} from "./sign-packages-core.mjs";

export const LOG_PREFIX = "[sign-packages]";
export const REMOVE_OPTION = "remove-work-dir";
/** 远程模式用：命令行上先确认删除，代替收尾时手输 yes。删前的清单和删后的三项自检照旧。 */
export const CONFIRM_REMOVE_OPTION = "confirm-remove-work-dir";
/** 临时目录里的两个钥匙环：签名用的（有私钥）和验证用的（只有公钥）。 */
export const KEYRING_DIRS = { SIGN: "gnupg", VERIFY: "verify" };

const GPGCONF = "gpgconf";
const PROC_DIR = "/proc";
const CONFIRM_WORD = "yes";
/** 用户自己的钥匙环目录；只列里面的名字做前后对比，不对它运行 gpg（会顺手建目录、改文件）。 */
const USER_KEYRING_DIR = ".gnupg";

/**
 * 用户自己钥匙环目录里现有的全部名字（连子目录里的）；目录本身不存在时是空清单。签名前后各取一次，
 * 应当一样。只比私钥目录不够：2026-11-21 在虚拟机里看到，私钥目录没变，~/.gnupg 下却多了一个
 * public-keys.d（见 removeWorkDir 里停代理的那一段）。
 */
export function userKeyringEntries() {
  const dir = path.join(os.homedir(), USER_KEYRING_DIR);
  return fs.existsSync(dir) ? [`${dir}/`, ...filesUnder(dir)].sort() : [];
}

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let answer = "";
    // 这时候按 Ctrl-C 当作「不确认」，不能让进程直接结束。
    rl.on("SIGINT", () => rl.close());
    rl.on("close", () => resolve(answer));
    rl.question(question, (text) => {
      answer = text.trim();
      rl.close();
    });
  });
}

function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? [`${full}/`, ...filesUnder(full)] : [full];
  });
}

function runningProcesses() {
  return fs
    .readdirSync(PROC_DIR)
    .filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid)
    .map((pid) => {
      try {
        const cmdline = fs.readFileSync(path.join(PROC_DIR, pid, "cmdline"), "utf-8");
        return { pid, argv: cmdline.split("\0") };
      } catch {
        // 列出来以后进程刚好退出了。
        return { pid, argv: [] };
      }
    });
}

function readMarker(workDir) {
  const file = path.join(workDir, MARKER_NAME);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : null;
}

/**
 * 停掉签名代理，列出临时目录里的东西，本人确认后删，删完检查。返回是否删干净了。
 * runtimeDir 是内存目录（临时目录必须在它的第一层）；keyringBefore 是开始时 userKeyringEntries()
 * 的结果，回来补删（不知道开始时什么样）时传 null。不是本脚本建的目录直接抛错，不删。
 * confirmed 为真时（命令行给了 --confirm-remove-work-dir）不问，清单照样列。
 */
export async function removeWorkDir(
  workDir,
  runtimeDir,
  keyringBefore,
  { confirmed = false } = {},
) {
  const refused = workDirProblems(workDir, runtimeDir, readMarker(workDir));
  if (refused.length > 0) throw new Error(`不删：${refused.join("；")}`);
  for (const name of Object.values(KEYRING_DIRS)) {
    const home = path.join(workDir, name);
    if (!fs.existsSync(home)) continue;
    // 代理不停掉的话，目录删了它还带着解开的私钥留在内存里。失败不中止：下面的检查会查出来。
    // 目录除了用 --homedir 给，还要放进 GNUPGHOME。只给 --homedir 时，gpgconf（2.4.4）--kill all 里
    // 停 keyboxd 的那一步连的是登录会话自己的 keyboxd：那个服务被叫起来，在 ~/.gnupg 下建目录
    // （2026-11-21 在 Ubuntu 24.04 虚拟机里逐条看到的；停 gpg-agent、dirmngr 的两步没有这个问题）。
    const env = { ...process.env, GNUPGHOME: home };
    for (const action of [["--kill", "all"], ["--remove-socketdir"]]) {
      spawnSync(GPGCONF, ["--homedir", home, ...action], { stdio: "inherit", env });
    }
  }
  console.log(`\n${LOG_PREFIX} 将要删除临时目录 ${workDir}，里面有导入的私钥：`);
  for (const file of filesUnder(workDir)) console.log(`  ${file}`);
  console.log(`${LOG_PREFIX} 保管介质上的私钥原件不动。`);
  if (confirmed) console.log(`${LOG_PREFIX} 命令行给了 --${CONFIRM_REMOVE_OPTION}，直接删。`);
  const answer = confirmed
    ? CONFIRM_WORD
    : await ask(`${LOG_PREFIX} 输入 ${CONFIRM_WORD} 确认删除：`);
  if (answer !== CONFIRM_WORD) {
    console.error(`${LOG_PREFIX} 没有删。私钥还在 ${workDir}，回来删：`);
    console.error(`  node scripts/linux/sign-packages.mjs --${REMOVE_OPTION} ${workDir}`);
    return false;
  }
  fs.rmSync(workDir, { recursive: true });
  const checks = [
    ["临时目录已经不存在", !fs.existsSync(workDir)],
    ["没有还在用它的进程", processesUsing(runningProcesses(), workDir).length === 0],
  ];
  const changes = [];
  if (keyringBefore !== null) {
    const { added, removed } = listingDifference(keyringBefore, userKeyringEntries());
    changes.push(
      ...added.map((name) => `多出来 ${name}`),
      ...removed.map((name) => `少掉 ${name}`),
    );
    checks.push(["~/.gnupg 里每一项的名字和开始时一样", changes.length === 0]);
  }
  for (const [name, ok] of checks) console.log(`${LOG_PREFIX} ${ok ? "是" : "不是"}：${name}`);
  // 只打名字，不读内容：那是用户自己的钥匙环。
  for (const change of changes) console.log(`${LOG_PREFIX}   ${change}`);
  return checks.every(([, ok]) => ok);
}
