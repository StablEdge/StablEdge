/**
 * 插件包裹找落点与声明：按 threadId / 草稿取输入框、草稿附件状态登记，以及声明列表的命中与缓存。
 * 放进输入框的落点与附件联删见 `pluginChipInsert.test.tsx`。
 */
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCapabilitySnapshotStore } from "../capability-mention/catalog/capabilitySnapshotStore";
import { registerComposerRoot } from "../composerRoots";
import { CHAT_CHIP_DRAFT_THREAD_ID } from "./constants";
import { composerForThread, findPluginChipDecl } from "./index";
import { useComposerAttachmentSink } from "./pluginChipAttachments";
import { registerDraftComposer } from "./pluginChipDraftRoots";
import { listPluginChatChips } from "./pluginChipHost";
import {
  cleanupPluginChipDom,
  editable,
  resetPluginChipHostState,
  THREAD_ID,
} from "./pluginChipInsertTestFixtures";
import { testDecl, testPluginRecord, TEST_CHIP_ID, TEST_PLUGIN_ID } from "./pluginChipTestFixtures";

const { upsert } = vi.hoisted(() => ({ upsert: vi.fn() }));

vi.mock("../../../i18n/t", () => ({ tChat: (key: string) => key }));
vi.mock("../../system-reminders/systemReminderStore", () => ({
  useSystemReminderStore: { getState: () => ({ upsert }) },
}));
vi.mock("./pluginChipHost", () => ({
  resolvePluginChip: vi.fn(),
  listPluginChatChips: vi.fn(() => Promise.resolve([])),
}));

const cleanups: Array<() => void> = [];

beforeEach(() => {
  upsert.mockReset();
  resetPluginChipHostState();
});

afterEach(() => cleanupPluginChipDom(cleanups));

describe("composerForThread", () => {
  it("按 threadId 取已登记的输入框", () => {
    const el = editable();
    cleanups.push(registerComposerRoot(THREAD_ID, () => el));
    expect(composerForThread(THREAD_ID)).toBe(el);
    expect(composerForThread("other")).toBeNull();
  });

  it("草稿（空串）取草稿输入框：聚焦栏优先、其次最后登记，未挂载的跳过", () => {
    expect(composerForThread(CHAT_CHIP_DRAFT_THREAD_ID)).toBeNull();
    const focused = editable();
    const other = editable();
    const detached = document.createElement("div");
    cleanups.push(registerDraftComposer(() => focused, true));
    cleanups.push(registerDraftComposer(() => other, false));
    cleanups.push(registerDraftComposer(() => detached, true));
    expect(composerForThread(CHAT_CHIP_DRAFT_THREAD_ID)).toBe(focused);
    cleanups.shift()?.();
    expect(composerForThread(CHAT_CHIP_DRAFT_THREAD_ID)).toBe(other);
  });

  it("useComposerAttachmentSink：草稿且当前标签时登记，卸载后注销；非草稿不登记", () => {
    const el = editable();
    const ref = { current: el };
    const setFiles = vi.fn();
    const sync = vi.fn();
    const draft = renderHook(() =>
      useComposerAttachmentSink(ref, setFiles, sync, true, { draft: true, primary: true }),
    );
    expect(composerForThread(CHAT_CHIP_DRAFT_THREAD_ID)).toBe(el);
    draft.unmount();
    expect(composerForThread(CHAT_CHIP_DRAFT_THREAD_ID)).toBeNull();
    const plain = renderHook(() => useComposerAttachmentSink(ref, setFiles, sync, true));
    expect(composerForThread(CHAT_CHIP_DRAFT_THREAD_ID)).toBeNull();
    plain.unmount();
  });
});

describe("findPluginChipDecl", () => {
  it("命中返回声明，未声明返回 null；同一状态下只读一次列表", async () => {
    vi.mocked(listPluginChatChips).mockResolvedValue([testDecl()]);
    await expect(findPluginChipDecl(TEST_PLUGIN_ID, TEST_CHIP_ID)).resolves.toMatchObject({
      chipId: TEST_CHIP_ID,
    });
    await expect(findPluginChipDecl(TEST_PLUGIN_ID, "missing")).resolves.toBeNull();
    expect(listPluginChatChips).toHaveBeenCalledTimes(1);
  });

  it("插件启用状态变化后缓存失效、重读列表", async () => {
    vi.mocked(listPluginChatChips).mockResolvedValue([testDecl()]);
    await findPluginChipDecl(TEST_PLUGIN_ID, TEST_CHIP_ID);
    useCapabilitySnapshotStore.setState({
      plugins: [testPluginRecord(TEST_PLUGIN_ID, "disabled")],
      loadedAt: Date.now(),
    });
    vi.mocked(listPluginChatChips).mockResolvedValue([]);
    await expect(findPluginChipDecl(TEST_PLUGIN_ID, TEST_CHIP_ID)).resolves.toBeNull();
    expect(listPluginChatChips).toHaveBeenCalledTimes(2);
  });

  it("列表读失败返回 null 且不缓存", async () => {
    vi.mocked(listPluginChatChips).mockRejectedValueOnce(new Error("down"));
    await expect(findPluginChipDecl(TEST_PLUGIN_ID, TEST_CHIP_ID)).resolves.toBeNull();
    vi.mocked(listPluginChatChips).mockResolvedValue([testDecl()]);
    await expect(findPluginChipDecl(TEST_PLUGIN_ID, TEST_CHIP_ID)).resolves.not.toBeNull();
    expect(listPluginChatChips).toHaveBeenCalledTimes(2);
  });
});
