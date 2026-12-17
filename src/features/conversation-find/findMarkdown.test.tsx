/** 真实 Markdown 渲染（XMarkdown + Prism 代码高亮 + 链接）上的查找：只登记 Range，不改 DOM。 */
import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatMarkdown } from "../../components/Chat/ChatMarkdown";
import { FIND_SEGMENT_ATTR } from "./constants";
import { FindPainter } from "./findPainter";
import { normalizeNeedle } from "./searchText";
import { installFakeHighlights, type InstalledHighlights } from "./__tests__/fakeHighlights";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const MARKDOWN = [
  "调用 **renderFoo** 之前先看 [Foo 文档](https://example.com/guide)。",
  "",
  "```ts",
  "const renderFoo = (foo: number) => foo + 1;",
  "```",
].join("\n");

let fake: InstalledHighlights;

beforeEach(() => {
  fake = installFakeHighlights();
});

afterEach(() => {
  fake.uninstall();
});

async function renderMarkdown() {
  // 与 AssistantOutputBlock 同结构：段落根节点包着 ChatMarkdown（不引入工具卡片链上的 Monaco）。
  const view = render(
    <div className="sd-prose" {...{ [FIND_SEGMENT_ATTR]: "a1" }}>
      <ChatMarkdown content={MARKDOWN} />
    </div>,
  );
  const root = view.container.querySelector<HTMLElement>(`[${FIND_SEGMENT_ATTR}="a1"]`)!;
  await waitFor(() => expect(root.querySelector("pre")).not.toBeNull());
  return { view, root };
}

describe("对话内查找 × 真实 Markdown", () => {
  it("代码块里命中，高亮前后语法高亮 DOM 完全不变", async () => {
    const { view, root } = await renderMarkdown();
    const before = root.innerHTML;
    const painter = new FindPainter("md", view.container as HTMLElement, normalizeNeedle("foo"));
    const ranges = painter.rangesFor("a1");
    // 正文 renderFoo、链接文字 Foo、代码里 renderFoo / foo / foo，共 5 处；地址里的不算。
    expect(ranges.map((range) => range.toString().toLowerCase())).toEqual([
      "foo",
      "foo",
      "foo",
      "foo",
      "foo",
    ]);
    const pre = root.querySelector("pre")!;
    // 代码确实被切成了语法高亮 token（关键词会跨多个 span）。
    expect(pre.querySelectorAll("span").length).toBeGreaterThan(1);
    expect(ranges.filter((range) => pre.contains(range.startContainer))).toHaveLength(3);
    painter.setCurrent("a1", 2);
    expect(root.innerHTML).toBe(before);
    expect(root.querySelectorAll("mark")).toHaveLength(0);
    painter.dispose();
  });

  it("链接文字里命中，链接元素与地址保持原样", async () => {
    const { view, root } = await renderMarkdown();
    const link = root.querySelector("a")!;
    const href = link.getAttribute("href");
    const painter = new FindPainter(
      "md",
      view.container as HTMLElement,
      normalizeNeedle("Foo 文档"),
    );
    painter.setCurrent("a1", 0);
    const current = painter.currentRange();
    expect(current?.toString()).toBe("Foo 文档");
    expect(link.contains(current!.startContainer)).toBe(true);
    expect(root.querySelector("a")).toBe(link);
    expect(link.getAttribute("href")).toBe(href);
    painter.dispose();
  });
});
