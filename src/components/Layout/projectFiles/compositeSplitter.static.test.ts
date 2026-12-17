import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// CompositeFileColumns 牵连多个 store 和 IPC，渲染测试成本高；这里锁源码里分隔条的摆法：
// 横分界线挂在上一个成员栏里，热区从它的下边缘往下伸，不压上一栏贴底的横向滚动条。
const SOURCE = readFileSync(
  resolve(process.cwd(), "src/components/Layout/projectFiles/CompositeFileColumns.tsx"),
  "utf8",
);

describe("复合文件栏分隔条摆法", () => {
  it("用公共热区，贴在上一栏的下边缘之后", () => {
    expect(SOURCE).toContain("<SplitterHitArea");
    expect(SOURCE).toContain('orientation="horizontal"');
    expect(SOURCE).toContain("placement={SPLITTER_PLACEMENT.AFTER}");
    expect(SOURCE).toContain("boundary={SPLITTER_BOUNDARY_AT_END}");
  });

  it("不再自绘热区（没有手写的负偏移或 resize 光标）", () => {
    expect(SOURCE).not.toMatch(/cursor-row-resize|-bottom-\d|GripHorizontal/);
  });
});
