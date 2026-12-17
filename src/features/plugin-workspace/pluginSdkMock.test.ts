import { afterEach, describe, expect, it, vi } from "vitest";
import { installMockPlugin } from "../../../plugin/sdk/mock";

describe("plugin SDK mock", () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "navigator");
  });

  function installBrowserGlobals() {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {},
    });
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { language: "en-US" },
    });
  }

  it("keeps blobs in memory and exposes granted permissions", async () => {
    installBrowserGlobals();
    const api = installMockPlugin({
      context: { granted_permissions: ["files.dialog"] },
    });

    const blob = await api.storage.blob.put(new Blob(["hello"], { type: "text/plain" }), {
      filename: "hello.txt",
    });

    expect(blob).toMatchObject({
      blob_id: expect.stringMatching(/^[0-9a-f]{32}$/),
      media_type: "text/plain",
      size_bytes: 5,
      filename: "hello.txt",
    });
    expect(await api.storage.blob.list()).toEqual([blob]);
    expect(await api.files.exportBlob(blob)).toEqual({
      cancelled: false,
      bytes_written: 5,
    });
    expect((await api.ready()).granted_permissions).toEqual(["files.dialog"]);

    await api.storage.blob.delete(blob.blob_id);
    expect(await api.storage.blob.list()).toEqual([]);
  });

  it("allows files callbacks to simulate cancellation and selection", async () => {
    installBrowserGlobals();
    const onFilesOpenFile = vi.fn().mockResolvedValue({ cancelled: true });
    const onFilesExportBlob = vi.fn().mockResolvedValue({ cancelled: true });
    const api = installMockPlugin({ onFilesOpenFile, onFilesExportBlob });
    const blob = await api.storage.blob.put(new Blob(["{}"], { type: "application/json" }));

    await expect(api.files.openFile({ extensions: ["json"], max_bytes: 1024 })).resolves.toEqual({
      cancelled: true,
    });
    await expect(
      api.files.exportBlob(blob.blob_id, { suggested_filename: "data.json" }),
    ).resolves.toEqual({ cancelled: true });
    expect(onFilesOpenFile).toHaveBeenCalledWith({ extensions: ["json"], max_bytes: 1024 });
    expect(onFilesExportBlob).toHaveBeenCalledWith(
      expect.objectContaining({ blob_id: blob.blob_id }),
      { suggested_filename: "data.json" },
    );
  });
});
