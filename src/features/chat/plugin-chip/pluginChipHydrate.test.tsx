import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chipHintsFromEditable,
  chipHintsFromMetadata,
  hydrateEditable,
} from "../../../components/Chat/chatInput/hydrateEditable";
import { serializeEditable } from "../../../components/Chat/chatInput/serializeEditable";
import {
  resetCapabilitySnapshot,
  resetPluginIconCache,
} from "../capability-mention/catalog/capabilitySnapshotStore";
import { capabilitySendOptions } from "../capability-mention/ref/capabilityChip";
import { CAPABILITY_KIND } from "../capability-mention/ref/constants";
import { createFileChip } from "../../../components/Chat/chatInput/chipFactory";
import { PLUGIN_CHIP_DATA_ATTR, PLUGIN_CHIP_KEY_ATTR, PLUGIN_CHIP_OWNER_ATTR } from "./constants";
import { registerComposerAttachmentSink } from "./pluginChipAttachments";
import { extractPluginChipRefsFromEditable } from "./pluginChipDom";
import { createPluginChipFromRef } from "./pluginChipElement";
import { insertPluginChip } from "./pluginChipInsert";
import {
  buildPluginChipRef,
  parsePluginChipRef,
  pluginChipMetadata,
  serializePluginChipMarker,
} from "./pluginChipRef";
import {
  flushAsync,
  seedPlugins,
  testAttachment,
  testChip,
  testPluginRecord,
  TEST_CHIP_ID,
  TEST_PLUGIN_ID,
} from "./pluginChipTestFixtures";

vi.mock("../../../i18n/t", () => ({ tChat: (key: string) => key }));
vi.mock("./pluginChipHost", () => ({
  resolvePluginChip: vi.fn(),
  listPluginChatChips: vi.fn(() => Promise.resolve([])),
}));

const REF = buildPluginChipRef({
  pluginId: TEST_PLUGIN_ID,
  chipId: TEST_CHIP_ID,
  label: "月报",
  ref: "doc-1",
  text: "上下文正文",
  title: "月度报告",
})!;

function editableWithChip(): HTMLDivElement {
  const el = document.createElement("div");
  el.setAttribute("contenteditable", "true");
  el.append("看看 ", createPluginChipFromRef(REF, { iconDataUrl: null, verified: true }), " 吧");
  document.body.append(el);
  return el;
}

const cleanups: Array<() => void> = [];

function editable(): HTMLDivElement {
  const el = document.createElement("div");
  el.setAttribute("contenteditable", "true");
  document.body.append(el);
  return el;
}

/** 输入框里放一个带两个附件的包裹，按发送口径算出正文与 metadata hints。 */
function sentWithAttachments(extra?: HTMLElement) {
  const source = editable();
  insertPluginChip(
    { threadId: "t1", editable: source },
    testChip({ attachments: [testAttachment("f1"), testAttachment("f2")] }),
  );
  if (extra) source.append(" ", extra);
  const text = serializeEditable(source);
  const hints = chipHintsFromMetadata(
    pluginChipMetadata(extractPluginChipRefsFromEditable(source)),
  );
  source.remove();
  return { text, hints };
}

beforeEach(() => {
  seedPlugins([testPluginRecord()]);
});

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  resetCapabilitySnapshot();
  resetPluginIconCache();
  document.body.innerHTML = "";
});

