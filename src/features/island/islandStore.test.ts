import { beforeEach, describe, expect, it } from "vitest";
import { useIslandStore } from "./islandStore";

describe("islandStore form / layout", () => {
  beforeEach(() => {
    useIslandStore.setState({
      form: "workspace",
      layout: "orb",
      setupOpen: false,
      transitioning: false,
    });
  });

  it("starts as a workspace orb and records form / layout independently", () => {
    expect(useIslandStore.getState().form).toBe("workspace");
    expect(useIslandStore.getState().layout).toBe("orb");

    useIslandStore.getState().setForm("island");
    expect(useIslandStore.getState().form).toBe("island");
    expect(useIslandStore.getState().layout).toBe("orb");

    useIslandStore.getState().setLayout("capsule");
    expect(useIslandStore.getState().layout).toBe("capsule");
    expect(useIslandStore.getState().form).toBe("island");
  });

  it("tracks setup and transition flags without changing form", () => {
    useIslandStore.getState().setSetupOpen(true);
    useIslandStore.getState().setTransitioning(true);
    expect(useIslandStore.getState().setupOpen).toBe(true);
    expect(useIslandStore.getState().transitioning).toBe(true);
    expect(useIslandStore.getState().form).toBe("workspace");
  });
});
