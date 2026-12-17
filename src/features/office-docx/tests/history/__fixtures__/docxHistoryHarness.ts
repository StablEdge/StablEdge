/**
 * 撤销栈端到端用例的夹具：真实 office-worker（applyDocxChangeSet / inspectDocx）+ 内存里的「磁盘 + 版本记录」
 * + 一份按 useOfficeEditSession 口径实现的编辑会话（保存、换基线、未保存判断、保存点入栈）。
 *
 * worker 模块按相对路径动态导入（不进 tsc 的类型检查）；缺 @xmldom/xmldom 等依赖时 loadDocxWorker 返回 null，用例跳过。
 */
import JSZip from "jszip";

import type { OfficeOp } from "../../../../../generated/commands";
import type { OfficeSaveResult } from "../../../../office-save/officeSaveService";
import type { OfficeSaveOutcome } from "../../../../office-save/useOfficeEditSession";
import { runDocxHistoryStep, type DocxHistoryPort } from "../../../history/docxHistory";
import {
  DOCX_HISTORY_DIRECTION,
  DOCX_HISTORY_ENTRY,
  DOCX_HISTORY_SAVE_LABEL,
  pushDocxHistory,
} from "../../../history/docxHistoryStore";
import { cloneDocxModel, updateDocxParagraph, type DocxModel } from "../../../model/docxModel";
import { applyRangeEdit } from "../../../model/docxRangeEdit";
import { buildDocxChangeSet, shouldReloadAfterSave } from "../../../model/docxRangeSave";
import type { DocxRange } from "../../../selection/docxSelectionTypes";
import {
  dataUrlSha256,
  runDocxReviewIntent,
  type DocxReviewDeps,
  type DocxReviewIntent,
  type DocxReviewSessionPort,
} from "../../../ui/review/docxReviewActions";

export const DOCX_DATA_URL_PREFIX =
  "data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,";

type WorkerFn = (...args: never[]) => unknown;

export interface DocxWorker {
  apply: (base64: string, ops: OfficeOp[]) => Promise<string>;
  inspect: (base64: string) => Promise<DocxModel>;
  build: (body: string, parts: Record<string, string>) => Promise<string>;
}

/** Word 存出来的包：DEFLATE 压缩、旧时间戳。重新打包必然改字节，逐字节比对才有意义。 */
const WORD_SAVED_AT = new Date(Date.UTC(2020, 0, 1));

async function wordLike(base64: string): Promise<string> {
  const source = await JSZip.loadAsync(base64, { base64: true });
  const target = new JSZip();
  for (const file of Object.values(source.files)) {
    if (file.dir) continue;
    target.file(file.name, await file.async("uint8array"), { date: WORD_SAVED_AT });
  }
  return target.generateAsync({ type: "base64", compression: "DEFLATE" });
}

async function importWorker(file: string): Promise<Record<string, WorkerFn>> {
  const href = new URL(`../../../../../../office-worker/${file}`, import.meta.url).href;
  return (await import(/* @vite-ignore */ href)) as Record<string, WorkerFn>;
}

export async function loadDocxWorker(): Promise<DocxWorker | null> {
  try {
    const docx = await importWorker("docx.mjs");
    const fixtures = await importWorker("test-fixtures.mjs");
    const apply = docx.applyDocxChangeSet as unknown as (params: {
      docx_base64: string;
      change_set: { doc_kind: string; ops: OfficeOp[] };
    }) => Promise<{ docx_base64: string }>;
    const inspect = docx.inspectDocx as unknown as (params: {
      docx_base64: string;
    }) => Promise<DocxModel>;
    const build = fixtures.buildDocx as unknown as (
      body: string,
      styles: string,
      parts: Record<string, string>,
    ) => Promise<string>;
    return {
      apply: async (base64, ops) =>
        (await apply({ docx_base64: base64, change_set: { doc_kind: "docx", ops } })).docx_base64,
      inspect: (base64) => inspect({ docx_base64: base64 }),
      build: async (body, parts) => wordLike(await build(body, "", parts)),
    };
  } catch {
    return null;
  }
}

export const payloadOf = (dataUrl: string) => dataUrl.slice(dataUrl.indexOf(",") + 1);

/** data URL → 字节（逐字节比对用）。 */
export function bytesOf(dataUrl: string): Uint8Array {
  return Uint8Array.from(atob(payloadOf(dataUrl)), (char) => char.charCodeAt(0));
}

export interface HarnessState {
  disk: string;
  base: string;
  original: DocxModel;
  model: DocxModel;
  /** 版本记录里各版本写后内容的哈希。 */
  versions: string[];
  writes: number;
}

