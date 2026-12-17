import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_OPEN_WITH } from "../../features/open-with/openWithConstants";
import { emptyPrefs, serializeOpenWithPrefs } from "../../features/open-with/openWithPrefs";
import type { OpenWithPrefs } from "../../features/open-with/openWithTypes";

const invokeCmd = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../features/chat-peek/openFromChat", () => ({ openChatFile: vi.fn() }));

import { openImageLightbox } from "./imageLightboxStore";
import {
  currentMediaItem,
  useMediaViewerStore,
} from "../../features/media/viewer/mediaViewerStore";

function current() {
  return currentMediaItem(useMediaViewerStore.getState());
}

function setPrefs(patch: Partial<OpenWithPrefs>) {
  useUiPreferences.setState({
    values: { [PREF_KEY_OPEN_WITH]: serializeOpenWithPrefs({ ...emptyPrefs(), ...patch }) },
  });
}

beforeEach(() => {
  invokeCmd.mockClear();
  useUiPreferences.setState({ values: {} });
  useMediaViewerStore.getState().close();
});

describe("openImageLightbox (image entry)", () => {
  it("keeps the lightbox by default", () => {
    openImageLightbox({ path: "D:/a.png", name: "a.png" });
    expect(current()?.path).toBe("D:/a.png");
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("hands local images to the system app when images are set so", () => {
    setPrefs({ categories: { image: "system" } });
    openImageLightbox({ path: "D:/a.png", name: "a.png" });
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_OPEN_PATH, { path: "D:/a.png" });
    expect(current()).toBeNull();
  });

  it("still shows pasted images that only have a blob URL", () => {
    setPrefs({ categories: { image: "system" } });
    openImageLightbox({ src: "blob:x", name: "pasted" });
    expect(current()?.src).toBe("blob:x");
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("passes the generated image's caption through to the viewer item", () => {
    const caption = { prompt: "橘猫", model: "Seedream 4.0" };
    openImageLightbox({ path: "D:/gen.png", name: "gen.png", caption });
    expect(current()?.caption).toEqual(caption);
    useMediaViewerStore.getState().close();
    openImageLightbox({ path: "D:/a.png", name: "a.png" });
    expect(current()?.caption).toBeUndefined();
  });

  it("ignores requests with neither a path nor a source", () => {
    openImageLightbox({ name: "nothing" });
    expect(current()).toBeNull();
  });
});
