// @vitest-environment jsdom
/** 图片还没落盘就点发送：照旧拦下，并在输入框上方提示「还在处理」，不再是点了没反应。 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NEW_THREAD_DRAFT_KEY } from "../../features/chat/draft/constants";
import { usePasteNoticeStore } from "../../features/chat/composer/pasteNotice";
import type { AttachedFile } from "./chatInput";

vi.mock("../../stores/turnWithdrawalStore", () => ({ settleTurnWithdrawalOnce: () => undefined }));
vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { useComposerSendGate } from "./useComposerSendGate";

const pendingImage: AttachedFile = { id: "file-1", name: "shot.png", path: "", size: 3 };
const savedImage: AttachedFile = { ...pendingImage, path: "D:/managed/shot.png" };

function gate(threadId: string | null) {
  return renderHook(() =>
    useComposerSendGate({
      threadId,
      isStreaming: false,
      isCopyingFiles: false,
      inferenceBlocked: false,
    }),
  ).result.current;
}

describe("useComposerSendGate 图片未落盘", () => {
  beforeEach(() => usePasteNoticeStore.setState({ imagePendingByThread: {} }));

  it("拦下并按对话记提示", async () => {
    await expect(gate("thread-1")([pendingImage])).resolves.toBeNull();
    expect(usePasteNoticeStore.getState().imagePendingByThread["thread-1"]).toBe(true);
  });

  it("新对话草稿记在草稿键上", async () => {
    await expect(gate(null)([pendingImage])).resolves.toBeNull();
    expect(usePasteNoticeStore.getState().imagePendingByThread[NEW_THREAD_DRAFT_KEY]).toBe(true);
  });

  it("图片已落盘：放行，不提示", async () => {
    await expect(gate("thread-1")([savedImage])).resolves.toBe(false);
    expect(usePasteNoticeStore.getState().imagePendingByThread).toEqual({});
  });
});
