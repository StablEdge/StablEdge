import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSystemReminderStore } from "../../system-reminders";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import { copyMediaPath } from "./mediaActions";
import { pathItem } from "./mediaSource";

const originalWorkspace = useWorkspaceStore.getState();
const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  useSystemReminderStore.getState().reset();
  useWorkspaceStore.setState({
    state: { active_workspace: { uuid: "ws", path: "D:\\proj", kind: "local" } } as never,
  });
});

afterEach(() => {
  useSystemReminderStore.getState().reset();
  useWorkspaceStore.setState(originalWorkspace, true);
});

describe("copyMediaPath", () => {
  it("writes a usable absolute Windows path for a workspace-relative tool image", async () => {
    await expect(copyMediaPath(pathItem("screenshots/a.png", "image"))).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("D:\\proj\\screenshots\\a.png");
  });

  it("strips the verbatim prefix and normalizes separators", async () => {
    await copyMediaPath(pathItem("\\\\?\\C:/conv/out/shot.png", "image"));
    expect(writeText).toHaveBeenCalledWith("C:\\conv\\out\\shot.png");
  });

  it("calls writeText synchronously inside the click when no async lookup is needed", () => {
    void copyMediaPath(pathItem("D:/a.png", "image"));
    expect(writeText).toHaveBeenCalledWith("D:\\a.png");
  });

  it("shows the shared copied notice with the copied path", async () => {
    await copyMediaPath(pathItem("D:/a.png", "image"));
    const reminders = useSystemReminderStore.getState().reminders;
    expect(reminders).toHaveLength(1);
    expect(reminders[0]).toMatchObject({ tone: "info", message: "D:\\a.png" });
  });

  it("does nothing for items without a path", async () => {
    await expect(
      copyMediaPath({ kind: "image", name: "x", src: "data:image/png;base64,AA", sourceKey: "s" }),
    ).resolves.toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("copies the URL of a remote image that has no local path", async () => {
    const url = "https://example.com/pics/cat.png?size=2";
    await expect(
      copyMediaPath({ kind: "image", name: "cat.png", src: url, sourceKey: "s" }),
    ).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith(url);
  });

  it("does not treat the local asset protocol as a remote link", async () => {
    await expect(
      copyMediaPath({
        kind: "image",
        name: "a.png",
        src: "http://asset.localhost/D%3A%2Fa.png",
        sourceKey: "s",
      }),
    ).resolves.toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("reports failure without a success notice when the clipboard rejects", async () => {
    writeText.mockRejectedValueOnce(new Error("denied"));
    await expect(copyMediaPath(pathItem("D:/a.png", "image"))).resolves.toBe(false);
    expect(useSystemReminderStore.getState().reminders).toHaveLength(0);
  });
});
