import { describe, expect, it } from "vitest";
import { CONTEXT_REF_TITLE_MAX_CHARS } from "../../../../components/Chat/chatInput/contextReference";
import {
  buildCapabilityRef,
  capabilityKey,
  capabilityKeysFromUnknown,
  capabilityMetadata,
  capabilityPluginIds,
  capabilityWire,
  dedupeCapabilityRefs,
  parseCapabilityMarker,
  parseCapabilityRef,
  serializeCapabilityMarker,
  serializeCapabilityRef,
} from "./capabilityRef";
import { CAPABILITY_MARKER_RE, META_EXPLICIT_CAPABILITIES } from "./constants";

describe("capability marker", () => {
  it("四种种类各自往返，前缀与 wire 值分开", () => {
    const cases = [
      { kind: "plugin", title: "PPT 助手", target: "demo.ppt", tag: "plugin" },
      { kind: "mcp_server", title: "github", target: "github", tag: "mcp" },
      {
        kind: "mcp_tool",
        title: "Create issue",
        target: "mcp__github__create_issue",
        tag: "mcp-tool",
      },
      { kind: "cli", title: "gh", target: "gh", tag: "cli" },
    ] as const;
    for (const { tag, ...ref } of cases) {
      const marker = serializeCapabilityMarker(ref);
      expect(marker).toBe(`<${tag}:${JSON.stringify([ref.title, ref.target])}>`);
      expect(CAPABILITY_MARKER_RE.test(marker)).toBe(true);
      expect(parseCapabilityMarker(marker)).toEqual(ref);
    }
  });

  it("清洗标题与 target：尖括号换成下划线、换行折成空格、超长截断", () => {
    const longTitle = "x".repeat(CONTEXT_REF_TITLE_MAX_CHARS + 5);
    const marker = serializeCapabilityMarker({
      kind: "plugin",
      title: "a<b>\n c",
      target: "id<1>",
    });
    expect(marker).toBe('<plugin:["a_b_ c","id_1_"]>');
    const clamped = buildCapabilityRef({ kind: "cli", title: longTitle, target: "gh" });
    expect(clamped?.title).toBe(`${"x".repeat(CONTEXT_REF_TITLE_MAX_CHARS)}…`);
    expect(buildCapabilityRef({ kind: "cli", title: "", target: "gh" })?.title).toBe("gh");
    expect(buildCapabilityRef({ kind: "cli", title: "gh", target: "  " })).toBeNull();
  });

  it("非法 marker 返回 null", () => {
    for (const bad of [
      "<plugin:not-json>",
      '<plugin:["only-one"]>',
      '<plugin:["t",""]>',
      '<unknown:["t","x"]>',
      '<conversation:["t","thread-1"]>',
      'prefix <cli:["gh","gh"]>',
    ]) {
      expect(parseCapabilityMarker(bad)).toBeNull();
    }
  });

  it("chip data 属性 JSON 往返，结构不合法返回 null", () => {
    const ref = { kind: "mcp_server", title: "Git", target: "git" } as const;
    expect(parseCapabilityRef(serializeCapabilityRef(ref))).toEqual(ref);
    expect(parseCapabilityRef("")).toBeNull();
    expect(parseCapabilityRef("{")).toBeNull();
    expect(parseCapabilityRef('{"kind":"skill","target":"pdf"}')).toBeNull();
    expect(parseCapabilityRef('{"kind":"cli"}')).toBeNull();
  });
});

describe("capability keys", () => {
  const refs = [
    { kind: "plugin", title: "A", target: "demo.a" },
    { kind: "cli", title: "gh", target: "gh" },
    { kind: "plugin", title: "A again", target: "demo.a" },
    { kind: "mcp_server", title: "gh", target: "gh" },
  ] as const;

  it("按 kind:target 去重并保序", () => {
    expect(dedupeCapabilityRefs(refs).map(capabilityKey)).toEqual([
      "plugin:demo.a",
      "cli:gh",
      "mcp_server:gh",
    ]);
  });

  it("下发与 metadata 只带身份字段，空时省略", () => {
    expect(capabilityWire(refs)).toEqual([
      { kind: "plugin", target: "demo.a" },
      { kind: "cli", target: "gh" },
      { kind: "mcp_server", target: "gh" },
    ]);
    expect(capabilityWire([])).toBeUndefined();
    expect(capabilityWire(undefined)).toBeUndefined();
    expect(capabilityMetadata(undefined)).toEqual({});
    expect(capabilityMetadata(refs)[META_EXPLICIT_CAPABILITIES]).toHaveLength(3);
    expect(capabilityPluginIds(refs)).toEqual(["demo.a"]);
  });

  it("外部数据里丢弃非法条目", () => {
    expect(
      capabilityKeysFromUnknown([
        { kind: "cli", target: "gh" },
        { kind: "skill", target: "pdf" },
        "plugin:demo",
        null,
        { kind: "plugin" },
      ]),
    ).toEqual([{ kind: "cli", target: "gh" }]);
    expect(capabilityKeysFromUnknown("nope")).toEqual([]);
  });
});
