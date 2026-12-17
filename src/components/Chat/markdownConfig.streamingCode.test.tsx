import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PLAIN_CODE_LANG } from "../../features/chat/markdown-code/constants";
import type { OpenFence } from "../../features/chat/render-window/streamingMarkdownBlocks";
import { fenceDisplayName } from "./codeFenceName";

const highlighted: string[] = [];
const highlightedLangs: string[] = [];

vi.mock("@ant-design/x", () => ({
  CodeHighlighter: ({ lang, children }: { lang: string; children: string }) => {
    highlighted.push(children);
    highlightedLangs.push(lang);
    return <pre>{children}</pre>;
  },
  Think: () => null,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key,
  }),
}));

const { chatMarkdownComponents, StreamingOpenFenceContext } = await import("./markdownConfig");
const CodeBlock = chatMarkdownComponents.code;

type StreamStatus = "loading" | "done";

/** `streamStatus` 是 x-markdown 给 `<code>` 标的解析状态：未闭合的围栏为 loading。 */
function renderCode(code: string, openFence: OpenFence | null, streamStatus: StreamStatus) {
  return (
    <StreamingOpenFenceContext.Provider value={openFence}>
      <CodeBlock className="language-ts" block streamStatus={streamStatus}>
        {code}
      </CodeBlock>
    </StreamingOpenFenceContext.Provider>
  );
}

describe("流式代码块", () => {
  beforeEach(() => {
    highlighted.length = 0;
    highlightedLangs.length = 0;
  });

  it("未闭合时只显示正在编写的文件名和行数，不做高亮", () => {
    const fence = { info: "ts:src/a.ts", body: "const a = 1;\ncon" };
    render(renderCode(fence.body, fence, "loading"));

    expect(highlighted).toEqual([]);
    expect(screen.getByText("status.writingCode").className).toContain("sd-shimmer-text");
    expect(screen.getByText("a.ts").className).not.toContain("sd-shimmer-text");
    expect(screen.getByText(/status\.writingCodeLines:.*"count":2/)).toBeTruthy();
  });

  it("闭合后整块高亮，内容不变时重渲不再重算", () => {
    const { rerender } = render(renderCode("const a = 1;", null, "done"));
    rerender(renderCode("const a = 1;", null, "done"));

    expect(highlighted).toEqual(["const a = 1;"]);
  });

  it("仍未闭合、但围栏正文比实际渲染的多一截（差一帧）时照样显示占位", () => {
    const fence = { info: "ts", body: "const a = 1;\nconst b = 2;\n\n" };
    render(renderCode("const a = 1;\n", fence, "loading"));

    expect(highlighted).toEqual([]);
    expect(screen.getByText("status.writingCode")).toBeTruthy();
  });

  it("已闭合时即使围栏上下文还在也正常高亮", () => {
    const fence = { info: "ts", body: "const a = 1;\n" };
    render(renderCode("const a = 1;\n", fence, "done"));

    expect(highlighted).toEqual(["const a = 1;\n"]);
    expect(screen.queryByText("status.writingCode")).toBeNull();
  });

  it("不在流式在写块里（编辑器预览、公告）时，loading 的代码块也正常高亮", () => {
    render(renderCode("const a", null, "loading"));

    expect(highlighted).toEqual(["const a"]);
    expect(screen.queryByText("status.writingCode")).toBeNull();
  });
});

describe("代码块语言兜底", () => {
  beforeEach(() => {
    highlighted.length = 0;
    highlightedLangs.length = 0;
  });

  it("没写语言的块级代码用兜底语言，让 CodeHighlighter 渲染带复制按钮的标题栏", () => {
    render(
      <CodeBlock block streamStatus="done">
        {"echo a\n"}
      </CodeBlock>,
    );

    expect(highlightedLangs).toEqual([PLAIN_CODE_LANG]);
  });

  it("行内代码不兜底，语言保持为空", () => {
    render(<CodeBlock streamStatus="done">x</CodeBlock>);

    expect(highlightedLangs).toEqual([""]);
  });

  it("写了语言的块级代码照用原语言", () => {
    render(
      <CodeBlock className="language-bash" block streamStatus="done">
        {"echo a\n"}
      </CodeBlock>,
    );

    expect(highlightedLangs).toEqual(["bash"]);
  });
});

describe("fenceDisplayName", () => {
  it("从常见围栏写法里取文件名", () => {
    expect(fenceDisplayName("ts:src/a.ts")).toEqual({ file: "a.ts", lang: "ts" });
    expect(fenceDisplayName('python title="tools/b.py"')).toEqual({ file: "b.py", lang: "python" });
    expect(fenceDisplayName("tsx src\\c.tsx")).toEqual({ file: "c.tsx", lang: "tsx" });
  });

  it("只有语言或什么都没有时不给文件名", () => {
    expect(fenceDisplayName("rust")).toEqual({ file: null, lang: "rust" });
    expect(fenceDisplayName("")).toEqual({ file: null, lang: "" });
  });
});
