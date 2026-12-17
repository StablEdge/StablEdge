import { describe, expect, it } from "vitest";
import type { PluginChipRef } from "../../../entities/chat";
import {
  PLUGIN_CHIP_LABEL_MAX_CHARS,
  PLUGIN_CHIP_NOTES_PER_REQUEST_MAX,
  PLUGIN_CHIP_REF_MAX_CHARS,
  PLUGIN_CHIP_TEXT_MAX_CHARS,
} from "./constants";
import { pluginChipNotesForSend } from "./pluginChipNotes";

const PLUGIN = "dev.example.plugin";

function chip(overrides: Partial<PluginChipRef> = {}): PluginChipRef {
  return {
    pluginId: PLUGIN,
    chipId: "report",
    label: "月报",
    ref: "doc-1",
    text: "上下文正文",
    title: "月度报告",
    ...overrides,
  };
}

describe("pluginChipNotesForSend", () => {
  it("映射成蛇形字段，带上插件名；没有可带的条目时返回 undefined", () => {
    expect(pluginChipNotesForSend([chip({ pluginName: "示例插件" })])).toEqual([
      {
        plugin_id: PLUGIN,
        plugin_name: "示例插件",
        chip_id: "report",
        label: "月报",
        ref: "doc-1",
        text: "上下文正文",
      },
    ]);
    expect(pluginChipNotesForSend(undefined)).toBeUndefined();
    expect(pluginChipNotesForSend([])).toBeUndefined();
  });

  it("空字段不带键：只有 ref 或只有正文的包裹各自只带有值的那项", () => {
    expect(pluginChipNotesForSend([chip({ text: null })])).toEqual([
      { plugin_id: PLUGIN, chip_id: "report", label: "月报", ref: "doc-1" },
    ]);
    expect(pluginChipNotesForSend([chip({ ref: null, label: "" })])).toEqual([
      { plugin_id: PLUGIN, chip_id: "report", text: "上下文正文" },
    ]);
  });

  it("plugin_id 或 chip_id 为空（含只有空白）的跳过", () => {
    const notes = pluginChipNotesForSend([
      chip({ pluginId: "" }),
      chip({ chipId: "  " }),
      chip({ chipId: "kept" }),
    ]);
    expect(notes?.map((note) => note.chip_id)).toEqual(["kept"]);
    expect(pluginChipNotesForSend([chip({ pluginId: "" })])).toBeUndefined();
  });

  it("既没有正文也没有 ref 的包裹跳过", () => {
    expect(pluginChipNotesForSend([chip({ ref: null, text: null })])).toBeUndefined();
    expect(pluginChipNotesForSend([chip({ ref: " ", text: "" })])).toBeUndefined();
  });

  it(`最多 ${PLUGIN_CHIP_NOTES_PER_REQUEST_MAX} 条（按过滤后的条目计）`, () => {
    const chips = [
      chip({ chipId: "bare", ref: null, text: null }),
      ...Array.from({ length: PLUGIN_CHIP_NOTES_PER_REQUEST_MAX + 3 }, (_, i) =>
        chip({ chipId: `c${i}` }),
      ),
    ];
    const notes = pluginChipNotesForSend(chips);
    expect(notes).toHaveLength(PLUGIN_CHIP_NOTES_PER_REQUEST_MAX);
    expect(notes?.[0]?.chip_id).toBe("c0");
  });

  it("各字段按前端长度上限截断（按字符计）", () => {
    const long = chip({
      label: "标".repeat(PLUGIN_CHIP_LABEL_MAX_CHARS + 5),
      ref: "r".repeat(PLUGIN_CHIP_REF_MAX_CHARS + 5),
      text: "😀".repeat(PLUGIN_CHIP_TEXT_MAX_CHARS + 5),
    });
    const note = pluginChipNotesForSend([long])?.[0];
    expect(Array.from(note?.label ?? "")).toHaveLength(PLUGIN_CHIP_LABEL_MAX_CHARS);
    expect(note?.ref).toHaveLength(PLUGIN_CHIP_REF_MAX_CHARS);
    expect(Array.from(note?.text ?? "")).toHaveLength(PLUGIN_CHIP_TEXT_MAX_CHARS);
  });
});
