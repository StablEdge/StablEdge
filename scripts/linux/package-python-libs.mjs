/**
 * 包里的内置 Python 装着哪些库、各是哪个版本，要和锁清单 python-libs.lock.txt 逐个相等。
 *
 * 打包第 3 步是按锁清单装的，但装好到打进包中间还隔着几步，而且「沿用上一次准备好的运行时」时那个目录
 * 可能是按旧锁清单装的：少一个库（内置技能一导入就报错）、留着旧版本，包照样打得出来。所以对着打好的包
 * 再查一遍。认的是每个库装好后留下的 <名字>-<版本>.dist-info/METADATA。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { INSTALL_PREFIX } from "./package-constants.mjs";
import { normalizeName, parseLock } from "./python-libs-core.mjs";
import { PYTHON_LIBS_LOCK_NAME } from "./runtimes-constants.mjs";

const LOCK_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), PYTHON_LIBS_LOCK_NAME);
const DIST_INFO_METADATA = new RegExp(
  `^${INSTALL_PREFIX}/python/lib/python[0-9.]+/site-packages/([^/]+)-([^/-]+)\\.dist-info/METADATA$`,
);
/** 随内置 Python 的压缩包一起来、不经锁清单装的库。 */
const NOT_LOCKED = ["pip"];
const LIST_SEP = "、";

/** 包里的条目 → Map(规范名 → 装着的版本，可能不止一个)。 */
export function packagedPythonLibs(entries) {
  const libs = new Map();
  for (const entry of entries) {
    const match = DIST_INFO_METADATA.exec(entry.path);
    if (!match) continue;
    const name = normalizeName(match[1]);
    libs.set(name, [...(libs.get(name) ?? []), match[2]]);
  }
  return libs;
}

/** 锁清单里的库包里缺了、版本不一样、同一个库留着两份，或者包里多出锁清单没有的库；都没有返回空数组。 */
export function pythonLibFailures(entries, lockEntries) {
  const packaged = packagedPythonLibs(entries);
  const failures = [];
  for (const lock of lockEntries) {
    const versions = packaged.get(lock.name) ?? [];
    if (versions.length === 0) {
      failures.push(`内置 Python 里没有预装库 ${lock.name}（锁清单钉的是 ${lock.version}）`);
    } else if (versions.length > 1 || versions[0] !== lock.version) {
      failures.push(
        `预装库 ${lock.name} 包里是 ${versions.join(LIST_SEP)}，锁清单钉的是 ${lock.version}`,
      );
    }
  }
  const locked = lockEntries.map((lock) => lock.name);
  const extra = [...packaged.keys()]
    .filter((name) => !locked.includes(name) && !NOT_LOCKED.includes(name))
    .sort();
  if (extra.length > 0) {
    failures.push(`内置 Python 里多出锁清单没有的库：${extra.join(LIST_SEP)}`);
  }
  return failures;
}

/** 对着仓库里那份锁清单查。 */
export function lockedPythonLibFailures(entries, lockPath = LOCK_PATH) {
  return pythonLibFailures(entries, parseLock(fs.readFileSync(lockPath, "utf-8")));
}
