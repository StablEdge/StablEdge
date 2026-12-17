import { describe, expect, it } from "vitest";
import {
  CLOUD_HOST_ACTION,
  cloudDownloadPlan,
  planCloudOpen,
  type CloudOpenFile,
} from "./cloudOpen";
import { emptyPrefs } from "./openWithPrefs";
import type { OpenWithPrefs } from "./openWithTypes";

const SIZE = 1024;

function file(name: string, mime: string | null = null): CloudOpenFile {
  return { uuid: "u1", name, mime_type: mime, size_bytes: SIZE };
}

function prefs(patch: Partial<OpenWithPrefs> = {}): OpenWithPrefs {
  return { ...emptyPrefs("windows"), ...patch };
}

describe("planCloudOpen", () => {
  it("keeps the in-app preview for previewable files by default", () => {
    for (const name of ["a.md", "a.png", "a.pdf", "a.mp4", "a.txt"]) {
      expect(planCloudOpen(file(name), prefs()), name).toEqual({ kind: "preview" });
    }
    expect(planCloudOpen({ ...file("note"), object_kind: "doc" }, prefs())).toEqual({
      kind: "preview",
    });
  });

  it("downloads and opens with the system app what the preview cannot show (docx)", () => {
    expect(planCloudOpen(file("a.docx"), prefs())).toEqual({
      kind: "download",
      hostAction: CLOUD_HOST_ACTION.SYSTEM,
    });
  });

  it("follows the user's choice for previewable types too", () => {
    expect(planCloudOpen(file("a.pdf"), prefs({ exts: { pdf: "system" } }))).toEqual({
      kind: "download",
      hostAction: CLOUD_HOST_ACTION.SYSTEM,
    });
    expect(planCloudOpen(file("a.png"), prefs({ categories: { image: "handler:tok" } }))).toEqual({
      kind: "download",
      hostAction: "handler:tok",
    });
    expect(planCloudOpen(file("a.md"), prefs({ exts: { md: "app" } }))).toEqual({
      kind: "preview",
    });
  });

  it("downloads only and hands the local copy to external editors or the browser", () => {
    expect(planCloudOpen(file("a.xlsx"), prefs({ exts: { xlsx: "external:excel" } }))).toEqual({
      kind: "download",
      hostAction: CLOUD_HOST_ACTION.NONE,
      after: { kind: "external", editorId: "excel" },
    });
    expect(planCloudOpen(file("a.html"), prefs({ exts: { html: "browser" } }))).toEqual({
      kind: "download",
      hostAction: CLOUD_HOST_ACTION.NONE,
      after: { kind: "browser" },
    });
    expect(planCloudOpen(file("a.zip"), prefs())).toEqual({
      kind: "download",
      hostAction: CLOUD_HOST_ACTION.REVEAL,
    });
  });

  it("never downloads-and-opens scripts or executables", () => {
    for (const name of ["setup.exe", "run.bat", "x.ps1", "a.lnk"]) {
      expect(cloudDownloadPlan(file(name), prefs()), name).toBeNull();
      expect(planCloudOpen(file(name), prefs()), name).toEqual({ kind: "preview" });
    }
    // 存储里被改成 handler 的危险类设置也不生效。
    const forged = prefs({ exts: { bat: "handler:tok" } });
    expect(cloudDownloadPlan(file("run.bat"), forged)).toBeNull();
  });
});
