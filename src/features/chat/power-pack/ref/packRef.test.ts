import { describe, expect, it } from "vitest";
import { PACKS_PER_MESSAGE_MAX } from "../constants";
import {
  buildPackRef,
  dedupePackRefs,
  packHintKey,
  packMetadata,
  packRefsFromUnknown,
  parsePackMarker,
  parsePackRef,
  serializePackMarker,
  serializePackRef,
} from "./packRef";

describe("packRef", () => {
  it("id 为空不成引用，名字为空用 id", () => {
    expect(buildPackRef({ id: "", name: "写周报" })).toBeNull();
    expect(buildPackRef({ id: "p1", name: "" })).toEqual({ id: "p1", name: "p1" });
  });

  it("chip 属性 JSON 往返；坏数据返回 null", () => {
    const ref = { id: "p1", name: "写周报" };
    expect(parsePackRef(serializePackRef(ref))).toEqual(ref);
    expect(parsePackRef("")).toBeNull();
    expect(parsePackRef("{")).toBeNull();
    expect(parsePackRef("[1,2]")).toBeNull();
    expect(parsePackRef('{"name":"x"}')).toBeNull();
  });

  it("消息 marker 往返，名字里的引号和尖括号不破坏结构", () => {
    const ref = { id: "p-9", name: '周报 "v2"' };
    const marker = serializePackMarker(ref);
    expect(marker.startsWith("<pack:")).toBe(true);
    expect(parsePackMarker(marker)).toEqual(ref);
    // 尖括号会提前结束 marker，序列化时换成下划线。
    const angled = parsePackMarker(serializePackMarker({ id: "p-1", name: "a<b>" }));
    expect(angled).toEqual({ id: "p-1", name: "a_b_" });
    expect(parsePackMarker('<skill:["a","b"]>')).toBeNull();
    expect(parsePackMarker('<pack:["only-one"]>')).toBeNull();
    expect(parsePackMarker("<pack:not-json>")).toBeNull();
  });

  it("按 id 去重、保序，并截到每条消息上限", () => {
    const many = Array.from({ length: PACKS_PER_MESSAGE_MAX + 2 }, (_, i) => ({
      id: `p${i}`,
      name: `包${i}`,
    }));
    const out = dedupePackRefs([many[1], many[0], many[1], ...many]);
    expect(out).toHaveLength(PACKS_PER_MESSAGE_MAX);
    expect(out.map((ref) => ref.id).slice(0, 2)).toEqual(["p1", "p0"]);
  });

  it("metadata 往返：没有包时不写字段，非法条目丢弃", () => {
    expect(packMetadata([])).toEqual({});
    expect(packMetadata(undefined)).toEqual({});
    const meta = packMetadata([{ id: "p1", name: "写周报" }]);
    expect(packRefsFromUnknown(meta.explicitPacks)).toEqual([{ id: "p1", name: "写周报" }]);
    expect(packRefsFromUnknown([{ id: 1 }, null, "x", { id: "p2" }])).toEqual([
      { id: "p2", name: "p2" },
    ]);
    expect(packRefsFromUnknown("nope")).toEqual([]);
  });

  it("回填键带 pack: 前缀，和能力键不撞", () => {
    expect(packHintKey({ id: "p1" })).toBe("pack:p1");
  });
});
