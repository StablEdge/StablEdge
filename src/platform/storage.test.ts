import { describe, expect, it } from "vitest";
import { DYNAMIC_STORAGE_KEY, compositeFileSectionHeightStorageKey } from "./storage";

describe("storage key registry", () => {
  it("builds a stable workspace-scoped composite section key", () => {
    expect(compositeFileSectionHeightStorageKey("workspace-123")).toBe(
      `${DYNAMIC_STORAGE_KEY.COMPOSITE_FILE_SECTION_HEIGHT.prefix}.workspace-123`,
    );
  });

  it("rejects empty or structurally ambiguous dynamic parameters", () => {
    expect(() => compositeFileSectionHeightStorageKey("")).toThrow();
    expect(() => compositeFileSectionHeightStorageKey("workspace.other")).toThrow();
  });
});
