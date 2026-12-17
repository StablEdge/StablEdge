/**
 * 插件包裹放进输入框：落点、附件联删、宿主请求失败与坐标落点。
 * 输入框定位与声明查询见 `pluginChipLookup.test.tsx`。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import { CommandError } from "../../../platform/invoke";
import {
  CHAT_CHIP_DRAFT_THREAD_ID,
  PLUGIN_CHIP_I18N,
  PLUGIN_CHIP_KEY_ATTR,
  PLUGIN_CHIP_OWNER_ATTR,
} from "./constants";
import { insertPluginChip, insertPluginChipRequest } from "./index";
import { registerComposerAttachmentSink } from "./pluginChipAttachments";
import { resolvePluginChip } from "./pluginChipHost";
import {
  chipOrder,
  cleanupPluginChipDom,
  editable,
  placeCaret,
  pluginChips,
  resetPluginChipHostState,
  sinkSpies,
  THREAD_ID,
} from "./pluginChipInsertTestFixtures";
import {
  flushAsync,
  testAttachment,
  testChip,
  TEST_CHIP_ID,
  TEST_PLUGIN_ID,
} from "./pluginChipTestFixtures";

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

describe("insertPluginChip 落点", () => {
  it("不传 at、编辑区里没有光标时追加到末尾", () => {
    const el = editable("hello");
    insertPluginChip({ threadId: THREAD_ID, editable: el }, testChip());
    expect(el.firstChild?.textContent).toBe("hello");
    expect(pluginChips(el)).toHaveLength(1);
    expect(el.childNodes[1]).toBe(pluginChips(el)[0]);
  });

  it("不传 at 时插在光标处", () => {
    const el = editable("hello world");
    placeCaret(el.firstChild!, 5);
    insertPluginChip({ threadId: THREAD_ID, editable: el }, testChip());
    expect(el.firstChild?.textContent).toBe("hello");
    expect(el.childNodes[1]).toBe(pluginChips(el)[0]);
    expect(el.lastChild?.textContent).toBe(" world");
  });

  it("光标在包裹里面、紧贴包裹前后时，都挪到包裹连同它的附件之后", () => {
    const el = editable();
    const target = { threadId: THREAD_ID, editable: el };
    insertPluginChip(target, testChip({ label: "A", attachments: [testAttachment("f1")] }));
    const [first] = pluginChips(el);
    const key = first.getAttribute(PLUGIN_CHIP_KEY_ATTR);
    const index = Array.from(el.childNodes).indexOf(first);
    const positions: Array<[Node, number]> = [
      [first.querySelector("span:last-child")!.firstChild!, 0],
      [el, index + 1],
      [el, index],
      [first.nextSibling!, 0],
    ];
    for (const [node, offset] of positions) {
      const before = pluginChips(el).length;
      placeCaret(node, offset);
      insertPluginChip(target, testChip({ label: `B${before}` }));
      const order = chipOrder(el);
      expect(order.slice(0, 3)).toEqual(["A", `file:${key}`, `B${before}`]);
      pluginChips(el)
        .find((chip) => chip.textContent?.includes(`B${before}`))
        ?.remove();
    }
  });
});

describe("附件联删", () => {
  it("附件进本输入框状态；删掉包裹后附件 chip 与状态一并去掉", async () => {
    const el = editable();
    const sink = sinkSpies();
    cleanups.push(registerComposerAttachmentSink(el, sink));
    const chip = testChip({ attachments: [testAttachment("f1"), testAttachment("f2")] });
    insertPluginChip({ threadId: THREAD_ID, editable: el }, chip);

    const [node] = pluginChips(el);
    const key = node.getAttribute(PLUGIN_CHIP_KEY_ATTR)!;
    expect(sink.add).toHaveBeenCalledTimes(1);
    const files = sink.add.mock.calls[0][0] as Array<{ id: string; ownerChipKey?: string }>;
    expect(files.map((file) => [file.id, file.ownerChipKey])).toEqual([
      ["f1", key],
      ["f2", key],
    ]);
    expect(el.querySelectorAll(`[${PLUGIN_CHIP_OWNER_ATTR}="${key}"]`)).toHaveLength(2);

    node.remove();
    await flushAsync();
    expect(el.querySelectorAll(`[${PLUGIN_CHIP_OWNER_ATTR}]`)).toHaveLength(0);
    expect(sink.removeOwned).toHaveBeenCalledWith(key);
    expect(sink.sync).toHaveBeenCalled();
  });

  it("别的包裹还在时不动它的附件", async () => {
    const el = editable();
    const sink = sinkSpies();
    cleanups.push(registerComposerAttachmentSink(el, sink));
    const target = { threadId: THREAD_ID, editable: el };
    insertPluginChip(target, testChip({ label: "A", attachments: [testAttachment("f1")] }));
    insertPluginChip(target, testChip({ label: "B", attachments: [testAttachment("f2")] }));
    const [a, b] = pluginChips(el);
    const keyB = b.getAttribute(PLUGIN_CHIP_KEY_ATTR);
    a.remove();
    await flushAsync();
    expect(chipOrder(el)).toEqual(["B", `file:${keyB}`]);
    expect(sink.removeOwned).toHaveBeenCalledTimes(1);
  });
});

describe("insertPluginChipRequest", () => {
  it("宿主拒绝时弹提示（按错误码选正文）、返回 false、不插入", async () => {
    const el = editable("x");
    vi.mocked(resolvePluginChip).mockRejectedValue(
      new CommandError({
        code: PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_PLUGIN_DISABLED,
        message: "off",
        retryable: false,
      }),
    );
    const ok = await insertPluginChipRequest(
      { threadId: THREAD_ID, editable: el },
      { pluginId: TEST_PLUGIN_ID, chipId: TEST_CHIP_ID },
    );
    expect(ok).toBe(false);
    expect(pluginChips(el)).toHaveLength(0);
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        tone: "warning",
        title: PLUGIN_CHIP_I18N.ERROR_TITLE,
        message: PLUGIN_CHIP_I18N.ERROR_PLUGIN_DISABLED,
      }),
    );
  });

  it("未知错误用通用正文", async () => {
    vi.mocked(resolvePluginChip).mockRejectedValue(new Error("boom"));
    await insertPluginChipRequest(
      { threadId: THREAD_ID, editable: editable() },
      { pluginId: TEST_PLUGIN_ID, chipId: TEST_CHIP_ID },
    );
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ message: PLUGIN_CHIP_I18N.ERROR_FAILED }),
    );
  });

  it("有坐标但取不到落点时插到末尾（不落在光标处）；threadId 原样传给 resolve", async () => {
    const el = editable("hello");
    placeCaret(el.firstChild!, 0);
    vi.mocked(resolvePluginChip).mockResolvedValue(testChip());
    const ok = await insertPluginChipRequest(
      { threadId: CHAT_CHIP_DRAFT_THREAD_ID, editable: el },
      { pluginId: TEST_PLUGIN_ID, chipId: TEST_CHIP_ID },
      { x: 10, y: 10 },
    );
    expect(ok).toBe(true);
    expect(resolvePluginChip).toHaveBeenCalledWith(
      { pluginId: TEST_PLUGIN_ID, chipId: TEST_CHIP_ID },
      CHAT_CHIP_DRAFT_THREAD_ID,
    );
    expect(el.firstChild?.textContent).toBe("hello");
    expect(el.childNodes[1]).toBe(pluginChips(el)[0]);
  });
});
