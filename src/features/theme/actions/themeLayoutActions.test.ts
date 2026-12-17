import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThemeActiveState } from "../../../generated/commands";
import { captureLayoutSnapshot, layoutRevisionOf } from "../runtime/themeLayout";
import {
  answerLayoutChoice,
  registerLayoutPromptHost,
  useThemeLayoutPromptStore,
} from "../store/themeLayoutPromptStore";
import { useUserThemeStore } from "../store/userThemeStore";
import { decideLayoutRestore } from "./themeLayoutActions";

vi.mock("../../../platform/invoke", () => ({
  invokeCommand: vi.fn().mockResolvedValue(undefined),
  CommandError: { is: () => false },
}));

function setActive(layoutApplied: boolean, layoutRevisionAtApply: number | null): void {
  const active: ThemeActiveState = {
    themeId: "t1",
    history: [],
    revision: 3,
    layoutApplied,
    layoutRevisionAtApply,
    layoutBackup: null,
  };
  useUserThemeStore.setState({ payload: null, active });
}

let unregister: (() => void) | null = null;

afterEach(() => {
  unregister?.();
  unregister = null;
  useUserThemeStore.getState().clear();
});

describe("decideLayoutRestore", () => {
  it("leaves the layout alone when the theme did not apply one", async () => {
    setActive(false, 1);
    expect(await decideLayoutRestore("revert")).toBe("keep");
  });

  it("restores without asking on auto revert or when the layout is unchanged", async () => {
    setActive(true, 1);
    expect(await decideLayoutRestore("revert", true)).toBe("restore");
    setActive(true, layoutRevisionOf(captureLayoutSnapshot()));
    expect(await decideLayoutRestore("reset")).toBe("restore");
  });

  it("asks when the layout changed after applying; no host means restore", async () => {
    const changed = layoutRevisionOf(captureLayoutSnapshot()) + 1;
    setActive(true, changed);
    expect(await decideLayoutRestore("revert")).toBe("restore");

    unregister = registerLayoutPromptHost();
    const keep = decideLayoutRestore("revert");
    await Promise.resolve();
    expect(useThemeLayoutPromptStore.getState().pending?.kind).toBe("revert");
    answerLayoutChoice("keep");
    expect(await keep).toBe("keep");

    const cancelled = decideLayoutRestore("delete");
    await Promise.resolve();
    answerLayoutChoice(null);
    expect(await cancelled).toBeNull();
  });
});
