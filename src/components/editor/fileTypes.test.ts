import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import type { ExternalEditor } from "../../generated/commands";
import { isBinaryDocument, editorsForPath } from "../Chat/chatCards/openWithApps";
import { isImageFilePath } from "../Chat/chatCards/toolImages";
import { resolveFileKind } from "../Chat/fileKindUtils";
import { classifyFileKind } from "./fileKind";
import {
  FILE_TYPE_REGISTRY,
  OPEN_CATEGORIES,
  extsWhere,
  openCategoryOfExt,
  type FileTrait,
} from "./fileTypes";

const EXEC_GUARD_RS = "src-tauri/src/security/exec_guard.rs";
const EDITOR_SPECS_RS = "src-tauri/src/commands/file_manager/external_editor_specs.rs";
const VIEW_IMAGE_PY = "python/app/tools/view_image_constants.py";

function quotedIn(source: string): string[] {
  return [...source.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

function rustConstList(file: string, name: string): string[] {
  const source = readFileSync(resolve(file), "utf8");
  const match = source.match(new RegExp(`const ${name}: &\\[&str\\] = &\\[([\\s\\S]*?)\\];`));
  if (!match) throw new Error(`${name} not found in ${file}`);
  return quotedIn(match[1]);
}

function withTrait(trait: FileTrait): string[] {
  return [...extsWhere((spec) => spec.traits.has(trait))].sort();
}

describe("file type registry", () => {
  it("only uses declared categories", () => {
    for (const [ext, spec] of FILE_TYPE_REGISTRY) {
      expect(OPEN_CATEGORIES, ext).toContain(spec.category);
    }
    expect(openCategoryOfExt("unknownext")).toBe("text");
  });

  it("marks exactly the host exec_guard list as dangerous", () => {
    const host = rustConstList(EXEC_GUARD_RS, "EXECUTABLE_EXTENSIONS").sort();
    expect(withTrait("dangerous")).toEqual(host);
  });

  it("registers every extension the external Office apps claim", () => {
    for (const name of ["WORD_EXTS", "EXCEL_EXTS", "POWERPOINT_EXTS", "WPS_EXTS"]) {
      for (const ext of rustConstList(EDITOR_SPECS_RS, name)) {
        const category = FILE_TYPE_REGISTRY.get(ext)?.category;
        expect(["office", "legacyDocs", "tableText"], `${name}:${ext}`).toContain(category);
      }
    }
  });

  it("keeps model-viewable images aligned with the sidecar view_image list", () => {
    const source = readFileSync(resolve(VIEW_IMAGE_PY), "utf8");
    const line = source.split("\n").find((l) => l.startsWith("IMAGE_FILE_EXTENSIONS"));
    const sidecar = quotedIn(line ?? "").map((e) => e.replace(/^\./, ""));
    expect(withTrait("modelViewable")).toEqual(sidecar.sort());
  });
});

describe("derived mappings keep their behaviour", () => {
  it("editor kinds", () => {
    // svg 本身是文本：按文本打开（源码可编辑），渲染由「预览」视图负责。
    expect(classifyFileKind("a.svg")).toBe("text");
    expect(classifyFileKind("a.png")).toBe("image");
    expect(classifyFileKind("a.xlsx")).toBe("office");
    expect(classifyFileKind("a.zip")).toBe("unsupported");
    expect(classifyFileKind("Makefile")).toBe("text");
    expect(classifyFileKind("server.key")).toBe("text");
  });

  it("binary documents go to the system app", () => {
    expect(isBinaryDocument("a.docx")).toBe(true);
    expect(isBinaryDocument("a.pdf")).toBe(true);
    expect(isBinaryDocument("a.ppsx")).toBe(true);
    expect(isBinaryDocument("a.md")).toBe(false);
    expect(isBinaryDocument("a.png")).toBe(false);
  });

  it("code editors are hidden for binary files but kept for svg", () => {
    const editors: ExternalEditor[] = [
      { id: "vscode", name: "VS Code", icon: null, extensions: [] },
    ];
    const pick = (path: string) => editorsForPath(editors, path, false).length;
    expect(pick("a.png")).toBe(0);
    expect(pick("a.zip")).toBe(0);
    expect(pick("a.svg")).toBe(1);
    expect(pick("a.ts")).toBe(1);
    expect(pick("a.unknownext")).toBe(1);
  });

  it("tool cards only treat model-viewable images as images", () => {
    expect(isImageFilePath("C:/shot.PNG")).toBe(true);
    expect(isImageFilePath("C:/logo.svg")).toBe(false);
  });

  it("chat icons keep svg/ico as image but not avif", () => {
    expect(resolveFileKind("a.svg")).toBe("image");
    expect(resolveFileKind("a.ico")).toBe("image");
    expect(resolveFileKind("a.avif")).toBe("generic");
    expect(resolveFileKind("a.sh")).toBe("code");
  });
});
