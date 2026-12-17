import { beforeEach, describe, expect, it } from "vitest";
import { PERSIST_KEY } from "../platform/storage";
import {
  mergeModelNames,
  rememberedModelName,
  useModelNameMemoryStore,
} from "./modelNameMemoryStore";

beforeEach(() => {
  useModelNameMemoryStore.setState({ names: {} });
});

describe("mergeModelNames", () => {
  it("moves re-listed models to the end and caps from the oldest", () => {
    const merged = mergeModelNames(
      { a: "A", b: "B", c: "C" },
      [
        { key: "a", displayName: "A2" },
        { key: "d", displayName: "D" },
      ],
      3,
    );
    expect(Object.entries(merged)).toEqual([
      ["c", "C"],
      ["a", "A2"],
      ["d", "D"],
    ]);
  });

  it("skips entries without key or name", () => {
    expect(
      mergeModelNames({}, [
        { key: "", displayName: "X" },
        { key: "y", displayName: "" },
      ]),
    ).toEqual({});
  });
});

describe("useModelNameMemoryStore", () => {
  it("remembers names across catalog refreshes and persists only names", () => {
    useModelNameMemoryStore.getState().remember([{ key: "a", displayName: "Model A" }]);
    useModelNameMemoryStore.getState().remember([{ key: "b", displayName: "Model B" }]);
    expect(rememberedModelName("a")).toBe("Model A");
    expect(rememberedModelName("missing")).toBe("");
    const options = useModelNameMemoryStore.persist.getOptions();
    expect(options.name).toBe(PERSIST_KEY.MODEL_NAME_MEMORY_V1);
    expect(options.partialize?.(useModelNameMemoryStore.getState())).toEqual({
      names: { a: "Model A", b: "Model B" },
    });
  });

  it("ignores an empty catalog", () => {
    useModelNameMemoryStore.setState({ names: { a: "A" } });
    useModelNameMemoryStore.getState().remember([]);
    expect(useModelNameMemoryStore.getState().names).toEqual({ a: "A" });
  });
});
