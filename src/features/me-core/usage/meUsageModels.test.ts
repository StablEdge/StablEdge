import { describe, expect, it } from "vitest";
import type { MeUsageGroup } from "./meUsageApi";
import {
  ME_USAGE_MEMORY_ROW_ID,
  isUnpricedOnly,
  usageModelLabel,
  usageModelLabels,
  usageModelsByDay,
  usageModelsTotal,
} from "./meUsageModels";

const group = (day: string, model: string, extra: Partial<MeUsageGroup>): MeUsageGroup => ({
  key: { day, model },
  calls: 1,
  errors: 0,
  unpriced_calls: 0,
  total_tokens: 0,
  amounts: [],
  ...extra,
});

describe("usageModelsByDay", () => {
  it("记忆整理那份对不上（比整份多、币种不同）时不拆，留在模型行里，不出负数", () => {
    const all = [
      group("2026-12-14", "a", {
        calls: 2,
        total_tokens: 100,
        amounts: [{ currency: "CNY", amount: "0.1" }],
      }),
      group("2026-12-14", "b", {
        calls: 3,
        total_tokens: 100,
        amounts: [{ currency: "CNY", amount: "0.1" }],
      }),
    ];
    const memory = [
      group("2026-12-14", "a", { calls: 3, total_tokens: 50 }),
      group("2026-12-14", "b", {
        calls: 1,
        total_tokens: 50,
        amounts: [{ currency: "USD", amount: "0.01" }],
      }),
    ];
    const day = usageModelsByDay(all, memory).get("2026-12-14") ?? [];
    expect(day.map((m) => m.modelId).sort()).toEqual(["a", "b"]);
    expect(day.find((m) => m.modelId === "a")).toMatchObject({ calls: 2, tokens: 100 });
    expect(day.find((m) => m.modelId === "b")).toMatchObject({
      calls: 3,
      amounts: [{ amount: "0.1" }],
    });
  });

  it("记忆整理从模型行里扣掉，每天单列一行；总数不变，全年也合成一行", () => {
    const all = [
      group("2026-12-14", "a", {
        calls: 5,
        total_tokens: 1000,
        output_tokens: 100,
        amounts: [{ currency: "CNY", amount: "0.50" }],
      }),
      group("2026-12-14", "b", {
        calls: 1,
        total_tokens: 300,
        amounts: [{ currency: "CNY", amount: "0.03" }],
      }),
      group("2026-12-13", "a", { calls: 1, total_tokens: 50 }),
    ];
    const memory = [
      group("2026-12-14", "a", {
        calls: 2,
        total_tokens: 400,
        output_tokens: 40,
        amounts: [{ currency: "CNY", amount: "0.2" }],
      }),
      group("2026-12-14", "b", {
        calls: 1,
        total_tokens: 300,
        amounts: [{ currency: "CNY", amount: "0.03" }],
      }),
      group("2026-12-13", "a", { calls: 1, total_tokens: 50 }),
    ];
    const byDay = usageModelsByDay(all, memory);
    const day = byDay.get("2026-12-14") ?? [];
    // b 全是记忆整理，扣完就不列了。
    expect(day.map((m) => m.modelId)).toEqual(["a", ME_USAGE_MEMORY_ROW_ID]);
    expect(day[0]).toMatchObject({
      calls: 3,
      tokens: 600,
      output: 60,
      amounts: [{ amount: "0.3" }],
    });
    expect(day[1]).toMatchObject({
      purpose: "memory_maintenance",
      calls: 3,
      tokens: 700,
      amounts: [{ currency: "CNY", amount: "0.23" }],
    });
    expect(byDay.get("2026-12-13")?.map((m) => m.modelId)).toEqual([ME_USAGE_MEMORY_ROW_ID]);
    const year = usageModelsTotal(byDay);
    expect(year.find((m) => m.purpose)).toMatchObject({ calls: 4, tokens: 750 });
    expect(usageModelLabels(year, { names: new Map(), loaded: true }, "记忆整理")).toContainEqual({
      name: "记忆整理",
      deleted: false,
      hint: null,
    });
  });

  it("groups by day and sorts by amount, then tokens, then calls", () => {
    const byDay = usageModelsByDay([
      group("2026-12-14", "a", { total_tokens: 100, calls: 1 }),
      group("2026-12-14", "b", { total_tokens: 900, calls: 2 }),
      group("2026-12-14", "c", { total_tokens: 100, calls: 5 }),
      group("2026-12-14", "paid", {
        total_tokens: 1,
        amounts: [{ currency: "CNY", amount: "0.01" }],
      }),
      group("2026-12-13", "a", { total_tokens: 5 }),
    ]);
    expect(byDay.get("2026-12-14")?.map((m) => m.modelId)).toEqual(["paid", "b", "c", "a"]);
    expect(byDay.get("2026-12-13")?.map((m) => m.modelId)).toEqual(["a"]);
  });

  it("keeps models whose calls all failed (shown as 失败 N), drops zero amounts", () => {
    const byDay = usageModelsByDay([
      group("2026-12-14", "failed", { calls: 2, errors: 2 }),
      group("2026-12-14", "empty", { calls: 0, errors: 0 }),
      group("2026-12-14", "ok", {
        calls: 3,
        errors: 1,
        amounts: [{ currency: "USD", amount: "0" }],
      }),
    ]);
    const list = byDay.get("2026-12-14") ?? [];
    expect(list.map((m) => m.modelId).sort()).toEqual(["failed", "ok"]);
    const ok = list.find((m) => m.modelId === "ok");
    expect(ok).toMatchObject({ calls: 2, errors: 1, amounts: [] });
    expect(list.find((m) => m.modelId === "failed")).toMatchObject({ calls: 0, errors: 2 });
  });

  it("marks a model unpriced only when it has no amount and unpriced calls", () => {
    const list =
      usageModelsByDay([
        group("d", "u", { unpriced_calls: 3, total_tokens: 9 }),
        group("d", "m", { unpriced_calls: 1, amounts: [{ currency: "CNY", amount: "0.5" }] }),
      ]).get("d") ?? [];
    const byId = new Map(list.map((model) => [model.modelId, model]));
    expect(isUnpricedOnly(byId.get("m")!)).toBe(false);
    expect(isUnpricedOnly(byId.get("u")!)).toBe(true);
  });
});

