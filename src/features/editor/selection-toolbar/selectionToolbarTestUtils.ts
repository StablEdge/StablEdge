/**
 * 选区浮条测试共用夹具：快照、对话分屏、copy / onDone 探针、看标注数和填备注的步骤。
 * 只给测试用；Harness 组件和 composerInsert / sideAsk 的 mock 仍写在各测试文件里
 * （vi.mock 只在测试文件里提升；组件和工具函数混放会触发 react-refresh 告警）。
 */
import { fireEvent, screen } from "@testing-library/react";
import { vi } from "vitest";
import { useChatStore } from "../../../stores/chatStore";
import { useComposerInsertRegistry } from "../../chat/composerInsert";
import type { EditorSelectionSnapshot } from "./selectionToolbarTypes";

export const TOOLBAR = "editor-selection-toolbar";
const RECT = { top: 10, bottom: 26, left: 10, right: 50 };

export function snapshot(text: string, anchor: number): EditorSelectionSnapshot<number> {
  return { rect: RECT, text, ref: null, anchor };
}

/** 一个或多个对话分屏，第一个是聚焦的分屏，输入框都已挂载。 */
export function setPanes(threadIds: string[]) {
  useChatStore.setState({
    chatGroups: threadIds.map((id, index) => ({ id: `g${index}`, tabIds: [id], activeId: id })),
    focusedChatGroupId: "g0",
    activeThreadId: threadIds[0] ?? null,
    openTabIds: threadIds.slice(0, 1),
  });
  useComposerInsertRegistry.setState({
    ids: Object.fromEntries(threadIds.map((id) => [id, true as const])),
  });
}

export const copy = vi.fn(() => true);
export const onDone = vi.fn();

export function count(): string {
  return screen.getByTestId("count").textContent ?? "";
}

/** 点某个标注按钮，填备注并提交。 */
export function annotate(button: string, note: string) {
  fireEvent.click(screen.getByTestId(button));
  fireEvent.change(screen.getByTestId("editor-annotation-note"), { target: { value: note } });
  fireEvent.click(screen.getByTestId("editor-annotation-submit"));
}
