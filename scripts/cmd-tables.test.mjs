import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  collectCmdTables,
  findCmdDuplicates,
  isSplitTableFile,
  tableValues,
} from "./cmd-tables.mjs";

const DESKTOP_ROOT = path.resolve(import.meta.dirname, "..");
const PLATFORM = path.join(DESKTOP_ROOT, "src", "platform");

const MAIN = {
  file: "commands.ts",
  text: `export const CMD = {
  // ---- auth ----
  AUTH_GET_DEVICE_ID: "auth_get_device_id",
  /* 注释里的 X: "commented_out" 不算 */
  THREAD_LIST: "thread_list",
} as const;`,
};
const SPLIT = {
  file: "foldersCommands.ts",
  text: `export const FOLDERS_CMD = {
  LIST: "folders_list",
  CREATE: "folders_create",
} as const;
export interface FolderCommandContracts { [FOLDERS_CMD.LIST]: { args: { a: "x" } } }`,
};
const values = (result) => result.entries.map((e) => e.value);

test("表体去掉注释后取出全部值", () => {
  assert.deepEqual(tableValues(MAIN.text), ["auth_get_device_id", "thread_list"]);
});

test("拆出的领域表能被认到，并记下来自哪张表", () => {
  const result = collectCmdTables(MAIN, [SPLIT]);
  assert.equal(result.mainFound, true);
  assert.deepEqual(values(result), [
    "auth_get_device_id",
    "thread_list",
    "folders_list",
    "folders_create",
  ]);
  const list = result.entries.find((e) => e.value === "folders_list");
  assert.deepEqual(list, {
    value: "folders_list",
    file: "foldersCommands.ts",
    table: "FOLDERS_CMD",
  });
});

test("只认 export const <X>_CMD = { … } as const 这一种写法", () => {
  const others = {
    file: "otherCommands.ts",
    text: `const LOCAL_CMD = { A: "not_exported" } as const;
export const FOLDERS_NAMES = { A: "wrong_suffix" } as const;
export const LOOSE_CMD = { A: "not_as_const" };
export const lower_CMD = { A: "lowercase" } as const;`,
  };
  assert.deepEqual(values(collectCmdTables(MAIN, [others])), ["auth_get_device_id", "thread_list"]);
});

test("同表重复与跨表重复都报出来", () => {
  const dupInSplit = {
    file: "aCommands.ts",
    text: `export const A_CMD = { X: "folders_list", Y: "folders_list" } as const;`,
  };
  const dupAcross = {
    file: "bCommands.ts",
    text: `export const B_CMD = { T: "thread_list" } as const;`,
  };
  const dups = findCmdDuplicates(collectCmdTables(MAIN, [SPLIT, dupInSplit, dupAcross]).entries);
  assert.deepEqual(
    dups.map((d) => d.value),
    ["folders_list", "thread_list"],
  );
  const across = dups.find((d) => d.value === "thread_list");
  assert.deepEqual(
    across.places.map((p) => p.table),
    ["CMD", "B_CMD"],
  );
  assert.equal(dups.find((d) => d.value === "folders_list").places.length, 3);
});

test("没有重复时不报", () => {
  assert.deepEqual(findCmdDuplicates(collectCmdTables(MAIN, [SPLIT]).entries), []);
});

test("主表找不到时不收拆出的表（调用方报 cmd-table-not-found，缺失照旧逐条报）", () => {
  const result = collectCmdTables({ file: "commands.ts", text: "export const OTHER = {};" }, [
    SPLIT,
  ]);
  assert.equal(result.mainFound, false);
  assert.deepEqual(result.entries, []);
});

test("拆出的表里没有的命令不会凭空出现（缺失仍由调用方报 cmd-table-missing）", () => {
  const registered = new Set(values(collectCmdTables(MAIN, [SPLIT])));
  assert.equal(registered.has("folders_delete"), false);
});

test("只认 *Commands.ts，commands.ts 本身和测试文件不算", () => {
  assert.equal(isSplitTableFile("foldersCommands.ts"), true);
  assert.equal(isSplitTableFile("commands.ts"), false);
  assert.equal(isSplitTableFile("Commands.ts"), false);
  assert.equal(isSplitTableFile("foldersCommands.test.ts"), false);
});

test("仓库里的 FOLDERS_CMD 被认到，且与 CMD 不重复", () => {
  const read = (name) => ({
    file: name,
    text: fs.readFileSync(path.join(PLATFORM, name), "utf-8"),
  });
  const splits = fs.readdirSync(PLATFORM).filter(isSplitTableFile).map(read);
  const result = collectCmdTables(read("commands.ts"), splits);
  assert.equal(result.mainFound, true);
  const folders = result.entries.filter((e) => e.table === "FOLDERS_CMD").map((e) => e.value);
  assert.ok(folders.includes("folders_list"));
  assert.deepEqual(findCmdDuplicates(result.entries), []);
});
