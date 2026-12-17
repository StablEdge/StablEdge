import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 拖分界线的光标（col-resize / row-resize）只允许出现在公共热区里。新写的分隔条必须走
 * `SplitterHitArea`，这样「只占后一侧 5px、不压滚动条」的规则才只有一处实现。
 *
 * 白名单里是不贴分栏分界线的拖动：布局编辑器的画板格子、表格列宽。
 */
const ROOT = resolve(process.cwd(), "src");
const SCANNED = /\.(ts|tsx|css)$/;
const SKIPPED = /\.test\.|[\\/]__fixtures__[\\/]|[\\/]generated[\\/]/;
const RESIZE_CURSOR = /cursor-(col|row)-resize|["'\s:](col|row)-resize/;

const ALLOWED = [
  "shared/ui/SplitterHitArea.tsx",
  "features/chat-workspace/layout-editor/BoardSplitter.tsx",
  "features/chat/markdown-table/MarkdownTable.tsx",
  "features/chat/markdown-table/useColumnResize.ts",
];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return SCANNED.test(full) && !SKIPPED.test(full) ? [full] : [];
  });
}

const toKey = (file: string) => relative(ROOT, file).split(sep).join("/");

describe("分隔条光标只出现在公共热区", () => {
  const hits = walk(ROOT)
    .filter((file) => RESIZE_CURSOR.test(readFileSync(file, "utf8")))
    .map(toKey);

  it("白名单外没有手写 col-resize / row-resize", () => {
    expect(hits.filter((key) => !ALLOWED.includes(key))).toEqual([]);
  });

  it("白名单里的文件都还在用（失效条目要删掉，免得白名单越攒越宽）", () => {
    expect(ALLOWED.filter((key) => !hits.includes(key))).toEqual([]);
  });
});
