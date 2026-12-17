import { beforeEach, describe, expect, it } from "vitest";
import { useFilePreviewModeStore } from "./filePreviewModeStore";

const previewing = (path: string) => {
  const s = useFilePreviewModeStore.getState();
  const key = path.replace(/\\/g, "/").toLocaleLowerCase();
  return (s.modeByPath[key] ?? s.defaultMode) === "preview";
};

describe("filePreviewModeStore", () => {
  beforeEach(() => {
    useFilePreviewModeStore.setState({ defaultMode: "preview", modeByPath: {} });
  });

  it("only remembers files that differ from the default", () => {
    const { setPreviewing } = useFilePreviewModeStore.getState();
    setPreviewing("D:\\a\\Page.html", false);
    expect(previewing("d:/a/page.html")).toBe(false);
    setPreviewing("D:\\a\\Page.html", true);
    expect(useFilePreviewModeStore.getState().modeByPath).toEqual({});
  });

  it("changing the default clears per-file choices", () => {
    const { setPreviewing, setDefaultMode } = useFilePreviewModeStore.getState();
    setPreviewing("/x/a.md", false);
    setDefaultMode("code");
    expect(useFilePreviewModeStore.getState().modeByPath).toEqual({});
    expect(previewing("/x/b.md")).toBe(false);
    setPreviewing("/x/b.md", true);
    expect(previewing("/x/b.md")).toBe(true);
  });
});
