import { describe, expect, it } from "vitest";
import { CAPABILITY_KIND } from "../capability-mention/ref/constants";
import {
  META_PLUGIN_CHIPS,
  PLUGIN_CHIP_FILES_MAX,
  PLUGIN_CHIP_LABEL_MAX_CHARS,
  PLUGIN_CHIP_PATH_MAX_CHARS,
  PLUGIN_CHIP_REF_MAX_CHARS,
  PLUGIN_CHIP_TEXT_MAX_CHARS,
  PLUGIN_CHIPS_PER_MESSAGE_MAX,
} from "./constants";
import {
  buildPluginChipRef,
  dedupePluginChipRefs,
  matchPluginChipHint,
  parsePluginChipMarker,
  parsePluginChipRef,
  pluginChipCapabilityKeys,
  pluginChipMetadata,
  pluginChipRefsFromUnknown,
  serializePluginChipMarker,
  serializePluginChipRef,
} from "./pluginChipRef";

const PLUGIN_ID = "dev.example.plugin";
const CHIP_ID = "report";

function ref(overrides: Partial<Parameters<typeof buildPluginChipRef>[0]> = {}) {
  const built = buildPluginChipRef({
    pluginId: PLUGIN_ID,
    chipId: CHIP_ID,
    label: "月报",
    ref: "doc-1",
    text: "上下文正文",
    title: "月度报告",
    ...overrides,
  });
  if (!built) throw new Error("ref should build");
  return built;
}

describe("buildPluginChipRef", () => {
  it("pluginId / chipId 为空时返回 null", () => {
    expect(buildPluginChipRef({ pluginId: "", chipId: CHIP_ID })).toBeNull();
    expect(buildPluginChipRef({ pluginId: PLUGIN_ID, chipId: "" })).toBeNull();
  });

  it("label 缺省依次用 title、chipId；空 ref / text 归一为 null", () => {
    const withTitle = buildPluginChipRef({ pluginId: PLUGIN_ID, chipId: CHIP_ID, title: "标题" });
    expect(withTitle?.label).toBe("标题");
    const bare = buildPluginChipRef({ pluginId: PLUGIN_ID, chipId: CHIP_ID, ref: "", text: "  " });
    expect(bare).toMatchObject({ label: CHIP_ID, title: CHIP_ID, ref: null, text: null });
  });

  it("按上限截断 label / ref / text（按字符计）", () => {
    const built = ref({
      label: "字".repeat(PLUGIN_CHIP_LABEL_MAX_CHARS + 5),
      ref: "r".repeat(PLUGIN_CHIP_REF_MAX_CHARS + 5),
      text: "t".repeat(PLUGIN_CHIP_TEXT_MAX_CHARS + 5),
    });
    expect(Array.from(built.label)).toHaveLength(PLUGIN_CHIP_LABEL_MAX_CHARS);
    expect(built.ref).toHaveLength(PLUGIN_CHIP_REF_MAX_CHARS);
    expect(built.text).toHaveLength(PLUGIN_CHIP_TEXT_MAX_CHARS);
  });
});

describe("data 属性 JSON", () => {
  it("往返保持全部字段", () => {
    const original = ref();
    expect(parsePluginChipRef(serializePluginChipRef(original))).toEqual(original);
  });

  it("放入时的事实（verified / pluginName / files）往返；没有时不带键", () => {
    const original = ref({ verified: false, pluginName: "示例插件", files: ["C:/a.txt"] });
    expect(parsePluginChipRef(serializePluginChipRef(original))).toEqual(original);
    const raw = JSON.parse(serializePluginChipRef(ref())) as Record<string, unknown>;
    expect(Object.keys(raw)).not.toContain("verified");
    expect(Object.keys(raw)).not.toContain("files");
  });

  it("外部数据里的 files：丢掉非字符串 / 空串 / 超长，去重并按上限截断", () => {
    const many = Array.from({ length: PLUGIN_CHIP_FILES_MAX + 2 }, (_, i) => `C:/f${i}`);
    const parsed = parsePluginChipRef(
      JSON.stringify({
        pluginId: PLUGIN_ID,
        chipId: CHIP_ID,
        verified: "yes",
        files: [1, "", "x".repeat(PLUGIN_CHIP_PATH_MAX_CHARS + 1), "C:/f0", ...many],
      }),
    );
    expect(parsed?.verified).toBeUndefined();
    expect(parsed?.files).toEqual(many.slice(0, PLUGIN_CHIP_FILES_MAX));
  });

  it("坏 JSON / 缺字段返回 null", () => {
    expect(parsePluginChipRef("")).toBeNull();
    expect(parsePluginChipRef("{oops")).toBeNull();
    expect(parsePluginChipRef(JSON.stringify({ pluginId: PLUGIN_ID }))).toBeNull();
    expect(parsePluginChipRef(JSON.stringify([PLUGIN_ID, CHIP_ID]))).toBeNull();
  });
});

