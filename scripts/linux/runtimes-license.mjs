/**
 * 把发版检查要求的许可文件放到运行时资源目录的根上。
 * 现在只有 Python 需要：上游把它放在 lib/python<主.次>/ 下，包根没有；
 * Node 的 LICENSE 本来就在包根，ripgrep 的三份按锁文件 members 解在 rg 旁边。
 * 只复制、不改内容、不覆盖已有文件。
 */
import fs from "node:fs";
import path from "node:path";

import { EXIT, PYTHON_LICENSE_FILE, RUNTIME } from "./runtimes-constants.mjs";
import { PrepareError } from "./runtimes-core.mjs";

/**
 * step 取 buildPlan 的一项（name、targetDir、licenseSegments）。
 * 返回放好的文件相对路径数组；不需要放的就是空数组。
 */
export function placeLicenseFiles(step) {
  if (step.name !== RUNTIME.PYTHON) return [];
  const source = path.join(step.targetDir, ...step.licenseSegments);
  const target = path.join(step.targetDir, PYTHON_LICENSE_FILE);
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) {
    throw new PrepareError(
      EXIT.LICENSE_FAILED,
      `${step.name}: 上游包里没有许可文件 ${source}；` +
        "它可能换了位置，请对照上游包改 versionPrefix 或这里的取法，不要凭空写一份",
    );
  }
  if (fs.statSync(source).size === 0) {
    throw new PrepareError(EXIT.LICENSE_FAILED, `${step.name}: 许可文件 ${source} 是空的`);
  }
  if (fs.existsSync(target)) {
    throw new PrepareError(
      EXIT.LICENSE_FAILED,
      `${step.name}: ${target} 已存在，脚本不覆盖已有文件；请先看它是哪来的`,
    );
  }
  fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
  return [PYTHON_LICENSE_FILE];
}
