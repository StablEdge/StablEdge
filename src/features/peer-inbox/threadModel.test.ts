// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "../../stores/chatStore";
import { useModelStore } from "../../stores/modelStore";
import { adoptThreadModel, availableModelKey } from "./threadModel";

const warn = vi.hoisted(() => vi.fn());
vi.mock("../../platform/log", () => ({
  logger: { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn(() => Promise.resolve([])) }));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
  listenHostEventInWindow: vi.fn(() => Promise.resolve(() => undefined)),
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));

const THREAD = "thread-new";

function seed(msgCount = 0): void {
  useChatStore.setState({
    threads: [{ id: THREAD, title: "新对话", createdAt: 1, updatedAt: 1, msgCount }],
  });
  useModelStore.setState({
    selectedModelKey: "default-model",
    modelByThread: { [THREAD]: "window-model" },
    models: [
      { key: "window-model", label: "Window", displayName: "Window" },
      { key: "picked-model", label: "Picked", displayName: "Picked" },
    ],
  });
}

beforeEach(() => {
  warn.mockClear();
  seed();
});

describe("availableModelKey", () => {
  it("returns the trimmed key only when this window offers it", () => {
    expect(availableModelKey(" picked-model ")).toBe("picked-model");
    expect(availableModelKey("retired-model")).toBeNull();
    expect(availableModelKey("")).toBeNull();
    expect(availableModelKey(null)).toBeNull();
  });
});

describe("adoptThreadModel", () => {
  it("adopts the remembered model for a conversation that has not run yet", () => {
    expect(adoptThreadModel(THREAD, "picked-model")).toBe(true);

    const models = useModelStore.getState();
    expect(models.modelByThread[THREAD]).toBe("picked-model");
    // 后台认领不改用户的默认选择。
    expect(models.selectedModelKey).toBe("default-model");
  });

  it("keeps the window's choice and warns when the model is not offered here", () => {
    expect(adoptThreadModel(THREAD, "retired-model")).toBe(false);

    expect(useModelStore.getState().modelByThread[THREAD]).toBe("window-model");
    expect(warn).toHaveBeenCalledOnce();
  });

  it("does not override a conversation that has already run", () => {
    seed(2);

    expect(adoptThreadModel(THREAD, "picked-model")).toBe(false);
    expect(useModelStore.getState().modelByThread[THREAD]).toBe("window-model");
    expect(warn).not.toHaveBeenCalled();
  });

  it("does nothing without a remembered model", () => {
    expect(adoptThreadModel(THREAD, null)).toBe(false);
    expect(useModelStore.getState().modelByThread[THREAD]).toBe("window-model");
  });
});