describe("正文 marker", () => {
  it("往返：label / pluginId / chipId / ref 保留，text 与放入事实不进正文，title 用 label", () => {
    const marker = serializePluginChipMarker(ref({ verified: false, files: ["C:/a.txt"] }));
    expect(marker.startsWith("<plugin-chip:")).toBe(true);
    expect(marker).not.toContain("上下文正文");
    expect(marker).not.toContain("C:/a.txt");
    expect(parsePluginChipMarker(marker)).toEqual({
      pluginId: PLUGIN_ID,
      chipId: CHIP_ID,
      label: "月报",
      ref: "doc-1",
      text: null,
      title: "月报",
    });
  });

  it("label 里的尖括号与换行被清洗，marker 仍可解析", () => {
    const marker = serializePluginChipMarker(ref({ label: "a<b>\nc" }));
    expect(marker.indexOf(">")).toBe(marker.length - 1);
    const parsed = parsePluginChipMarker(marker);
    expect(parsed?.pluginId).toBe(PLUGIN_ID);
    expect(parsed?.label).not.toMatch(/[<>\n]/);
  });

  it("字段数不对、不是数组、标签不对时返回 null", () => {
    expect(parsePluginChipMarker('<plugin-chip:["a","b","c"]>')).toBeNull();
    expect(parsePluginChipMarker('<plugin-chip:["a","b","c","d","e"]>')).toBeNull();
    expect(parsePluginChipMarker('<plugin-chip:{"a":1}>')).toBeNull();
    expect(parsePluginChipMarker("<plugin-chip:not json>")).toBeNull();
    expect(parsePluginChipMarker('<pack:["a","b","c","d"]>')).toBeNull();
  });
});

describe("去重、metadata 与回填匹配", () => {
  it("同身份去重保序，最多 PLUGIN_CHIPS_PER_MESSAGE_MAX 个", () => {
    const a = ref();
    const b = ref({ label: "另一个" });
    expect(dedupePluginChipRefs([a, b, a])).toEqual([a, b]);
    const many = Array.from({ length: PLUGIN_CHIPS_PER_MESSAGE_MAX + 3 }, (_, i) =>
      ref({ ref: `r${i}` }),
    );
    expect(dedupePluginChipRefs(many)).toHaveLength(PLUGIN_CHIPS_PER_MESSAGE_MAX);
  });

  it("metadata：有包裹时写 pluginChips，空时不带键；外部数据非法条目丢弃", () => {
    expect(pluginChipMetadata(undefined)).toEqual({});
    expect(pluginChipMetadata([])).toEqual({});
    const meta = pluginChipMetadata([ref()]);
    expect(meta[META_PLUGIN_CHIPS]).toEqual([ref()]);
    expect(pluginChipRefsFromUnknown([ref(), null, "x", { pluginId: 1 }])).toEqual([ref()]);
    expect(pluginChipRefsFromUnknown({})).toEqual([]);
  });

  it("matchPluginChipHint：同身份命中并补回 title / text；不在列表里返回 null", () => {
    const sent = ref();
    const parsed = parsePluginChipMarker(serializePluginChipMarker(sent));
    expect(parsed).not.toBeNull();
    expect(matchPluginChipHint(parsed!, [sent])).toEqual(sent);
    expect(matchPluginChipHint(parsed!, [ref({ ref: "doc-2" })])).toBeNull();
    expect(matchPluginChipHint(parsed!, undefined)).toBeNull();
  });

  it("能力键：每个插件一条 kind=plugin", () => {
    const keys = pluginChipCapabilityKeys([ref(), ref({ chipId: "other" })]);
    expect(keys).toEqual([{ kind: CAPABILITY_KIND.PLUGIN, target: PLUGIN_ID }]);
  });
});
