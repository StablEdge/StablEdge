import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ModalShell } from "./ModalShell";

describe("ModalShell", () => {
  it("默认卡片封顶在窗口内，只有正文滚动，标题与操作区不跟着滚走", () => {
    render(
      <ModalShell title="标题" footer={<button type="button">完成</button>} onClose={vi.fn()}>
        <p>正文</p>
      </ModalShell>,
    );
    const body = screen.getByText("正文").parentElement as HTMLElement;
    expect(body.className).toContain("overflow-y-auto");
    const card = body.parentElement as HTMLElement;
    expect(card.className).toContain("max-h-full");
    // 标题栏盖在遮罩之上：遮罩得让出它的高度，卡片才不会钻到标题栏下面。
    expect(screen.getByRole("dialog").className).toContain("pt-9");
    expect(screen.getByText("标题").className).toContain("shrink-0");
    expect(screen.getByRole("button", { name: "完成" }).parentElement?.className).toContain(
      "shrink-0",
    );
  });

  it("自带卡片样式时不再套滚动层", () => {
    render(
      <ModalShell title="预览" cardClassName="flex h-[680px] flex-col" onClose={vi.fn()}>
        <p>正文</p>
      </ModalShell>,
    );
    expect(screen.getByText("正文").parentElement?.className).toContain("h-[680px]");
  });
});
