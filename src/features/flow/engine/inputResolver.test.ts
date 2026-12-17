import { describe, expect, it } from "vitest";
import {
  getReferencedOutput,
  resolveConfigString,
  resolveInputs,
  resolveTemplateValue,
  stringifyResolvedValue,
} from "./inputResolver";
import type { Edge } from "@xyflow/react";
import type { WorkflowEdgeData } from "../../../types/workflow";

const edge = (
  source: string,
  target: string,
  sourcePort: string,
  targetPort: string,
): Edge<WorkflowEdgeData> => ({
  id: `${source}.${sourcePort}->${target}.${targetPort}`,
  source,
  target,
  data: {
    sourcePort,
    targetPort,
    dataType: "any",
  } as WorkflowEdgeData,
});

describe("resolveInputs", () => {
  it("pulls upstream output values into target inputs by port id", () => {
    const outputs = new Map<string, Record<string, unknown>>([["a", { result: 42, extra: "x" }]]);
    const inputs = resolveInputs("b", [edge("a", "b", "result", "in")], outputs);
    expect(inputs).toEqual({ in: 42 });
  });

  it("ignores edges whose target does not match", () => {
    const outputs = new Map<string, Record<string, unknown>>([["a", { result: 1 }]]);
    const inputs = resolveInputs("b", [edge("a", "z", "result", "in")], outputs);
    expect(inputs).toEqual({});
  });

  it("skips edges whose source has no output yet", () => {
    const outputs = new Map<string, Record<string, unknown>>();
    const inputs = resolveInputs("b", [edge("a", "b", "result", "in")], outputs);
    expect(inputs).toEqual({});
  });

  it("skips edges whose source port is missing from upstream output", () => {
    const outputs = new Map<string, Record<string, unknown>>([["a", { other: 1 }]]);
    const inputs = resolveInputs("b", [edge("a", "b", "result", "in")], outputs);
    expect(inputs).toEqual({});
  });
});

describe("stringifyResolvedValue", () => {
  it("returns empty string for null / undefined", () => {
    expect(stringifyResolvedValue(undefined)).toBe("");
    expect(stringifyResolvedValue(null)).toBe("");
  });

  it("returns string passthrough", () => {
    expect(stringifyResolvedValue("hello")).toBe("hello");
  });

  it("stringifies primitives directly", () => {
    expect(stringifyResolvedValue(42)).toBe("42");
    expect(stringifyResolvedValue(true)).toBe("true");
  });

  it("JSON-stringifies objects with 2-space indent", () => {
    expect(stringifyResolvedValue({ a: 1 })).toBe('{\n  "a": 1\n}');
  });
});

describe("getReferencedOutput", () => {
  it("returns the referenced port's value", () => {
    const outputs = new Map<string, Record<string, unknown>>([["n1", { p: "v" }]]);
    expect(getReferencedOutput("n1", "p", outputs)).toBe("v");
  });

  it("throws when the upstream node is missing", () => {
    const outputs = new Map<string, Record<string, unknown>>();
    expect(() => getReferencedOutput("missing", "p", outputs)).toThrow(/不可用/);
  });

  it("throws when the port is missing on a present node", () => {
    const outputs = new Map<string, Record<string, unknown>>([["n1", { other: 1 }]]);
    expect(() => getReferencedOutput("n1", "p", outputs)).toThrow(/不可用/);
  });
});

describe("resolveTemplateValue", () => {
  it("returns non-string values unchanged", () => {
    expect(resolveTemplateValue(42, new Map())).toBe(42);
  });

  it("preserves original type for full-match references", () => {
    const outputs = new Map<string, Record<string, unknown>>([["a", { obj: { k: 1 } }]]);
    const result = resolveTemplateValue("{{a.obj}}", outputs);
    expect(result).toEqual({ k: 1 });
  });

  it("stringifies inline references inside surrounding text", () => {
    const outputs = new Map<string, Record<string, unknown>>([["a", { name: "alice" }]]);
    expect(resolveTemplateValue("hi {{a.name}}!", outputs)).toBe("hi alice!");
  });

  it("propagates the unresolvable error from inline replace", () => {
    const outputs = new Map<string, Record<string, unknown>>([["a", { name: "alice" }]]);
    expect(() => resolveTemplateValue("oops {{b.x}}", outputs)).toThrow(/不可用/);
  });
});

describe("resolveConfigString", () => {
  it("forces string output even for full-match references", () => {
    const outputs = new Map<string, Record<string, unknown>>([["a", { n: 7 }]]);
    expect(resolveConfigString("{{a.n}}", outputs)).toBe("7");
  });
});