export async function createHarness(path: string, worker: DocxWorker, base64: string) {
  const initial = `${DOCX_DATA_URL_PREFIX}${base64}`;
  const parsed = await worker.inspect(base64);
  const state: HarnessState = {
    disk: initial,
    base: initial,
    original: parsed,
    model: cloneDocxModel(parsed),
    versions: [],
    writes: 0,
  };
  const noteWritten = (_result: OfficeSaveResult) => {};
  const rebase = (dataUrl: string, next?: DocxModel) => {
    state.base = dataUrl;
    if (!next) return;
    state.original = next;
    state.model = cloneDocxModel(next);
  };
  const deps: DocxReviewDeps = {
    readDisk: async () => state.disk,
    versionHashes: async () => state.versions,
    hash: dataUrlSha256,
    write: async (base, ops, onWritten) => {
      const out = await worker.apply(payloadOf(base), ops);
      state.disk = `${DOCX_DATA_URL_PREFIX}${out}`;
      state.versions.push(await dataUrlSha256(state.disk));
      state.writes += 1;
      const result = { dataUrl: state.disk, byteSize: out.length, modifiedMs: state.writes };
      onWritten(result);
      return result;
    },
    inspect: (dataUrl) => worker.inspect(payloadOf(dataUrl)),
  };
  const isDirty = () => buildDocxChangeSet(state.original, state.model).ops.length > 0;

  /** 与 useOfficeEditSession.save 同口径：写 ChangeSet、修订式编辑按磁盘重新解析、保存点入栈。 */
  const save = async (): Promise<OfficeSaveOutcome> => {
    const changeSet = buildDocxChangeSet(state.original, state.model);
    if (changeSet.ops.length === 0) return { ok: true, result: null };
    const before = state.base;
    const dirtyModel = state.model;
    const result = await deps.write(before, changeSet.ops, noteWritten);
    rebase(
      result.dataUrl,
      shouldReloadAfterSave(changeSet) ? await deps.inspect(result.dataUrl) : dirtyModel,
    );
    pushDocxHistory(path, {
      kind: DOCX_HISTORY_ENTRY.WRITE,
      label: DOCX_HISTORY_SAVE_LABEL,
      before,
      after: result.dataUrl,
      dirtyModel,
    });
    return { ok: true, result };
  };

  const port: DocxReviewSessionPort & DocxHistoryPort = {
    flush: async () => {},
    isDirty,
    baseDataUrl: () => state.base,
    original: () => state.original,
    model: () => state.model,
    save,
    noteWritten,
    rebase,
    setModel: (model) => {
      state.model = model;
    },
  };

  return {
    state,
    deps,
    isDirty,
    save,
    /** 与 useDocxReviewEditing.onParagraphChange（非修订模式）同口径：一次段落提交入栈。 */
    editText: (paragraphId: string, text: string) => {
      const before = state.model;
      const after = updateDocxParagraph(before, paragraphId, text);
      state.model = after;
      pushDocxHistory(path, { kind: DOCX_HISTORY_ENTRY.TEXT, base: state.base, before, after });
    },
    /** 与 useDocxReviewEditing.onRangeEdit 同口径：一次跨段替换入一步（锁定判定不在这里测）。 */
    editRange: (range: DocxRange, paragraphs: string[], author: string | null = null) => {
      const tracked = author === null ? null : { author };
      const options = { tracked, readOnly: false, isLocked: () => false };
      const result = applyRangeEdit(state.model, range, paragraphs, options);
      if (!result.ok || result.model === state.model) return result;
      state.model = result.model;
      const { before, after } = result.undo;
      pushDocxHistory(path, { kind: DOCX_HISTORY_ENTRY.TEXT, base: state.base, before, after });
      return result;
    },
    run: (intent: DocxReviewIntent) =>
      runDocxReviewIntent(intent, port, deps, (write) =>
        pushDocxHistory(path, { kind: DOCX_HISTORY_ENTRY.WRITE, ...write }),
      ),
    undo: () => runDocxHistoryStep(DOCX_HISTORY_DIRECTION.UNDO, path, port, deps),
    redo: () => runDocxHistoryStep(DOCX_HISTORY_DIRECTION.REDO, path, port, deps),
    /** 外部程序改了磁盘（不经过编辑器）。 */
    externalWrite: (dataUrl: string) => {
      state.disk = dataUrl;
    },
  };
}

export type DocxHistoryHarness = Awaited<ReturnType<typeof createHarness>>;

/** 断言用：磁盘字节的哈希、修订集合、批注集合（含已解决状态）、各段文字。 */
export async function snapshotOf(harness: DocxHistoryHarness) {
  const model = await harness.deps.inspect(harness.state.disk);
  return {
    hash: await dataUrlSha256(harness.state.disk),
    revisions: (model.revisions ?? []).map(
      (item) => `${item.kind}:${item.id}:${item.author ?? ""}`,
    ),
    comments: (model.comments ?? []).map((item) => `${item.id}:${item.text}:${String(item.done)}`),
    texts: model.blocks.map((block) => (block.kind === "paragraph" ? block.text : block.kind)),
  };
}
