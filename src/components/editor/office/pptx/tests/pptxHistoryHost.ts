/** 撤销 / 重做单测共用：假的编辑会话 + 假磁盘（pptxHistory*.test.ts 用）。 */
import type { OfficeSaveResult } from "../../../../../features/office-save/officeSaveService";
import {
  runPptxHistoryStep,
  type PptxHistoryDeps,
  type PptxHistoryPort,
} from "../history/pptxHistory";
import {
  PPTX_HISTORY_ENTRY,
  pushPptxHistory,
  type PptxHistoryDirection,
} from "../history/pptxHistoryStore";
import type { PptxModel } from "../model/pptxModel";
import { deckFixture, slideFixture, textShapeFixture } from "./pptxFixtures";

export const PATH = "D:/demo/deck.pptx";
export const FILE_A = "data:application/pptx;base64,AAAA";
export const FILE_B = "data:application/pptx;base64,BBBB";
export const FILE_C = "data:application/pptx;base64,CCCC";
export const FILE_X = "data:application/pptx;base64,XXXX";
const BOX = { xEmu: 0, yEmu: 0, cxEmu: 1000, cyEmu: 500 };

export function deck(text: string): PptxModel {
  return deckFixture([slideFixture(0, [textShapeFixture("1", BOX, text)])]);
}

/** 每份文件解析出来的 model（固定引用，方便断言「按哪份文件重新解析的」）。 */
export const PARSED: Record<string, PptxModel> = {
  [FILE_A]: deck("parsed-a"),
  [FILE_B]: deck("parsed-b"),
  [FILE_C]: deck("parsed-c"),
  [FILE_X]: deck("parsed-x"),
};

export function pushEdit(before: PptxModel, after: PptxModel, base = FILE_A, slideIndex = 0): void {
  pushPptxHistory(PATH, { kind: PPTX_HISTORY_ENTRY.EDIT, base, before, after, slideIndex });
}

export const kinds = (entries: readonly { kind: string }[]) => entries.map((entry) => entry.kind);

export function hostOf(start: { base: string | null; model: PptxModel; dirty?: boolean }) {
  const host = {
    base: start.base,
    model: start.model as PptxModel | null,
    dirty: start.dirty ?? false,
    disk: start.base ?? FILE_A,
    /** 依次写回文件的内容；失败的那次记成 "(failed)"。 */
    written: [] as string[],
    noted: 0,
    reads: 0,
    /** 第几次写盘时报错（从 1 数）。 */
    failWriteAt: 0,
    /** 下一次写盘写出别的内容。 */
    mangle: null as string | null,
    /** 解析这份文件时报错。 */
    failParse: null as string | null,
    readError: false,
  };
  const port: PptxHistoryPort = {
    baseDataUrl: () => host.base,
    model: () => host.model,
    isDirty: () => host.dirty,
    setModel: (model) => {
      host.model = model;
    },
    noteWritten: () => {
      host.noted += 1;
    },
    rebase: (dataUrl, parsed) => {
      host.base = dataUrl;
      if (parsed) host.model = parsed;
    },
  };
  const deps: PptxHistoryDeps = {
    readDisk: async () => {
      host.reads += 1;
      if (host.readError) throw new Error("read failed");
      return host.disk;
    },
    write: async (dataUrl, onWritten) => {
      if (host.written.length + 1 === host.failWriteAt) {
        host.written.push("(failed)");
        throw new Error("disk full");
      }
      const out = host.mangle ?? dataUrl;
      host.mangle = null;
      host.written.push(out);
      host.disk = out;
      const result: OfficeSaveResult = { dataUrl: out, byteSize: out.length, modifiedMs: 1 };
      onWritten(result);
      return result;
    },
    parse: async (dataUrl) => {
      if (dataUrl === host.failParse) throw new Error("bad file");
      return PARSED[dataUrl];
    },
  };
  const step = (direction: PptxHistoryDirection) => runPptxHistoryStep(direction, PATH, port, deps);
  return { host, step };
}
