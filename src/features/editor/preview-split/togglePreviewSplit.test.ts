import { beforeEach, describe, expect, it } from "vitest";
import { getFileViewMode, useFilePreviewModeStore } from "../../../stores/filePreviewModeStore";
import { togglePreviewSplit } from "./togglePreviewSplit";

describe("togglePreviewSplit（Ctrl/⌘+K V）", () => {
  beforeEach(() => {
    useFilePreviewModeStore.setState({ defaultMode: "preview", modeByPath: {} });
  });

  it("源码 ↔ 并排来回切", () => {
    useFilePreviewModeStore.getState().setViewMode("/ws/a.html", "code");
    expect(togglePreviewSplit("/ws/a.html")).toBe(true);
    expect(getFileViewMode("/ws/a.html")).toBe("split");
    expect(togglePreviewSplit("/ws/a.html")).toBe(true);
    expect(getFileViewMode("/ws/a.html")).toBe("code");
  });

  it("Markdown / CSV 同样可切", () => {
    togglePreviewSplit("/ws/a.md");
    expect(getFileViewMode("/ws/a.md")).toBe("split");
    togglePreviewSplit("/ws/a.csv");
    expect(getFileViewMode("/ws/a.csv")).toBe("split");
  });

  it("不可预览的文件不响应", () => {
    expect(togglePreviewSplit("/ws/a.ts")).toBe(false);
    expect(useFilePreviewModeStore.getState().modeByPath).toEqual({});
  });
});
