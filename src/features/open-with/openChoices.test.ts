import { describe, expect, it } from "vitest";
import {
  allowedKindsForExt,
  canOpenInApp,
  choiceKind,
  defaultChoiceForExt,
  effectiveChoiceForExt,
  isChoiceAllowedForCategory,
  isChoiceAllowedForExt,
} from "./openChoices";
import { emptyPrefs } from "./openWithPrefs";
import type { OpenWithPrefs } from "./openWithTypes";

function prefs(patch: Partial<OpenWithPrefs>): OpenWithPrefs {
  return { ...emptyPrefs("windows"), ...patch };
}

describe("choiceKind", () => {
  it("recognises plain and prefixed choices, rejects empty ids and unknown values", () => {
    expect(choiceKind("app")).toBe("app");
    expect(choiceKind("external:word")).toBe("external");
    expect(choiceKind("handler:tok")).toBe("handler");
    expect(choiceKind("external:")).toBeNull();
    expect(choiceKind("handler:")).toBeNull();
    expect(choiceKind("inherit")).toBeNull();
    expect(choiceKind("run")).toBeNull();
  });
});

describe("allowed choices", () => {
  it("never offers system / handler for dangerous extensions", () => {
    for (const ext of ["exe", "bat", "ps1", "js", "py", "sh"]) {
      const kinds = allowedKindsForExt(ext);
      expect(kinds, ext).not.toContain("system");
      expect(kinds, ext).not.toContain("handler");
      expect(isChoiceAllowedForExt(ext, "system"), ext).toBe(false);
    }
    expect(allowedKindsForExt("exe")).toEqual(["reveal"]);
  });

  it("keeps system for ordinary documents and browser only for web pages", () => {
    expect(isChoiceAllowedForExt("docx", "system")).toBe(true);
    expect(isChoiceAllowedForExt("html", "browser")).toBe(true);
    expect(isChoiceAllowedForExt("docx", "browser")).toBe(false);
    expect(isChoiceAllowedForCategory("image", "external:word")).toBe(false);
    expect(isChoiceAllowedForCategory("office", "external:word")).toBe(true);
  });
});

describe("effective choice", () => {
  it("falls back to category defaults", () => {
    expect(defaultChoiceForExt("docx")).toBe("app");
    expect(defaultChoiceForExt("doc")).toBe("system");
    expect(defaultChoiceForExt("zip")).toBe("reveal");
    expect(defaultChoiceForExt("exe")).toBe("reveal");
    // 未登记的扩展名按文本处理（应用内能以文本查看）。
    expect(defaultChoiceForExt("unknownext")).toBe("app");
  });

  it("resolves extension rule > category > default", () => {
    const p = prefs({ categories: { office: "system" }, exts: { xlsx: "external:excel" } });
    expect(effectiveChoiceForExt("xlsx", p)).toBe("external:excel");
    expect(effectiveChoiceForExt("docx", p)).toBe("system");
    expect(effectiveChoiceForExt("md", p)).toBe("app");
  });

  it("treats inherit as following the category", () => {
    const p = prefs({ categories: { office: "system" }, exts: { docx: "inherit" } });
    expect(effectiveChoiceForExt("docx", p)).toBe("system");
  });

  it("skips tampered values that are not allowed for the extension", () => {
    // 有人手改偏好把 exe / js 设成系统打开：必须忽略，落回安全默认。
    const p = prefs({
      categories: { text: "system", executable: "system" as never },
      exts: { exe: "system", bat: "handler:tok" },
    });
    expect(effectiveChoiceForExt("exe", p)).toBe("reveal");
    expect(effectiveChoiceForExt("bat", p)).toBe("app");
    expect(effectiveChoiceForExt("js", p)).toBe("app");
    expect(effectiveChoiceForExt("txt", p)).toBe("system");
  });
});

describe("canOpenInApp", () => {
  it("is false for types the app can only show an unsupported page for", () => {
    expect(canOpenInApp("D:/a/b.docx")).toBe(true);
    expect(canOpenInApp("D:/a/b.tif")).toBe(false);
    expect(canOpenInApp("D:/a/b.zip")).toBe(false);
  });

  it("is false for plugin packages in any letter case (they go to install review)", () => {
    expect(canOpenInApp("D:/out/writer.seplugin")).toBe(false);
    expect(canOpenInApp("D:\\out\\Writer.SEPLUGIN")).toBe(false);
    expect(canOpenInApp("/home/u/a.SePlugin")).toBe(false);
    // 只看最后一段的后缀：目录名或别的后缀不受影响。
    expect(canOpenInApp("D:/a.seplugin/readme.md")).toBe(true);
    expect(canOpenInApp("D:/out/writer.seplugin.txt")).toBe(true);
  });
});
