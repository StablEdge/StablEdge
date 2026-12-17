// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttachedFile } from "../../../components/Chat/chatInput";
import { objectUrlsOf, useAttachedFilesState } from "./useAttachedFilesState";

const BLOB_A = "blob:app://a";
const BLOB_B = "blob:app://b";
const DATA_URL = "data:image/png;base64,AAAA";

function file(id: string, thumbnailUrl?: string): AttachedFile {
  return { id, name: `${id}.png`, size: 1, path: "", ...(thumbnailUrl ? { thumbnailUrl } : {}) };
}

describe("useAttachedFilesState", () => {
  let revoke: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    revoke = vi.fn();
    vi.stubGlobal("URL", { ...URL, revokeObjectURL: revoke });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("only tracks object URLs, not data URLs or files without thumbnails", () => {
    expect([...objectUrlsOf([file("a", BLOB_A), file("b", DATA_URL), file("c")])]).toEqual([
      BLOB_A,
    ]);
  });

  it("revokes a thumbnail once its chip leaves the list", () => {
    const { result } = renderHook(() => useAttachedFilesState());
    act(() => result.current[1]([file("a", BLOB_A), file("b", BLOB_B)]));
    expect(revoke).not.toHaveBeenCalled();

    act(() => result.current[1]((prev) => prev.filter((f) => f.id !== "a")));
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith(BLOB_A);
  });

  it("keeps the URL when the entry is only updated in place (paste committed)", () => {
    const { result } = renderHook(() => useAttachedFilesState());
    act(() => result.current[1]([file("tmp", BLOB_A)]));
    act(() =>
      result.current[1]((prev) => prev.map((f) => ({ ...f, id: "saved", path: "D:/a.png" }))),
    );
    expect(revoke).not.toHaveBeenCalled();
  });

  it("revokes everything still attached when the composer unmounts", () => {
    const { result, unmount } = renderHook(() => useAttachedFilesState());
    act(() => result.current[1]([file("a", BLOB_A), file("b", BLOB_B), file("c", DATA_URL)]));
    unmount();
    expect(revoke.mock.calls.map(([url]) => url).sort()).toEqual([BLOB_A, BLOB_B]);
  });

  it("revokes all thumbnails when the list is cleared after sending", () => {
    const { result, unmount } = renderHook(() => useAttachedFilesState());
    act(() => result.current[1]([file("a", BLOB_A)]));
    act(() => result.current[1]([]));
    expect(revoke).toHaveBeenCalledWith(BLOB_A);
    revoke.mockClear();
    unmount();
    expect(revoke).not.toHaveBeenCalled();
  });
});
