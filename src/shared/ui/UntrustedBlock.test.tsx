import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { UntrustedBlock } from "./UntrustedBlock";

describe("UntrustedBlock", () => {
  it("头部说明和正文都按纯文本渲染，不解析 HTML 或链接", () => {
    const raw = '<img src=x onerror="alert(1)"> [点我](javascript:alert(1))';
    render(<UntrustedBlock head="来自外部平台的原文">{raw}</UntrustedBlock>);
    const block = screen.getByTestId("untrusted-block");
    expect(block.textContent).toContain("来自外部平台的原文");
    expect(block.textContent).toContain(raw);
    expect(block.querySelector("img")).toBeNull();
    expect(block.querySelector("a")).toBeNull();
  });

  it("可以换 testId 并追加类名", () => {
    render(
      <UntrustedBlock head="h" testId="custom-untrusted" className="mt-2">
        body
      </UntrustedBlock>,
    );
    expect(screen.getByTestId("custom-untrusted").className).toContain("mt-2");
  });
});
