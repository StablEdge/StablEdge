#!/usr/bin/env node
/**
 * 要同机并存的包两两比文件清单：交集必须为空（目录不算）。Me（stabledge-me、stabledge-me-tui）和官方包
 *（stabledge、stabledge-tui）四个一起给；两个包里有一个声明了和另一个冲突的（同一形态的纯终端包和图形包）不比，
 * 只报一句。同机互相装卸另在虚拟机里实测，这里只比清单，出包后先跑。
 *
 * 用法：node scripts/linux/check-coexist.mjs <包文件> <包文件> [<包文件> ...]
 *   包文件按扩展名认 deb、rpm；同一种包两两比（deb 和 rpm 之间不比）。要 dpkg-deb / rpm（构建镜像里有）。
 * 退出码：0 没有交集，1 有交集或读不出清单，2 参数错误。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CHECK_EXIT, CHECK_LOG_PREFIX, PKG_KIND } from "./package-constants.mjs";
import { readPackage } from "./package-io.mjs";
import { coexistFailures, conflictDeclared } from "./package-product.mjs";
import { declaredNames } from "./package-updater-rules.mjs";

const CONFLICTS_FIELD = "Conflicts";

const USAGE = "用法：check-coexist.mjs <包文件> <包文件> [<包文件> ...]";
const MIN_PACKAGES = 2;

function kindOf(file) {
  const ext = path.extname(file).slice(1);
  return Object.values(PKG_KIND).includes(ext) ? ext : null;
}

/** 同一种包两两配对：[[a, b], ...]。 */
export function pairsByKind(files) {
  const pairs = [];
  files.forEach((a, index) => {
    for (const b of files.slice(index + 1)) {
      if (kindOf(a) === kindOf(b)) pairs.push([a, b]);
    }
  });
  return pairs;
}

function main(argv) {
  if (argv.length < MIN_PACKAGES || argv.some((file) => kindOf(file) === null)) {
    console.error(USAGE);
    return CHECK_EXIT.USAGE;
  }
  const missing = argv.filter((file) => !fs.existsSync(file));
  if (missing.length > 0) {
    console.error(`${CHECK_LOG_PREFIX} 文件不存在：${missing.join("、")}`);
    return CHECK_EXIT.FAILED;
  }
  const packages = new Map(argv.map((file) => [file, readPackage(kindOf(file), file)]));
  const entries = new Map([...packages].map(([file, read]) => [file, read.entries]));
  const identity = (file) => {
    const read = packages.get(file);
    return {
      name: read.meta.name,
      conflicts: declaredNames(read.updater.removals[CONFLICTS_FIELD] ?? ""),
    };
  };
  let failed = false;
  for (const [a, b] of pairsByKind(argv)) {
    const [labelA, labelB] = [path.basename(a), path.basename(b)];
    if (conflictDeclared(identity(a), identity(b))) {
      console.log(`${CHECK_LOG_PREFIX} SKIP ${labelA} 和 ${labelB} 声明了互斥，不会同机装，不比`);
      continue;
    }
    if (entries.get(a).length === 0 || entries.get(b).length === 0) {
      console.error(`${CHECK_LOG_PREFIX} FAIL 读不出 ${labelA} 或 ${labelB} 的文件清单`);
      failed = true;
      continue;
    }
    const failures = coexistFailures(entries.get(a), entries.get(b), labelA, labelB);
    for (const failure of failures) console.error(`${CHECK_LOG_PREFIX} FAIL ${failure}`);
    if (failures.length === 0)
      console.log(`${CHECK_LOG_PREFIX} OK ${labelA} 和 ${labelB} 没有相同的文件`);
    failed ||= failures.length > 0;
  }
  return failed ? CHECK_EXIT.FAILED : CHECK_EXIT.OK;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
