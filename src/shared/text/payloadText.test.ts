import { describe, expect, it } from "vitest";
import { asId, asText, asTextList, isRecord } from "./payloadText";

describe("payloadText", () => {
  it("isRecord accepts plain objects only", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord("x")).toBe(false);
  });

  it("asText keeps strings and serializes structured values", () => {
    expect(asText("a")).toBe("a");
    expect(asText(null)).toBe("");
    expect(asText(undefined)).toBe("");
    expect(asText(3)).toBe("3");
    expect(asText(false)).toBe("false");
    expect(asText({ ok: true })).toBe('{"ok":true}');
    expect(asText([1, 2])).toBe("[1,2]");
  });

  it("asText falls back to String() for unserializable values", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(asText(cyclic)).toBe("[object Object]");
  });

  it("asId only accepts strings and finite numbers", () => {
    expect(asId("w1")).toBe("w1");
    expect(asId(7)).toBe("7");
    expect(asId(Number.NaN)).toBe("");
    expect(asId({ id: 1 })).toBe("");
    expect(asId(undefined)).toBe("");
  });

  it("asTextList drops empty items and tolerates non-arrays", () => {
    expect(asTextList("x")).toEqual([]);
    expect(asTextList(["a", null, 1, ""])).toEqual(["a", "1"]);
  });
});
