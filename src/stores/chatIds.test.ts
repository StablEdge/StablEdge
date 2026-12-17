import { describe, expect, it, vi } from "vitest";
import { createChatScopedId } from "./chatIds";

describe("createChatScopedId", () => {
  it("keeps ids unique when Date.now is stable", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_714_000_000_000);
    vi.stubGlobal("crypto", { randomUUID: () => "fixed-random-uuid" });

    try {
      const first = createChatScopedId("stream");
      const second = createChatScopedId("stream");

      expect(first).not.toEqual(second);
      expect(first).toMatch(/^stream-/);
      expect(second).toMatch(/^stream-/);
    } finally {
      vi.unstubAllGlobals();
      now.mockRestore();
    }
  });
});