describe("usageModelsTotal", () => {
  it("adds one model across days and keeps the latest recorded name", () => {
    const byDay = usageModelsByDay([
      group("2026-12-01", "mm", {
        calls: 2,
        total_tokens: 1000,
        output_tokens: 100,
        cache_read_input_tokens: 400,
        cache_basis_tokens: 900,
        cache_reported_calls: 2,
        display_name: "MiniMax M2.5",
        amounts: [{ currency: "CNY", amount: "0.1" }],
      }),
      group("2026-12-10", "mm", {
        calls: 3,
        errors: 1,
        total_tokens: 500,
        output_tokens: 50,
        display_name: "MiniMax M2.7",
        amounts: [{ currency: "CNY", amount: "0.2" }],
      }),
      group("2026-12-10", "ds", { total_tokens: 10, amounts: [{ currency: "CNY", amount: "1" }] }),
    ]);
    const [first, second] = usageModelsTotal(byDay);
    expect(first.modelId).toBe("ds");
    expect(second).toMatchObject({
      modelId: "mm",
      recordedName: "MiniMax M2.7",
      calls: 4,
      errors: 1,
      tokens: 1500,
      input: 1350,
      output: 150,
      cacheRead: 400,
      cacheBasis: 900,
      cacheReportedCalls: 2,
      amounts: [{ currency: "CNY", amount: "0.3" }],
    });
  });
});

describe("usageModelLabel", () => {
  const names = new Map([["live", "DeepSeek V4 Pro"]]);

  it("prefers the configured name, then the recorded one, then the id", () => {
    const state = { names, loaded: true };
    expect(usageModelLabel({ modelId: "live", recordedName: "old" }, state)).toEqual({
      name: "DeepSeek V4 Pro",
      deleted: false,
      hint: null,
    });
    expect(usageModelLabel({ modelId: "gone", recordedName: "MiniMax M2.7" }, state)).toEqual({
      name: "MiniMax M2.7",
      deleted: true,
      hint: null,
    });
    expect(usageModelLabel({ modelId: "gone", recordedName: null }, state).name).toBe("gone");
  });

  it("makes a recorded API name readable, keeps a recorded display name", () => {
    const state = { names, loaded: true };
    const label = (recordedName: string) =>
      usageModelLabel({ modelId: "relay-claude-fable", recordedName }, state).name;
    expect(label("claude-fable-5-2")).toBe("Claude Fable 5.2");
    expect(label("MiniMax M2.7")).toBe("MiniMax M2.7");
  });

  it("does not mark anything deleted before the catalog has loaded", () => {
    const state = { names: new Map<string, string>(), loaded: false };
    expect(usageModelLabel({ modelId: "x", recordedName: null }, state).deleted).toBe(false);
  });
});

describe("usageModelLabels", () => {
  it("adds the provider name only to rows whose names collide", () => {
    const state = {
      names: new Map([
        ["claude-fable-5-2", "Claude Fable 5.2"],
        ["relay-claude-fable", "Claude Fable 5.2"],
        ["kimi-k3", "Kimi K3"],
      ]),
      providers: new Map([
        ["claude-fable-5-2", "Anthropic"],
        ["relay-claude-fable", "Claude 中转"],
      ]),
      loaded: true,
    };
    const rows = ["claude-fable-5-2", "relay-claude-fable", "kimi-k3", "gone"].map((modelId) => ({
      modelId,
      recordedName: modelId === "gone" ? "Claude Fable 5.2" : null,
    }));
    expect(usageModelLabels(rows, state).map((label) => label.hint)).toEqual([
      "Anthropic",
      "Claude 中转",
      null,
      "gone",
    ]);
  });
});
