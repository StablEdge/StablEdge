import { afterEach, describe, expect, it } from "vitest";
import { useModelStore } from "../modelStore";
import { getRequestContextWindow } from "./sendActions";

const originalModels = useModelStore.getState().models;

afterEach(() => {
  useModelStore.setState({ models: originalModels });
});

describe("getRequestContextWindow", () => {
  it("uses the model about to be requested instead of previous thread usage", () => {
    useModelStore.setState({
      models: [
        { key: "small", label: "Small", displayName: "Small", contextWindowTokens: 128_000 },
        { key: "large", label: "Large", displayName: "Large", contextWindowTokens: 1_000_000 },
      ],
    });
    expect(getRequestContextWindow("large")).toBe(1_000_000);
    expect(getRequestContextWindow("")).toBe(128_000);
  });
});
