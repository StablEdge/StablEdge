// @vitest-environment jsdom
/** 接收框的 onCopy：普通 Ctrl+C 照常写剪贴板；右键菜单已在捕获阶段写好（defaultPrevented）时不覆盖。 */
import { act, renderHook } from "@testing-library/react";
import type { ClipboardEvent } from "react";
import { describe, expect, it, vi } from "vitest";

import { OFFICE_REF_MIME } from "../../../../components/Chat/chatInput";
import { useDocxCrossSelection } from "../../selection/useDocxCrossSelection";
import { span, THREE } from "../__fixtures__/docxRangeFixtures";

function renderSelection() {
  const hook = renderHook(() =>
    useDocxCrossSelection({
      path: "C:/w/a.docx",
      workspaceRoot: "C:/w",
      model: THREE,
      baseModel: THREE,
      scrollRootRef: { current: null },
      editorRootRef: { current: null },
    }),
  );
  act(() => {
    expect(hook.result.current.controller.set(span(["p0", 6], ["p2", 4]))).toBeNull();
  });
  return hook;
}

function copyEvent(prevented: boolean) {
  const setData = vi.fn<(type: string, value: string) => void>();
  const preventDefault = vi.fn();
  const event = {
    clipboardData: { setData },
    preventDefault,
    isDefaultPrevented: () => prevented,
  } as unknown as ClipboardEvent<HTMLTextAreaElement>;
  return { event, setData, preventDefault };
}

describe("cross-paragraph selection sink onCopy", () => {
  it("writes the selection for a plain Ctrl+C", () => {
    const { result } = renderSelection();
    const { event, setData, preventDefault } = copyEvent(false);
    result.current.sink.onCopy(event);
    expect(preventDefault).toHaveBeenCalled();
    expect(setData.mock.calls.map(([type]) => type)).toContain(OFFICE_REF_MIME);
  });

  it("leaves the clipboard alone when the menu copy already wrote it", () => {
    const { result } = renderSelection();
    const { event, setData } = copyEvent(true);
    result.current.sink.onCopy(event);
    expect(setData).not.toHaveBeenCalled();
  });
});
