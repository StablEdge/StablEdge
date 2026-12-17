import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  MODEL_IMAGE_CONVERTIBLE_MEDIA_TYPES,
  MODEL_IMAGE_MEDIA_TYPES,
  imageExtOfMediaType,
  imageMediaTypeOfName,
  isModelImageInputMediaType,
  normalizeMediaType,
} from "./modelImageMedia";
import { isImageFile } from "./fileKindUtils";

const PY_CONSTANTS = "python/app/api/agent/image_media_constants.py";
const RS_MANIFEST = "src-tauri/src/commands/file_manager/manifest.rs";

function quotedIn(source: string): string[] {
  return [...source.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

function pythonFrozenset(name: string): string[] {
  const source = readFileSync(resolve(PY_CONSTANTS), "utf8");
  const match = source.match(new RegExp(`^${name}[^=]*= frozenset\\(\\{([^}]*)\\}\\)`, "m"));
  if (!match) throw new Error(`${name} not found in ${PY_CONSTANTS}`);
  return quotedIn(match[1]).sort();
}

function rustConstList(name: string): string[] {
  const source = readFileSync(resolve(RS_MANIFEST), "utf8");
  const match = source.match(new RegExp(`const ${name}: &\\[&str\\] =\\s*&\\[([\\s\\S]*?)\\];`));
  if (!match) throw new Error(`${name} not found in ${RS_MANIFEST}`);
  return quotedIn(match[1]).sort();
}

describe("model image whitelist stays identical across Python / TS / Rust", () => {
  it("MODEL_IMAGE_MEDIA_TYPES", () => {
    const ts = [...MODEL_IMAGE_MEDIA_TYPES].sort();
    expect(ts).toEqual(["image/gif", "image/jpeg", "image/png", "image/webp"]);
    expect(pythonFrozenset("MODEL_IMAGE_MEDIA_TYPES")).toEqual(ts);
    expect(rustConstList("MODEL_IMAGE_MEDIA_TYPES")).toEqual(ts);
  });

  it("MODEL_IMAGE_CONVERTIBLE_MEDIA_TYPES (TS / Rust)", () => {
    expect(rustConstList("MODEL_IMAGE_CONVERTIBLE_MEDIA_TYPES")).toEqual(
      [...MODEL_IMAGE_CONVERTIBLE_MEDIA_TYPES].sort(),
    );
  });
});

describe("media type helpers", () => {
  it("normalizes params, case and aliases", () => {
    expect(normalizeMediaType("IMAGE/PNG; charset=utf-8")).toBe("image/png");
    expect(normalizeMediaType(" image/JPG ")).toBe("image/jpeg");
    expect(normalizeMediaType(undefined)).toBe("");
  });

  it("only whitelisted / convertible clipboard MIME enters the image channel", () => {
    for (const type of ["image/png", "IMAGE/JPEG", "image/webp;charset=binary", "image/bmp"]) {
      expect(isModelImageInputMediaType(type)).toBe(true);
    }
    const rejected = [
      "image/svg+xml",
      "image/svg+xml;charset=utf-8",
      "IMAGE/SVG+XML",
      "text/plain",
    ];
    for (const type of [...rejected, ""]) {
      expect(isModelImageInputMediaType(type)).toBe(false);
    }
  });

  it("maps clipboard MIME to a pasted-file extension", () => {
    expect(imageExtOfMediaType("image/jpeg")).toBe("jpg");
    expect(imageExtOfMediaType("Image/PNG; charset=x")).toBe("png");
    expect(imageExtOfMediaType("image/svg+xml")).toBeUndefined();
  });

  it("derives attachment mime_type from the extension (jpg → image/jpeg)", () => {
    expect(imageMediaTypeOfName("a.JPG")).toBe("image/jpeg");
    expect(imageMediaTypeOfName("b.jpeg")).toBe("image/jpeg");
    expect(imageMediaTypeOfName("c.Png")).toBe("image/png");
    expect(imageMediaTypeOfName("d.bmp")).toBe("image/bmp");
    expect(imageMediaTypeOfName("noext")).toBe("image/png");
  });

  it("every model image file name maps into the whitelist or a convertible type", () => {
    for (const name of ["a.png", "b.jpg", "c.jpeg", "d.gif", "e.webp", "f.bmp"]) {
      expect(isImageFile(name)).toBe(true);
      expect(isModelImageInputMediaType(imageMediaTypeOfName(name))).toBe(true);
    }
  });
});