describe("插件包裹序列化与回填", () => {
  it("序列化成 marker；text 不进正文", () => {
    const text = serializeEditable(editableWithChip());
    expect(text).toContain(serializePluginChipMarker(REF));
    expect(text).not.toContain("上下文正文");
  });

  it("按发送时的 metadata 回填成包裹，并补回 title / text", () => {
    const text = serializeEditable(editableWithChip());
    const target = document.createElement("div");
    hydrateEditable(target, text, chipHintsFromMetadata(pluginChipMetadata([REF])));
    const chips = target.querySelectorAll(`[${PLUGIN_CHIP_DATA_ATTR}]`);
    expect(chips).toHaveLength(1);
    expect(parsePluginChipRef(chips[0].getAttribute(PLUGIN_CHIP_DATA_ATTR) ?? "")).toEqual(REF);
    expect(serializeEditable(target)).toBe(text);
  });

  it("没有 hints（手打 / 粘贴的 marker）时保持文本", () => {
    const text = serializeEditable(editableWithChip());
    const target = document.createElement("div");
    hydrateEditable(target, text, chipHintsFromMetadata({}));
    expect(target.querySelector(`[${PLUGIN_CHIP_DATA_ATTR}]`)).toBeNull();
    expect(target.textContent).toContain("<plugin-chip:");
  });

  it("chipHintsFromEditable 带上编辑区里的包裹（草稿 / 复制粘贴回填用）", () => {
    expect(chipHintsFromEditable(editableWithChip()).pluginChips).toEqual([REF]);
  });

  it("发送选项带 pluginChips，并把所属插件并进 explicitCapabilities", () => {
    const options = capabilitySendOptions(editableWithChip());
    expect(options.pluginChips).toEqual([REF]);
    expect(options.explicitCapabilities).toEqual([
      { kind: CAPABILITY_KIND.PLUGIN, target: TEST_PLUGIN_ID },
    ]);
  });

  it("回填按 metadata 里的 storedPath 把附件接回包裹；删包裹时附件 chip 与状态一并去掉", async () => {
    const { text, hints } = sentWithAttachments();
    expect(hints.pluginChips?.[0].files).toEqual(["C:/att/f1.txt", "C:/att/f2.txt"]);
    const target = editable();
    const sink = { add: vi.fn(), removeOwned: vi.fn(), sync: vi.fn() };
    cleanups.push(registerComposerAttachmentSink(target, sink));

    const files = hydrateEditable(target, text, hints);
    const chip = target.querySelector<HTMLElement>(`[${PLUGIN_CHIP_DATA_ATTR}]`)!;
    const key = chip.getAttribute(PLUGIN_CHIP_KEY_ATTR);
    expect(key).toBeTruthy();
    expect(files.map((file) => [file.path, file.ownerChipKey])).toEqual([
      ["C:/att/f1.txt", key],
      ["C:/att/f2.txt", key],
    ]);
    expect(target.querySelectorAll(`[${PLUGIN_CHIP_OWNER_ATTR}="${key}"]`)).toHaveLength(2);

    await flushAsync();
    expect(sink.removeOwned).not.toHaveBeenCalled();
    chip.remove();
    await flushAsync();
    expect(target.querySelectorAll(`[${PLUGIN_CHIP_OWNER_ATTR}]`)).toHaveLength(0);
    expect(sink.removeOwned).toHaveBeenCalledWith(key);
  });

  it("不在包裹路径列表里的文件保持无归属；没有附件的包裹不打 key", () => {
    const own = createFileChip({ id: "u1", name: "mine.txt", size: 1, path: "C:/mine.txt" });
    const { text, hints } = sentWithAttachments(own);
    const target = editable();
    const files = hydrateEditable(target, text, hints);
    expect(files.find((file) => file.path === "C:/mine.txt")?.ownerChipKey).toBeUndefined();
    expect(target.querySelectorAll(`[${PLUGIN_CHIP_OWNER_ATTR}]`)).toHaveLength(2);

    const plain = editable();
    hydrateEditable(
      plain,
      serializeEditable(editableWithChip()),
      chipHintsFromMetadata(pluginChipMetadata([REF])),
    );
    expect(plain.querySelector(`[${PLUGIN_CHIP_KEY_ATTR}]`)).toBeNull();
  });

  it("编辑区没有包裹时不带这两个字段", () => {
    const el = document.createElement("div");
    el.textContent = "plain";
    expect(capabilitySendOptions(el)).toEqual({});
  });
});
