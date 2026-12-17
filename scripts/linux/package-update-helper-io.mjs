/**
 * check-package 读包文件的又一部分：把更新安装小程序、授权文件、主程序从包里取出来，查清单上看不出的几样
 *（规则在 package-update-helper.mjs）：小程序是不是静态链接，授权文件是不是仓库里那一份，两个程序里的
 * 更新公钥对不对得上。
 * 只读不改；唯一会写、会删的是自己用 mkdtemp 建的临时目录。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  EXTRACT_DIR_PREFIX,
  MAIN_PROGRAM,
  UPDATE_HELPER_PROGRAM,
  UPDATE_POLICY_FILE,
  UPDATE_POLICY_SOURCE,
} from "./package-constants.mjs";
import { isDynamicallyLinked } from "./package-elf.mjs";
import { CheckError, extractMatching, withReadAt } from "./package-io.mjs";
import {
  pubkeyFailures,
  pubkeysInFile,
  updateHelperEntryFailures,
} from "./package-update-helper.mjs";

/** 把包里的 installed（绝对路径）取到 dir 下的同一个相对位置，返回取出来的文件；取不出来返回 null。 */
function extracted(kind, file, dir, installed, extract) {
  try {
    extract(kind, file, dir, installed.slice(1));
  } catch (err) {
    if (!(err instanceof CheckError)) throw err;
    return null;
  }
  const target = path.join(dir, installed);
  // cpio 匹配不到时不报错，只是什么都不取。
  return fs.existsSync(target) ? target : null;
}

function pubkeysOf(file) {
  return withReadAt(file, (readAt) => pubkeysInFile(readAt, fs.statSync(file).size));
}

function linkageFailures(helper) {
  try {
    if (!withReadAt(helper, isDynamicallyLinked)) return [];
  } catch (err) {
    const reason = err instanceof Error ? err.message : err;
    return [`读不出 ${UPDATE_HELPER_PROGRAM} 的链接方式：${reason}`];
  }
  return [
    `${UPDATE_HELPER_PROGRAM} 是动态链接的，必须静态链接（它以 root 身份运行，不能让动态库的搜索路径影响它）`,
  ];
}

/**
 * 更新安装小程序这一块的全部不合格项。entries 是包里的文件清单。
 * extract 只在单测里换：不用真包也能验「取了哪几个、怎样算不合格」。
 */
export function updateHelperFailures(kind, file, repoRoot, entries, extract = extractMatching) {
  const { helper, policy, failures } = updateHelperEntryFailures(entries);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), EXTRACT_DIR_PREFIX));
  const take = (installed) => extracted(kind, file, dir, installed, extract);
  try {
    // 主程序取不出来时「缺文件」已经由清单检查报了，这里只是不再比公钥。
    const main = take(MAIN_PROGRAM);
    let helperKeys = null;
    if (helper) {
      const program = take(UPDATE_HELPER_PROGRAM);
      if (program) {
        failures.push(...linkageFailures(program));
        helperKeys = pubkeysOf(program);
      } else {
        failures.push(`取不出 ${UPDATE_HELPER_PROGRAM}，没法查它的链接方式和内置的更新公钥`);
      }
    }
    if (policy) {
      const source = path.join(repoRoot, UPDATE_POLICY_SOURCE);
      const packaged = take(UPDATE_POLICY_FILE);
      if (!packaged) {
        failures.push(`取不出 ${UPDATE_POLICY_FILE}，没法和 ${UPDATE_POLICY_SOURCE} 比对内容`);
      } else if (!fs.readFileSync(packaged).equals(fs.readFileSync(source))) {
        failures.push(
          `${UPDATE_POLICY_FILE} 的内容和仓库里的源文件 ${UPDATE_POLICY_SOURCE} 不一致`,
        );
      }
    }
    failures.push(
      ...pubkeyFailures({
        helperPresent: helper,
        mainKeys: main ? pubkeysOf(main) : null,
        helperKeys,
      }),
    );
    return failures;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
