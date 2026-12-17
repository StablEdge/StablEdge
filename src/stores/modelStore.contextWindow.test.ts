import { describe, expect, it } from "vitest";
import {
  AGENT_SLOTS,
  assignmentsToWire,
  extractAssignmentsPayload,
  getRingContextWindow,
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  resolveModelEffort,
  migrateModelStorePersistedState,
  MODEL_STORE_PERSIST_MIGRATION,
  MODEL_STORE_PERSIST_VERSION,
  type ChatModel,
} from "./modelStore";

const m = (key: string, contextWindowTokens?: number): ChatModel => ({
  key,
  label: key,
  displayName: key,
  contextWindowTokens,
});

const MODELS: ChatModel[] = [m("big", 1_000_000), m("mid", 200_000), m("small", 128_000)];

describe("getRingContextWindow", () => {
  it("uses the selected model's window when a specific model is chosen", () => {
    expect(getRingContextWindow(MODELS, "big")).toBe(1_000_000);
    expect(getRingContextWindow(MODELS, "small")).toBe(128_000);
  });

  it("uses the minimum window across real models when unselected", () => {
    expect(getRingContextWindow(MODELS, "")).toBe(128_000);
  });

  it("falls back to min when selected model has no window", () => {
    expect(getRingContextWindow(MODELS, "unknown")).toBe(128_000);
  });

  it("falls back to default when no model windows are known", () => {
    expect(getRingContextWindow([m("x")], "")).toBe(DEFAULT_CONTEXT_WINDOW_TOKENS);
  });
});

describe("extractAssignmentsPayload", () => {
  it("reads sidecar envelope data", () => {
    expect(
      extractAssignmentsPayload({
        success: true,
        data: { agent: "claude", planner: "auto", ignored: "x" },
      }),
    ).toEqual({ agent: "claude", planner: "" });
  });

  it("also accepts raw assignment objects", () => {
    expect(
      extractAssignmentsPayload({
        agent: "gpt",
        critic: "deepseek",
        data: null,
      }),
    ).toEqual({ agent: "gpt", critic: "deepseek" });
  });

  it("drops slots without a wired consumer", () => {
    expect(extractAssignmentsPayload({ agent: "gpt", executor: "deepseek" })).toEqual({
      agent: "gpt",
    });
  });

  it("reads the subagent and vision slots", () => {
    // 这两个槽是后加的；漏进 AGENT_SLOTS 时 sidecar 回读会被静默丢掉，
    // 表现为「设置页配完刷新就没了」。
    expect(extractAssignmentsPayload({ data: { subagent: "cheap", vision: "v/pro" } })).toEqual({
      subagent: "cheap",
      vision: "v/pro",
    });
  });

  it("covers every declared slot", () => {
    const payload = Object.fromEntries(AGENT_SLOTS.map((slot) => [slot, `m/${slot}`]));
    expect(extractAssignmentsPayload({ data: payload })).toEqual(payload);
  });

  it("maps explicit null to an unconfigured local slot", () => {
    expect(extractAssignmentsPayload({ data: { agent: null, planner: " qwen " } })).toEqual({
      agent: "",
      planner: "qwen",
    });
  });
});

describe("assignment wire payload", () => {
  it("uses null for unconfigured slots and never emits empty or auto values", () => {
    const assignments = Object.fromEntries(AGENT_SLOTS.map((slot) => [slot, ""])) as Record<
      (typeof AGENT_SLOTS)[number],
      string
    >;
    assignments.agent = " claude ";
    assignments.planner = "AUTO";

    expect(assignmentsToWire(assignments)).toEqual({
      agent: "claude",
      planner: null,
      critic: null,
      subagent_fast: null,
      subagent: null,
      subagent_deep: null,
      vision: null,
    });
  });
});

describe("model store persistence migration", () => {
  it("configures v4 to migrate legacy v1 auto selections and assignments", async () => {
    expect(MODEL_STORE_PERSIST_VERSION).toBe(4);
    expect(MODEL_STORE_PERSIST_MIGRATION.version).toBe(4);
    expect(MODEL_STORE_PERSIST_MIGRATION.migrate).toBe(migrateModelStorePersistedState);

    await expect(
      Promise.resolve(
        MODEL_STORE_PERSIST_MIGRATION.migrate(
          {
            selectedModelKey: " Auto ",
            assignments: {
              agent: "auto",
              planner: " claude ",
              critic: "AUTO",
              subagent: "",
              vision: "qwen",
            },
          },
          1,
        ),
      ),
    ).resolves.toMatchObject({
      selectedModelKey: "",
      modelByThread: {},
      thinkingByThread: {},
      assignments: {
        agent: "",
        planner: "claude",
        critic: "",
        subagent: "",
        vision: "qwen",
      },
    });
  });

  it("normalizes per-thread records from a v2 snapshot", async () => {
    await expect(
      Promise.resolve(
        MODEL_STORE_PERSIST_MIGRATION.migrate(
          {
            selectedModelKey: "qwen",
            modelByThread: { "thread-a": " claude ", "thread-b": "auto", "thread-c": 3 },
            thinkingByThread: { "thread-a": false, "thread-b": "yes" },
          },
          2,
        ),
      ),
    ).resolves.toMatchObject({
      selectedModelKey: "qwen",
      modelByThread: { "thread-a": "claude" },
      thinkingByThread: { "thread-a": false },
    });
  });

  it("adds an empty fallback chain to a v3 snapshot", async () => {
    await expect(
      Promise.resolve(MODEL_STORE_PERSIST_MIGRATION.migrate({ selectedModelKey: "qwen" }, 3)),
    ).resolves.toMatchObject({ fallbackModels: [] });
  });

  it("normalizes a persisted fallback chain", async () => {
    await expect(
      Promise.resolve(
        MODEL_STORE_PERSIST_MIGRATION.migrate(
          { fallbackModels: [" a ", "auto", "a", "", 3, "b"] },
          4,
        ),
      ),
    ).resolves.toMatchObject({ fallbackModels: ["a", "b"] });
  });
});

describe("resolveModelEffort", () => {
  const model: ChatModel = {
    ...m("qwen"),
    defaultThinkingEffortId: "medium",
    thinkingEfforts: [
      { id: "low", display_name: "低", is_default: false },
      { id: "medium", display_name: "中", is_default: true },
      { id: "high", display_name: "高", is_default: false },
    ],
  };

  it("uses the server default when the user has no saved effort", () => {
    expect(resolveModelEffort([model], "qwen", {})).toBe("medium");
  });

  it("keeps an explicit valid effort ahead of the default", () => {
    expect(resolveModelEffort([model], "qwen", { qwen: "high" })).toBe("high");
  });

  it("falls back to is_default when no top-level default is present", () => {
    expect(resolveModelEffort([{ ...model, defaultThinkingEffortId: undefined }], "qwen", {})).toBe(
      "medium",
    );
  });
});
