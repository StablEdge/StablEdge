import { describe, expect, it } from "vitest";
import type { ChatModel } from "./modelCatalog";
import {
  modelOffersEffort,
  normalizeEffortByThread,
  resolveThreadEffort,
  threadEffortOverlay,
  withoutThreadEffort,
} from "./threadEffort";

const MODEL = "anthropic/opus";
const PLAIN = "plain/model";
const THREAD = "thread-new";
const models: ChatModel[] = [
  {
    key: MODEL,
    label: "Opus",
    displayName: "Opus",
    thinkingEfforts: [
      { id: "low", display_name: "低" },
      { id: "medium", display_name: "中", is_default: true },
      { id: "high", display_name: "高" },
    ],
  },
  { key: PLAIN, label: "Plain", displayName: "Plain" },
];

describe("resolveThreadEffort", () => {
  it("prefers the conversation's own effort over the global memory", () => {
    const state = {
      models,
      effortByModel: { [MODEL]: "low" },
      effortByThread: { [THREAD]: "high" },
    };
    expect(resolveThreadEffort(state, THREAD, MODEL)).toBe("high");
    expect(resolveThreadEffort(state, "thread-other", MODEL)).toBe("low");
  });

  it("falls back to the global memory when the remembered effort is not on the menu", () => {
    const state = {
      models,
      effortByModel: { [MODEL]: "low" },
      effortByThread: { [THREAD]: "ultra" },
    };
    expect(resolveThreadEffort(state, THREAD, MODEL)).toBe("low");
  });

  it("falls back to the server default when nothing valid is remembered", () => {
    const state = { models, effortByModel: {}, effortByThread: { [THREAD]: "ultra" } };
    expect(resolveThreadEffort(state, THREAD, MODEL)).toBe("medium");
  });

  it("returns null for a model without an effort menu", () => {
    const state = { models, effortByModel: {}, effortByThread: { [THREAD]: "high" } };
    expect(resolveThreadEffort(state, THREAD, PLAIN)).toBeNull();
  });

  it("treats a missing per-thread table as empty", () => {
    expect(resolveThreadEffort({ models, effortByModel: {} }, THREAD, MODEL)).toBe("medium");
  });
});

describe("threadEffort helpers", () => {
  it("checks the model's menu", () => {
    expect(modelOffersEffort(models, MODEL, "high")).toBe(true);
    expect(modelOffersEffort(models, PLAIN, "high")).toBe(false);
  });

  it("overlays the conversation's effort only when present", () => {
    const base = { [MODEL]: "low" };
    expect(threadEffortOverlay(base, MODEL, "high")).toEqual({ [MODEL]: "high" });
    expect(threadEffortOverlay(base, MODEL, undefined)).toBe(base);
  });

  it("removes a record and keeps identity when there is none", () => {
    const current = { [THREAD]: "high" };
    expect(withoutThreadEffort(current, THREAD)).toEqual({});
    expect(withoutThreadEffort(current, "thread-other")).toBe(current);
    expect(withoutThreadEffort(current, null)).toBe(current);
  });

  it("keeps only well-formed persisted records", () => {
    expect(normalizeEffortByThread({ [THREAD]: " high ", a: "", b: 1 })).toEqual({
      [THREAD]: "high",
    });
    expect(normalizeEffortByThread(null)).toEqual({});
  });
});
