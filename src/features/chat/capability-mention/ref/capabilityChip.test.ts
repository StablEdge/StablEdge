// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import {
  chipHintsFromEditable,
  chipHintsFromMetadata,
  chipHintsFromUnknown,
  compactChipHints,
  hydrateEditable,
} from "../../../../components/Chat/chatInput/hydrateEditable";
import { serializeEditable } from "../../../../components/Chat/chatInput/serializeEditable";
import {
  capabilitySendOptions,
  createCapabilityChip,
  extractCapabilityRefsFromEditable,
} from "./capabilityChip";
import { serializeCapabilityMarker } from "./capabilityRef";
import { CAPABILITY_REF_DATA_ATTR, META_EXPLICIT_CAPABILITIES } from "./constants";

const PLUGIN = { kind: "plugin", title: "PPT 助手", target: "demo.ppt" } as const;
const CLI = { kind: "cli", title: "gh", target: "gh" } as const;

function editableWith(...nodes: (Node | string)[]): HTMLDivElement {
  const el = document.createElement("div");
  for (const node of nodes) el.append(node);
  return el;
}

describe("capability chip", () => {
  it("chip 是不可编辑的 span，带 data-cap-ref；插件是不带文字的圆球，名字只在 aria-label", () => {
    const chip = createCapabilityChip(PLUGIN);
    expect(chip.contentEditable).toBe("false");
    expect(JSON.parse(chip.getAttribute(CAPABILITY_REF_DATA_ATTR) ?? "")).toEqual(PLUGIN);
    expect(chip.textContent).toBe("");
    expect(chip.getAttribute("aria-label")).toBe(PLUGIN.title);
  });

  it("CLI 包裹显示等宽的命令名", () => {
    const chip = createCapabilityChip(CLI);
    expect(chip.textContent).toBe(CLI.title);
    expect(chip.querySelector(".font-mono")?.textContent).toBe(CLI.title);
  });

  it("序列化成 marker，提取只认结构化 chip", () => {
    const typed = serializeCapabilityMarker(CLI);
    const el = editableWith("用 ", createCapabilityChip(PLUGIN), ` 做；${typed}`);
    expect(serializeEditable(el)).toBe(`用 ${serializeCapabilityMarker(PLUGIN)} 做；${typed}`);
    expect(extractCapabilityRefsFromEditable(el)).toEqual([PLUGIN]);
    expect(capabilitySendOptions(el)).toEqual({
      explicitCapabilities: [{ kind: "plugin", target: "demo.ppt" }],
    });
    expect(capabilitySendOptions(editableWith(typed))).toEqual({});
  });

  it("同一能力出现两次只提取一次", () => {
    const el = editableWith(createCapabilityChip(CLI), " ", createCapabilityChip(CLI));
    expect(extractCapabilityRefsFromEditable(el)).toEqual([CLI]);
  });
});

describe("hydrate capability markers", () => {
  const text = `先用 ${serializeCapabilityMarker(PLUGIN)} 再跑 ${serializeCapabilityMarker(CLI)}`;

  it("没有 hints 时 marker 保持文本", () => {
    const el = document.createElement("div");
    hydrateEditable(el, text);
    expect(el.querySelector(`[${CAPABILITY_REF_DATA_ATTR}]`)).toBeNull();
    expect(el.textContent).toBe(text);
  });

  it("只把 metadata 里记过的 marker 还原成 chip，往返不变", () => {
    const hints = chipHintsFromMetadata({
      [META_EXPLICIT_CAPABILITIES]: [{ kind: "plugin", target: "demo.ppt" }],
    });
    expect(hints.capabilities).toEqual(["plugin:demo.ppt"]);
    const el = document.createElement("div");
    hydrateEditable(el, text, hints);
    expect(extractCapabilityRefsFromEditable(el)).toEqual([PLUGIN]);
    expect(serializeEditable(el)).toBe(text);
  });

  it("hints 从编辑区读出、写盘压缩、从 JSON 读回", () => {
    const el = editableWith(createCapabilityChip(CLI));
    const hints = chipHintsFromEditable(el);
    expect(hints.capabilities).toEqual(["cli:gh"]);
    const compact = compactChipHints(hints);
    expect(compact).toEqual({ capabilities: ["cli:gh"] });
    expect(chipHintsFromUnknown(JSON.parse(JSON.stringify(compact))).capabilities).toEqual([
      "cli:gh",
    ]);
    expect(compactChipHints({ capabilities: [] })).toBeUndefined();
  });
});
