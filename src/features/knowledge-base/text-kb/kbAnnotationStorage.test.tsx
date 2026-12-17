import { beforeEach, describe, expect, it } from "vitest";
import type { MarkdownAnnotation } from "../../editor/markdown-annotations/annotationFormat";
import { ANNOTATION_COLORS } from "../../editor/markdown-annotations/constants";
import { scopedLocalStorage } from "../../../platform/scopedStorage";
import { STORAGE_KEY } from "../../../platform/storage";
import { KB_ANNOTATION_MAX_DOCUMENTS } from "./constants";
import { readKbAnnotations, writeKbAnnotations } from "./kbAnnotationStorage";

function note(text: string): MarkdownAnnotation {
  return {
    id: `n-${text}`,
    color: ANNOTATION_COLORS[0],
    quote: text,
    prefix: "",
    suffix: "",
    note: `备注 ${text}`,
    createdAt: "2026-01-01T00:00:00Z",
    replies: [],
  };
}

describe("kbAnnotationStorage", () => {
  beforeEach(() => {
    scopedLocalStorage.removeItem(STORAGE_KEY.SE_KB_DOC_ANNOTATIONS_V1);
  });

  it("按文档存取，清空后移除记录", () => {
    writeKbAnnotations("doc-1", [note("甲")]);
    expect(readKbAnnotations("doc-1").map((a) => a.quote)).toEqual(["甲"]);
    expect(readKbAnnotations("doc-2")).toEqual([]);
    writeKbAnnotations("doc-1", []);
    expect(scopedLocalStorage.getItem(STORAGE_KEY.SE_KB_DOC_ANNOTATIONS_V1)).toBeNull();
  });

  it("损坏的数据按空处理", () => {
    scopedLocalStorage.setItem(STORAGE_KEY.SE_KB_DOC_ANNOTATIONS_V1, "{not json");
    expect(readKbAnnotations("doc-1")).toEqual([]);
  });

  it("超过上限时淘汰最久未改的文档", () => {
    for (let i = 0; i <= KB_ANNOTATION_MAX_DOCUMENTS; i += 1) {
      writeKbAnnotations(`doc-${i}`, [note(String(i))], i);
    }
    expect(readKbAnnotations("doc-0")).toEqual([]);
    expect(readKbAnnotations("doc-1")).toHaveLength(1);
    expect(readKbAnnotations(`doc-${KB_ANNOTATION_MAX_DOCUMENTS}`)).toHaveLength(1);
  });
});
