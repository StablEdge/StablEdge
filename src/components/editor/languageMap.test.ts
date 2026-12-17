import { describe, expect, it } from "vitest";
import { languageForPath, DEFAULT_LANGUAGE } from "./languageMap";

describe("languageForPath", () => {
  it("maps common code extensions to monaco language ids", () => {
    expect(languageForPath("a/b/main.ts")).toBe("typescript");
    expect(languageForPath("comp.tsx")).toBe("typescript");
    expect(languageForPath("script.py")).toBe("python");
    expect(languageForPath("lib.rs")).toBe("rust");
    expect(languageForPath("data.json")).toBe("json");
    expect(languageForPath("notes.md")).toBe("markdown");
  });

  it("is case-insensitive on extension", () => {
    expect(languageForPath("README.MD")).toBe("markdown");
    expect(languageForPath("Main.PY")).toBe("python");
  });

  it("handles Windows backslash paths", () => {
    expect(languageForPath("C:\\proj\\src\\index.ts")).toBe("typescript");
  });

  it("recognizes special filenames without extension", () => {
    expect(languageForPath("project/Dockerfile")).toBe("dockerfile");
    expect(languageForPath("Makefile")).toBe("makefile");
  });

  it("falls back to plaintext for unknown / extensionless files", () => {
    expect(languageForPath("data.unknownext")).toBe(DEFAULT_LANGUAGE);
    expect(languageForPath("LICENSE")).toBe(DEFAULT_LANGUAGE);
  });
});
