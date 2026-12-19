/**
 * 去掉内置运行时目录里「同组可写、其他人可写」的权限位。
 *
 * 为什么要有：上游的 Python 包里有几千个文件带着同组可写位，解压时又特意保住了归档里的权限
 *（为的是可执行位）；pip 装的库跟着当时的 umask 走，开发机上常见的 002 也会留下这一位。
 * 打包工具原样照搬权限，这样的文件装成 root 属主后同组用户能改，包检查不放行。11-20 在构建
 * 容器里出包时有 3814 个这样的文件，靠出包命令之外手工 chmod 才过的检查。
 */
import fs from "node:fs";
import path from "node:path";

import { PERMISSION_MASK, SHARED_WRITE_BITS } from "./package-constants.mjs";

/** 递归处理 dir（含它自己），返回改了权限的条目数。 */
export function dropSharedWrite(dir) {
  let changed = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    const stat = fs.lstatSync(current);
    // 符号链接自己的权限位没有意义，对它 chmod 会落到它指向的文件上，那个文件可能在目录之外。
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(current)) stack.push(path.join(current, name));
    }
    const mode = stat.mode & PERMISSION_MASK;
    if ((mode & SHARED_WRITE_BITS) === 0) continue;
    fs.chmodSync(current, mode & ~SHARED_WRITE_BITS);
    changed += 1;
  }
  return changed;
}
