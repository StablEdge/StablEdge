import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import {
  requestAbilityFocus,
  useAbilityFocusRequestStore,
} from "../../stores/abilityFocusRequestStore";
import { useAbilityHighlightStore } from "../../stores/abilityHighlightStore";
import { useAbilityFocusRequest } from "./useAbilityFocusRequest";

const SKILL: SkillInfo = {
  name: "pdf-tools",
  description: "",
  version: "1",
  enabled: true,
  is_builtin: false,
  source_path: "",
  installed_at: 0,
  last_used_at: null,
  use_count: 0,
};

beforeEach(() => {
  useAbilityFocusRequestStore.getState().clearRequest();
  useAbilityHighlightStore.getState().reset();
});

describe("useAbilityFocusRequest", () => {
  it("waits for the skill list, then opens the skill and highlights it", () => {
    const onFocus = vi.fn();
    requestAbilityFocus("skill", "pdf-tools");
    const { rerender } = renderHook(
      ({ loaded }: { loaded: boolean }) =>
        useAbilityFocusRequest({ skills: loaded ? [SKILL] : [], skillsLoaded: loaded, onFocus }),
      { initialProps: { loaded: false } },
    );
    expect(onFocus).not.toHaveBeenCalled();

    rerender({ loaded: true });
    expect(onFocus).toHaveBeenCalledWith("skills", SKILL);
    expect(useAbilityHighlightStore.getState().keys).toContain("skill:pdf-tools");
    expect(useAbilityFocusRequestStore.getState().request).toBeNull();
  });

  it("focuses plugins right away without waiting for skills", () => {
    const onFocus = vi.fn();
    requestAbilityFocus("plugin", "com.acme.pc");
    renderHook(() => useAbilityFocusRequest({ skills: [], skillsLoaded: false, onFocus }));
    expect(onFocus).toHaveBeenCalledWith("plugins", null);
    expect(useAbilityHighlightStore.getState().keys).toContain("plugin:com.acme.pc");
  });
});
