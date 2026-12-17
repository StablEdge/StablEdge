/**
 * 形态矩阵终端字段的门禁（Me 终端版对齐稿 §5，分版本门禁对齐稿 v1 §4.1，CLI 改名对齐表第 5 条）：
 *   1. 镜像：terminal-fields.json 和代码一致（tui-dist-flavor 的 FLAVORS、tui-dist-lib 的程序名、
 *      npm/<包>/package.json 的 name、bin、stabledgeLauncher，tui/src/flavor.rs 提示用户敲的命令）；
 *   2. 撞名：zip 名、npm 包名、npm 命令、自启值名、图形包命令名和别名，跨形态两两不同；同一形态里 npm 命令和
 *      图形包命令（或别名）同名，必须在 sameName 里写明理由和到期版本，过了到期版本即失败；
 *   3. 同源：sameName 里 with=cli 的，两个入口的帮助都出自 headless::command_set，图形包按形态打开转交。
 * 规则是 terminal-fields-rules.mjs 里的纯函数（单测 check-terminal-fields.test.mjs），这里只读文件。
 * 用法：node scripts/flavor/check-terminal-fields.mjs [--flavor <id>]：只核这个形态的镜像，撞名照旧看全部形态
 * （Me 的导出树没有团队版的 npm 包，导出时改写成 --flavor me）。
 * TODO(flavor-matrix-stage-a)：阶段 A 进 domode 后改读 flavor-matrix.json 的 terminal、cli、cargoFeature，
 * internal 的 cli 名也一起进撞名检查。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CODE_FLAVORS,
  ENTRY_SOURCES,
  mirrorFailures,
  nameFailures,
  NPM_DIR,
  parseTuiNames,
  shapeFailures,
  sharedSourceFailures,
  TUI_FLAVOR_FILE,
} from "./terminal-fields-rules.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const FIELDS_FILE = "scripts/flavor/terminal-fields.json";
const FLAVOR_FLAG = "--flavor";

/** 读文件跑全部检查；`only` 给了时只核这个形态的镜像。 */
export function run({ repo = REPO, only = null } = {}) {
  const read = (rel) => fs.readFileSync(path.join(repo, rel), "utf8");
  const fields = JSON.parse(read(FIELDS_FILE));
  if (only && !fields[only]) return [`${FLAVOR_FLAG} ${only}：${FIELDS_FILE} 里没有这个形态`];
  const shape = shapeFailures(fields);
  if (shape.length > 0) return shape;
  const tuiSource = read(TUI_FLAVOR_FILE);
  const tuiByFlavor = Object.fromEntries(
    Object.entries(CODE_FLAVORS).map(([id, code]) => [id, parseTuiNames(tuiSource, code.cfg)]),
  );
  const manifests = fs
    .readdirSync(path.join(repo, NPM_DIR), { withFileTypes: true })
    .filter(
      (dirent) =>
        dirent.isDirectory() &&
        fs.existsSync(path.join(repo, NPM_DIR, dirent.name, "package.json")),
    )
    .map((dirent) => JSON.parse(read(`${NPM_DIR}/${dirent.name}/package.json`)));
  const failures = [];
  for (const [id, entry] of Object.entries(fields)) {
    if (id.startsWith("$") || !entry.terminal || (only && id !== only)) continue;
    const npmManifest =
      manifests.find((manifest) => manifest.name === entry.terminal.npmPackage) ?? null;
    failures.push(
      ...mirrorFailures(id, entry.terminal, { tuiNames: tuiByFlavor[id], npmManifest }),
    );
  }
  const appVersion = JSON.parse(read("package.json")).version;
  failures.push(...nameFailures(fields, tuiByFlavor, appVersion));
  const sources = Object.fromEntries(
    Object.entries(ENTRY_SOURCES).map(([key, rel]) => [key, read(rel)]),
  );
  failures.push(...sharedSourceFailures(fields, sources));
  return failures;
}

function main(argv) {
  const at = argv.indexOf(FLAVOR_FLAG);
  const only = at < 0 ? null : (argv[at + 1] ?? "");
  const failures = run({ only });
  if (failures.length === 0) {
    console.log(`[check:terminal-fields] OK${only ? `（${FLAVOR_FLAG} ${only}）` : ""}`);
    return 0;
  }
  console.error(`[check:terminal-fields] ${failures.length} 项不通过（数据在 ${FIELDS_FILE}）：`);
  for (const failure of failures) console.error(`  - ${failure}`);
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
