// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { buildOfficeReference } from "../../../../../components/Chat/chatInput";
import { registerComposerReferenceInserter } from "../../../../../platform/composerReferenceInsert";
import {
  OFFICE_REFERENCE_NOTICE_MS,
  OFFICE_REFERENCE_RESULT,
  referToChat,
  useOfficeReferenceNotice,
} from "../officeChatReference";

const ref = buildOfficeReference({
  absPath: "D:/ws/deck.pptx",
  kind: "pptx",
  locator: { kind: "pptx", slideIndex: 0 },
  text: "标题",
  workspaceRoot: "D:/ws",
});

let unregister: (() => void) | null = null;

afterEach(() => {
  unregister?.();
  unregister = null;
  vi.useRealTimers();
});

describe("referToChat", () => {
  it("插进输入框成功时不再复制", () => {
    const inserter = vi.fn(() => true);
    unregister = registerComposerReferenceInserter(inserter);
    const copy = vi.fn(() => true);
    expect(referToChat(ref, copy)).toBe(OFFICE_REFERENCE_RESULT.REFERENCED);
    expect(inserter).toHaveBeenCalledWith({ kind: "officeRef", ref });
    expect(copy).not.toHaveBeenCalled();
  });

  it("聊天侧没登记时退回剪贴板", () => {
    const copy = vi.fn(() => true);
    expect(referToChat(ref, copy)).toBe(OFFICE_REFERENCE_RESULT.COPIED);
    expect(copy).toHaveBeenCalledTimes(1);
  });

  it("没有可写的输入框时退回剪贴板", () => {
    unregister = registerComposerReferenceInserter(() => false);
    expect(referToChat(ref, () => true)).toBe(OFFICE_REFERENCE_RESULT.COPIED);
  });

  it("生成不了引用时直接走剪贴板；两条路都失败返回 null", () => {
    const inserter = vi.fn(() => true);
    unregister = registerComposerReferenceInserter(inserter);
    expect(referToChat(null, () => true)).toBe(OFFICE_REFERENCE_RESULT.COPIED);
    expect(inserter).not.toHaveBeenCalled();
    expect(referToChat(null, () => false)).toBeNull();
  });

  it("注销只撤销自己登记的实现", () => {
    const first = vi.fn(() => true);
    const offFirst = registerComposerReferenceInserter(first);
    unregister = registerComposerReferenceInserter(() => true);
    offFirst();
    expect(referToChat(ref, () => false)).toBe(OFFICE_REFERENCE_RESULT.REFERENCED);
    expect(first).not.toHaveBeenCalled();
  });
});

describe("useOfficeReferenceNotice", () => {
  it("提示到时自动消失，换文件立即清掉", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ path }) => useOfficeReferenceNotice(path), {
      initialProps: { path: "a.docx" },
    });
    act(() => result.current.show(OFFICE_REFERENCE_RESULT.COPIED));
    expect(result.current.result).toBe(OFFICE_REFERENCE_RESULT.COPIED);
    act(() => vi.advanceTimersByTime(OFFICE_REFERENCE_NOTICE_MS));
    expect(result.current.result).toBeNull();

    act(() => result.current.show(OFFICE_REFERENCE_RESULT.REFERENCED));
    rerender({ path: "b.docx" });
    expect(result.current.result).toBeNull();
  });
});
