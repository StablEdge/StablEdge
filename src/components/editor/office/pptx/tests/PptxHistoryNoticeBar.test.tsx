/** 撤销 / 重做写回文件后的提示浮条：成功和失败各长什么样，关闭后焦点去哪。 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OFFICE_EDITOR_ATTR } from "../../../../../features/office-save/constants";
import { PPTX_HISTORY_NOTICE_TESTID, PptxHistoryNoticeBar } from "../history/PptxHistoryNoticeBar";
import { PPTX_HISTORY_NOTICE_TONE, type PptxHistoryNotice } from "../history/pptxHistoryDeps";

const DONE: PptxHistoryNotice = { tone: PPTX_HISTORY_NOTICE_TONE.SUCCESS, text: "已撤销" };
const FAILED: PptxHistoryNotice = { tone: PPTX_HISTORY_NOTICE_TONE.ERROR, text: "写入失败" };
const PAGE_TESTID = "page";

/** 和真编辑器一样的骨架：带标记的编辑器根节点里，一个可聚焦的画布容器和浮条并排。 */
function renderBar(notice: PptxHistoryNotice | null) {
  const onDismiss = vi.fn();
  render(
    <div {...{ [OFFICE_EDITOR_ATTR]: "" }}>
      <div data-testid={PAGE_TESTID} tabIndex={0} />
      <PptxHistoryNoticeBar notice={notice} onDismiss={onDismiss} />
    </div>,
  );
  return { onDismiss, bar: screen.queryByTestId(PPTX_HISTORY_NOTICE_TESTID) };
}

describe("PptxHistoryNoticeBar", () => {
  it("没有要说的：什么都不渲染", () => {
    expect(renderBar(null).bar).toBeNull();
  });

  it("成功：按状态播报，显示原话，没有关闭按钮（过几秒自己消失）", () => {
    const { bar } = renderBar(DONE);
    expect(bar).toHaveAttribute("role", "status");
    expect(bar).toHaveAttribute("data-tone", PPTX_HISTORY_NOTICE_TONE.SUCCESS);
    expect(bar).toHaveTextContent(DONE.text);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("失败：按警告播报，带一个关闭按钮", () => {
    const { bar, onDismiss } = renderBar(FAILED);
    expect(bar).toHaveAttribute("role", "alert");
    expect(bar).toHaveAttribute("data-tone", PPTX_HISTORY_NOTICE_TONE.ERROR);
    expect(bar).toHaveTextContent(FAILED.text);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("点关闭：通知上层关掉，焦点放回画布（按钮会跟着浮条消失）", () => {
    const { onDismiss } = renderBar(FAILED);
    const close = screen.getByRole("button");
    close.focus();
    fireEvent.click(close);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByTestId(PAGE_TESTID));
  });

  it("不在 Office 编辑器里（没有落脚点）：照样能关，不报错", () => {
    const onDismiss = vi.fn();
    render(<PptxHistoryNoticeBar notice={FAILED} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole("button"));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
