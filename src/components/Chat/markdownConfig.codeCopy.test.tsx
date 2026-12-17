import { render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PLAIN_CODE_LANG } from "../../features/chat/markdown-code/constants";

/** 用真的 @ant-design/x CodeHighlighter：没写语言的块级代码也要有带复制按钮的标题栏。 */
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const { chatMarkdownComponents } = await import("./markdownConfig");
const CodeBlock = chatMarkdownComponents.code;

const HEADER = ".ant-codeHighlighter-header";
const COPY_BUTTON = ".ant-actions-copy";

describe("代码块复制按钮", () => {
  it("没写语言的块级代码显示标题栏和复制按钮", async () => {
    // Prism 没有名为 text 的语言包，CodeHighlighter 按纯文本显示并告警一次。
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { container } = render(
      <CodeBlock block streamStatus="done">
        {"echo a\n"}
      </CodeBlock>,
    );

    await waitFor(() => expect(container.querySelector(`${HEADER} ${COPY_BUTTON}`)).not.toBeNull());
    expect(container.querySelector(HEADER)).toHaveTextContent(PLAIN_CODE_LANG);
    warn.mockRestore();
  });

  it("行内代码仍是纯 <code>，没有标题栏", () => {
    const { container } = render(<CodeBlock streamStatus="done">x</CodeBlock>);

    expect(container.querySelector(HEADER)).toBeNull();
    expect(container.querySelector("code")).toHaveTextContent("x");
  });
});
