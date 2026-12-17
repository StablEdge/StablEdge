import assert from "node:assert/strict";
import { test } from "node:test";

import { isConflictMarker, parseGrepOutput } from "./check-conflict-markers.mjs";

// 标记现拼，免得本文件自己被扫到。
const OURS = "<".repeat(7);
const BASE = "|".repeat(7);
const THEIRS = ">".repeat(7);
const MIDDLE = "=".repeat(7);

test("认三种行首标记（后跟空格或行尾）", () => {
  for (const line of [
    `${OURS} HEAD`,
    `${BASE} merged common ancestors`,
    `${THEIRS} feat/x`,
    OURS,
  ]) {
    assert.equal(isConflictMarker(line), true, line);
  }
});

test("分隔线、不在行首、长度不对、后面紧跟字符的都不算", () => {
  for (const line of [
    MIDDLE,
    ` ${OURS} HEAD`,
    `${OURS}< HEAD`,
    `${THEIRS}x`,
    "<<<<<< HEAD",
    "a >>>>>>> b",
  ]) {
    assert.equal(isConflictMarker(line), false, line);
  }
});

test("解析 git grep -n 输出，路径里带冒号也能拆对", () => {
  const output = [
    `src/a.ts:12:${OURS} HEAD`,
    `docs/x.md:3:${MIDDLE}`,
    `C:/w/b.rs:7:${THEIRS} topic`,
    "",
  ].join("\n");
  assert.deepEqual(parseGrepOutput(output), [
    { file: "src/a.ts", line: 12, text: `${OURS} HEAD` },
    { file: "C:/w/b.rs", line: 7, text: `${THEIRS} topic` },
  ]);
});
