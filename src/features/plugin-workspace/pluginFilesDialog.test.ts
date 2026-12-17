import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  normalizeOpenExtensions,
  runPluginFilesExportBlob,
  runPluginFilesOpenFile,
  sanitizeSuggestedFilename,
  validateBlobId,
} from "./pluginFilesDialog";

const { pickFilePath, pickSaveFilePath, exportBlob, openFile } = vi.hoisted(() => ({
  pickFilePath: vi.fn(),
  pickSaveFilePath: vi.fn(),
  exportBlob: vi.fn(),
  openFile: vi.fn(),
}));

vi.mock("../../platform/dialog", () => ({ pickFilePath, pickSaveFilePath }));
vi.mock("../../platform/pluginWorkspace", () => ({
  exportPluginWorkspaceBlobToPath: exportBlob,
  openPluginWorkspaceFileFromPath: openFile,
}));

const labels = {
  exportTitle: "Export plugin file",
  openTitle: "Open file",
  allowedFilesFilter: "Allowed files",
};

describe("pluginFilesDialog helpers", () => {
  beforeEach(() => vi.clearAllMocks());

  it("sanitizes suggested filenames", () => {
    expect(sanitizeSuggestedFilename("../a/b.json")).toBeNull();
    expect(sanitizeSuggestedFilename("poster.json")).toBe("poster.json");
    expect(sanitizeSuggestedFilename("a/b.json")).toBeNull();
    expect(sanitizeSuggestedFilename("a".repeat(256))).toBeNull();
    expect(sanitizeSuggestedFilename("..")).toBeNull();
    expect(sanitizeSuggestedFilename("")).toBeNull();
  });

  it("filters open extensions to host allowlist", () => {
    expect(normalizeOpenExtensions(["JSON", ".png", "exe", "jpg"])).toEqual(["json", "png", "jpg"]);
    expect(normalizeOpenExtensions(["pdf", "zip", "gz", "gzip"])).toEqual([
      "pdf",
      "zip",
      "gz",
      "gzip",
    ]);
    expect(normalizeOpenExtensions([])).toEqual([]);
    expect(normalizeOpenExtensions(null)).toEqual([]);
  });

  it("requires a lowercase 32-character hexadecimal blob id", () => {
    expect(validateBlobId("0123456789abcdef0123456789abcdef")).toHaveLength(32);
    expect(() => validateBlobId("A".repeat(32))).toThrow(/lowercase hexadecimal/);
    expect(() => validateBlobId("abc")).toThrow(/32/);
  });

  it("returns cancellation without invoking host file commands", async () => {
    pickSaveFilePath.mockResolvedValue(null);
    pickFilePath.mockResolvedValue(null);

    await expect(
      runPluginFilesExportBlob("instance", "0123456789abcdef0123456789abcdef", "data.json", labels),
    ).resolves.toEqual({ cancelled: true });
    await expect(
      runPluginFilesOpenFile("instance", ["json"], 1024, undefined, labels),
    ).resolves.toEqual({ cancelled: true });
    expect(exportBlob).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
    expect(pickSaveFilePath).toHaveBeenCalledWith({
      title: labels.exportTitle,
      defaultPath: "data.json",
    });
    expect(pickFilePath).toHaveBeenCalledWith({
      title: labels.openTitle,
      filters: [{ name: labels.allowedFilesFilter, extensions: ["json"] }],
    });
  });

  it("rejects malformed open-file parameters before showing a dialog", async () => {
    await expect(
      runPluginFilesOpenFile("instance", ["JSON"], 1024, undefined, labels),
    ).rejects.toMatchObject({ code: "PLUGIN_WORKSPACE_INVALID_REQUEST" });
    await expect(
      runPluginFilesOpenFile("instance", ["json"], 64 * 1024 * 1024 + 1, undefined, labels),
    ).rejects.toMatchObject({ code: "PLUGIN_WORKSPACE_INVALID_REQUEST" });
    await expect(
      runPluginFilesOpenFile("instance", ["json"], 1024, "x".repeat(121), labels),
    ).rejects.toMatchObject({ code: "PLUGIN_WORKSPACE_INVALID_REQUEST" });
    expect(pickFilePath).not.toHaveBeenCalled();
  });

  it("rejects malformed export parameters before showing a dialog", async () => {
    await expect(
      runPluginFilesExportBlob("instance", "0123456789abcdef0123456789abcdef", 42, labels),
    ).rejects.toMatchObject({ code: "PLUGIN_WORKSPACE_INVALID_REQUEST" });
    expect(pickSaveFilePath).not.toHaveBeenCalled();
  });
});
