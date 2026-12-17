/**
 * runDocxReviewIntent 用例共用的夹具：内存里的「磁盘 + 版本记录 + 编辑会话」。
 * 用例分在 docxReviewActions.test.ts（写入流程 / 版本点）和 docxReviewActionsAbort.test.ts（冲突 / 失败中止）。
 */
import { vi } from "vitest";

import type { DocxRevision, OfficeOp } from "../../../../generated/commands";
import type { OfficeSaveOutcome } from "../../../office-save/useOfficeEditSession";
import type { DocxModel } from "../../model/docxModel";
import type { DocxReviewDeps, DocxReviewSessionPort } from "../../ui/review/docxReviewActions";

export const URL_V0 = "data:application/docx;base64,VjA=";
export const URL_V1 = "data:application/docx;base64,VjE=";

export const REV_A: DocxRevision = {
  key: "rev1",
  kind: "ins",
  id: "1",
  author: "张三",
  date: "2026-11-01T08:00:00Z",
  blockId: "p0",
  paragraphId: "p0",
  runIds: ["r1"],
};
export const REV_B: DocxRevision = {
  key: "rev2",
  kind: "del",
  id: "2",
  author: "李四",
  date: null,
  blockId: "p1",
  paragraphId: "p1",
};

export function docWith(revisions: DocxRevision[]): DocxModel {
  return {
    page: {
      widthTwips: 1,
      heightTwips: 1,
      margin: { topTwips: 0, rightTwips: 0, bottomTwips: 0, leftTwips: 0 },
    },
    blocks: [],
    images: [],
    twipsPerInch: 1440,
    revisions,
  };
}

export interface FakeOptions {
  dirty?: boolean;
  save?: () => Promise<OfficeSaveOutcome>;
  disk?: string;
  recorded?: string[];
  /** data URL → 该版本 inspect 结果。 */
  docs: Record<string, DocxModel>;
  original: DocxModel;
}

/** 内存里的「磁盘 + 版本记录 + 编辑会话」：每次写入产出 data:…;base64,W<n>。 */
export function fakeEnv(options: FakeOptions) {
  const state = { base: URL_V0, original: options.original, dirty: options.dirty ?? false };
  const docs = { ...options.docs };
  let writes = 0;
  const written: OfficeOp[][] = [];
  const session: DocxReviewSessionPort = {
    flush: vi.fn(async () => {}),
    isDirty: () => state.dirty,
    baseDataUrl: () => state.base,
    original: () => state.original,
    save: vi.fn(options.save ?? (async () => ({ ok: true as const, result: null }))),
    noteWritten: vi.fn(),
    rebase: vi.fn((url: string, parsed?: DocxModel) => {
      state.base = url;
      if (parsed) {
        state.original = parsed;
        state.dirty = false;
      }
    }),
  };
  const deps: DocxReviewDeps = {
    readDisk: vi.fn(async () => options.disk ?? state.base),
    versionHashes: vi.fn(async () => options.recorded ?? [`h:${URL_V0}`, `h:${URL_V1}`]),
    hash: vi.fn(async (url: string) => `h:${url}`),
    write: vi.fn(async (base: string, ops: OfficeOp[], onWritten) => {
      writes += 1;
      written.push(ops);
      const dataUrl = `data:application/docx;base64,W${writes}`;
      if (ops.length === 0) docs[dataUrl] = docs[base]!;
      const result = { dataUrl, byteSize: 1, modifiedMs: writes };
      onWritten(result);
      return result;
    }),
    inspect: vi.fn(async (url: string) => {
      const doc = docs[url];
      if (!doc) throw new Error(`no doc for ${url}`);
      return doc;
    }),
  };
  const setNextDoc = (index: number, doc: DocxModel) => {
    docs[`data:application/docx;base64,W${index}`] = doc;
  };
  return { state, session, deps, written, setNextDoc };
}
