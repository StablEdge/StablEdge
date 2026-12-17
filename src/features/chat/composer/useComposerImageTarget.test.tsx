// @vitest-environment jsdom
import type React from "react";
import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { createFileChip, FILE_ATTR, type AttachedFile } from "../../../components/Chat/chatInput";
import { composerImageTargetOf } from "../../../platform/composerImageTargets";
import { COMPOSER_DRAFT_FLUSH_EVENT } from "../draft/constants";
import { useComposerImageTarget } from "./useComposerImageTarget";

const ORIGINAL: AttachedFile = {
  id: "chip-1",
  name: "cat.jpg",
  size: 10,
  path: "C:/att/cat.jpg",
  thumbnailUrl: "data:image/png;base64,AAAA",
};

function setup(threadId: string | null = "thread-1") {
  const editable = document.createElement("div");
  editable.append("前 ", createFileChip(ORIGINAL), " 后");
  document.body.append(editable);
  const editableRef = { current: editable };
  let files: AttachedFile[] = [ORIGINAL];
  const setAttachedFiles = vi.fn((update: React.SetStateAction<AttachedFile[]>) => {
    files = typeof update === "function" ? update(files) : update;
  });
  const syncFromDom = vi.fn();
  const hook = renderHook(() =>
    useComposerImageTarget({ threadId, editableRef, syncFromDom, setAttachedFiles }),
  );
  return { editable, hook, syncFromDom, files: () => files };
}

describe("useComposerImageTarget", () => {
  it("按 chip id 找到所在输入框，原位换图并同步附件状态与草稿", () => {
    const { editable, hook, syncFromDom, files } = setup();
    const flushed = vi.fn();
    window.addEventListener(COMPOSER_DRAFT_FLUSH_EVENT, flushed);
    const target = composerImageTargetOf("chip-1");
    expect(target?.threadId()).toBe("thread-1");
    target?.replace("chip-1", {
      path: "C:/att/cat-标注.png",
      name: "cat-标注.png",
      size: 20,
      thumbnailUrl: "blob:edited",
    });
    const chip = editable.querySelector(`[${FILE_ATTR}]`) as HTMLElement;
    expect(chip.getAttribute(FILE_ATTR)).toBe("chip-1");
    expect(chip.getAttribute("data-file-path")).toBe("C:/att/cat-标注.png");
    expect(chip.getAttribute("data-file-name")).toBe("cat-标注.png");
    expect(chip.querySelector("img")?.getAttribute("src")).toBe("blob:edited");
    // 位置不变：仍夹在原来的两段文字之间。
    expect(editable.textContent?.startsWith("前 ")).toBe(true);
    expect(chip.previousSibling?.textContent).toBe("前 ");
    expect(files()).toEqual([
      {
        ...ORIGINAL,
        path: "C:/att/cat-标注.png",
        name: "cat-标注.png",
        size: 20,
        thumbnailUrl: "blob:edited",
      },
    ]);
    expect(syncFromDom).toHaveBeenCalledTimes(1);
    expect(flushed).toHaveBeenCalledTimes(1);
    window.removeEventListener(COMPOSER_DRAFT_FLUSH_EVENT, flushed);
    hook.unmount();
    editable.remove();
  });

  it("chip 被删或输入框卸载后找不到目标", () => {
    const { editable, hook } = setup();
    editable.querySelector(`[${FILE_ATTR}]`)?.remove();
    expect(composerImageTargetOf("chip-1")).toBeNull();
    editable.append(createFileChip(ORIGINAL));
    expect(composerImageTargetOf("chip-1")).not.toBeNull();
    hook.unmount();
    expect(composerImageTargetOf("chip-1")).toBeNull();
    editable.remove();
  });
});
