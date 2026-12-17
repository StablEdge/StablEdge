/**
 * 前端命令名表的解析（check:structure 的 command-policy-cmd-* 规则）。
 *
 * 命令名表有两种来源，合起来就是「前端登记的全部命令」：
 *   1. 主表：`src/platform/commands.ts` 的 `export const CMD = { … } as const`，必须存在；
 *   2. 拆出的领域表：`src/platform/<x>Commands.ts` 里 `export const <X>_CMD = { … } as const`。
 *      `commands.ts` 的行数基线只降不升（0.4.7 侧栏分组起），新领域的命令名放自己的文件。
 *      只认这一种写法：文件名以 `Commands.ts` 结尾、表名以 `_CMD` 结尾、`as const` 收尾。
 *
 * 口径与只有主表时相同、不放宽：所有表合起来每条命令**恰好一次**，同一字面量在一张表里或
 * 跨表出现两次都算重复；注册表与名表的双向对齐（缺失 / 孤儿）由调用方照旧逐条校验。
 *
 * 纯函数、无 IO，便于 `cmd-tables.test.mjs` 直接覆盖。
 */

/** 主表的变量名。 */
export const MAIN_TABLE = "CMD";
/** 拆出的领域表所在文件名的后缀（区分大小写，`commands.ts` 本身不算）。 */
export const SPLIT_FILE_SUFFIX = "Commands.ts";

const MAIN_TABLE_RE = /export\s+const\s+CMD\s*=\s*{([\s\S]*?)}\s*as\s+const/;
/** 领域表体不许含花括号（含注释里）：不会跨到下一个对象；写坏了只会少收，由 cmd-table-missing 报出来。 */
const SPLIT_TABLE_RE = /export\s+const\s+([A-Z][A-Z0-9_]*_CMD)\s*=\s*{([^{}]*)}\s*as\s+const/g;
const ENTRY_RE = /[A-Z_][A-Z0-9_]*\s*:\s*"([^"]+)"/g;

/** 表体里所有 `KEY: "value"` 的值（先去掉注释）。 */
export function tableValues(body) {
  const stripped = body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  return [...stripped.matchAll(ENTRY_RE)].map((m) => m[1]);
}

/** 文件名是不是拆出的领域表文件（只看文件名，不含目录）。 */
export function isSplitTableFile(fileName) {
  return fileName.endsWith(SPLIT_FILE_SUFFIX) && fileName !== SPLIT_FILE_SUFFIX;
}

/**
 * 汇总主表与拆出的领域表。
 *
 * @param {{ file: string; text: string }} main `commands.ts`
 * @param {ReadonlyArray<{ file: string; text: string }>} splits `src/platform/*Commands.ts`
 * @returns {{ mainFound: boolean; entries: { value: string; file: string; table: string }[] }}
 *   主表找不到时 `entries` 为空（与只有主表时的行为一致：先修主表）。
 */
export function collectCmdTables(main, splits) {
  const mainMatch = MAIN_TABLE_RE.exec(main.text);
  if (!mainMatch) return { mainFound: false, entries: [] };
  const entries = tableValues(mainMatch[1]).map((value) => ({
    value,
    file: main.file,
    table: MAIN_TABLE,
  }));
  for (const split of splits) {
    for (const m of split.text.matchAll(SPLIT_TABLE_RE)) {
      for (const value of tableValues(m[2])) {
        entries.push({ value, file: split.file, table: m[1] });
      }
    }
  }
  return { mainFound: true, entries };
}

/**
 * 重复登记：同一字面量出现不止一次（同表或跨表）。按值排序，每条带上出现的位置。
 *
 * @param {ReadonlyArray<{ value: string; file: string; table: string }>} entries
 * @returns {{ value: string; places: { file: string; table: string }[] }[]}
 */
export function findCmdDuplicates(entries) {
  const byValue = new Map();
  for (const { value, file, table } of entries) {
    const places = byValue.get(value) ?? [];
    places.push({ file, table });
    byValue.set(value, places);
  }
  return [...byValue.entries()]
    .filter(([, places]) => places.length > 1)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([value, places]) => ({ value, places }));
}
