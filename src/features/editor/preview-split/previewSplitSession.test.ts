/**
 * 会话恢复：「是否并排」只存在 filePreviewModeStore，编辑器会话快照不新增任何字段。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";
import {
  EDITOR_SESSION_PERSIST_DEBOUNCE_MS,
  PREF_KEY_EDITOR_SESSION,
} from "../../../components/editor/constants";

const invokeCmdMock = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  CommandError: { is: () => false },
}));

import {
  __resetSessionStateForTests,
  markSessionRestored,
  persistSession,
} from "../../../stores/editorPersistence";
import { newFileTab } from "../../../stores/editorTabs";
import { useFilePreviewModeStore } from "../../../stores/filePreviewModeStore";

const PAGE = "/ws/page.html";

beforeEach(() => {
  vi.useFakeTimers();
  invokeCmdMock.mockClear();
  __resetSessionStateForTests();
  useFilePreviewModeStore.setState({ defaultMode: "preview", modeByPath: {} });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("并排与会话快照", () => {
  it("文件设为并排后，会话快照里不出现 mode / preview 字段", () => {
    markSessionRestored([], null);
    useFilePreviewModeStore.getState().setViewMode(PAGE, "split");
    const tab = { ...newFileTab(PAGE), loading: false };
    persistSession([tab], tab.id);
    vi.advanceTimersByTime(EDITOR_SESSION_PERSIST_DEBOUNCE_MS);

    const call = invokeCmdMock.mock.calls.find(
      (args: unknown[]) =>
        args[0] === CMD.UI_PREF_SET &&
        (args[1] as { key?: string }).key === PREF_KEY_EDITOR_SESSION,
    ) as unknown[] | undefined;
    expect(call).toBeDefined();
    const snapshot = JSON.parse((call![1] as { value: string }).value) as {
      open: Record<string, unknown>[];
    };
    expect(snapshot.open).toEqual([{ kind: "file", path: PAGE }]);
    expect(Object.keys(snapshot.open[0])).not.toContain("mode");
    expect(Object.keys(snapshot.open[0])).not.toContain("preview");
  });
});
