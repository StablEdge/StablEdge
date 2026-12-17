/** docxHistoryStore：入栈 / 上限 / 空保存 / 栈间挪动 / 按文件淘汰 / 重新解析时的保留与清空。 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { DOCX_HISTORY_FILE_MAX, DOCX_HISTORY_LIMIT } from "../../constants";
import {
  DOCX_HISTORY_DIRECTION,
  DOCX_HISTORY_ENTRY,
  DOCX_HISTORY_SAVE_LABEL,
  baseAfter,
  clearAllDocxHistory,
  commitDocxHistoryStep,
  getDocxHistory,
  isSavePoint,
  noteDocxHistoryDirty,
  pushDocxHistory,
  subscribeDocxHistory,
  syncDocxHistoryOnLoad,
  type DocxTextEntry,
  type DocxWriteEntry,
} from "../../history/docxHistoryStore";
import { REV_A, docWith } from "../__fixtures__/docxReviewActionsFixtures";

const PATH = "C:/docs/a.docx";
const url = (payload: string) => `data:application/docx;base64,${payload}`;
const OTHER_PREFIX = (payload: string) =>
  `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${payload}`;

function text(base: string): DocxTextEntry {
  return { kind: DOCX_HISTORY_ENTRY.TEXT, base, before: docWith([]), after: docWith([REV_A]) };
}

function write(before: string, after: string, label: DocxWriteEntry["label"] = "accept") {
  return { kind: DOCX_HISTORY_ENTRY.WRITE, label, before, after } satisfies DocxWriteEntry;
}

afterEach(() => clearAllDocxHistory());

describe("pushDocxHistory", () => {
  it("appends in time order, clears redo and moves the base to the entry's after", () => {
    pushDocxHistory(PATH, text(url("A")));
    pushDocxHistory(PATH, write(url("A"), url("B")));
    commitDocxHistoryStep(PATH, DOCX_HISTORY_DIRECTION.UNDO, 1);
    expect(getDocxHistory(PATH).redo).toHaveLength(1);
    pushDocxHistory(PATH, text(url("A")));
    const state = getDocxHistory(PATH);
    expect(state.undo.map((entry) => entry.kind)).toEqual(["text", "text"]);
    expect(state.redo).toEqual([]);
    expect(state.base).toBe(url("A"));
  });

  it("keeps at most DOCX_HISTORY_LIMIT entries and drops the oldest", () => {
    for (let index = 0; index <= DOCX_HISTORY_LIMIT; index += 1) {
      pushDocxHistory(PATH, write(url(`B${index}`), url(`B${index + 1}`)));
    }
    const { undo } = getDocxHistory(PATH);
    expect(undo).toHaveLength(DOCX_HISTORY_LIMIT);
    expect((undo[0] as DocxWriteEntry).before).toBe(url("B1"));
    expect(getDocxHistory(PATH).base).toBe(url(`B${DOCX_HISTORY_LIMIT + 1}`));
  });

  it("skips a write whose bytes did not change (empty save), even under a different mime prefix", () => {
    pushDocxHistory(PATH, write(url("A"), OTHER_PREFIX("A"), DOCX_HISTORY_SAVE_LABEL));
    expect(getDocxHistory(PATH).undo).toEqual([]);
    pushDocxHistory(PATH, text(url("A")));
    pushDocxHistory(PATH, write(url("A"), url("A"), DOCX_HISTORY_SAVE_LABEL));
    expect(getDocxHistory(PATH).undo).toHaveLength(1);
  });

  it("notifies subscribers and stops after unsubscribe", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeDocxHistory(listener);
    pushDocxHistory(PATH, text(url("A")));
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    pushDocxHistory(PATH, text(url("A")));
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("commitDocxHistoryStep", () => {
  it("moves count entries between stacks and tracks the base on both directions", () => {
    pushDocxHistory(PATH, text(url("A")));
    pushDocxHistory(PATH, write(url("A"), url("B"), DOCX_HISTORY_SAVE_LABEL));
    pushDocxHistory(PATH, write(url("B"), url("C")));
    commitDocxHistoryStep(PATH, DOCX_HISTORY_DIRECTION.UNDO, 1);
    expect(getDocxHistory(PATH).base).toBe(url("B"));
    commitDocxHistoryStep(PATH, DOCX_HISTORY_DIRECTION.UNDO, 2);
    let state = getDocxHistory(PATH);
    expect(state.undo).toEqual([]);
    expect(state.redo.map((entry) => entry.kind)).toEqual(["write", "write", "text"]);
    expect(state.base).toBe(url("A"));
    commitDocxHistoryStep(PATH, DOCX_HISTORY_DIRECTION.REDO, 2);
    state = getDocxHistory(PATH);
    expect(state.undo.map((entry) => entry.kind)).toEqual(["text", "write"]);
    expect(state.base).toBe(url("B"));
  });

  it("stops at an empty stack instead of inventing entries", () => {
    pushDocxHistory(PATH, text(url("A")));
    commitDocxHistoryStep(PATH, DOCX_HISTORY_DIRECTION.UNDO, 5);
    expect(getDocxHistory(PATH)).toMatchObject({ undo: [], redo: [expect.anything()] });
  });
});

describe("per-file LRU", () => {
  it("keeps the DOCX_HISTORY_FILE_MAX most recently used files", () => {
    for (let index = 0; index <= DOCX_HISTORY_FILE_MAX; index += 1) {
      pushDocxHistory(`C:/docs/${index}.docx`, text(url("A")));
    }
    expect(getDocxHistory("C:/docs/0.docx").undo).toEqual([]);
    expect(getDocxHistory("C:/docs/1.docx").undo).toHaveLength(1);
  });

  it("touching a file makes it most recent", () => {
    for (let index = 0; index < DOCX_HISTORY_FILE_MAX; index += 1) {
      pushDocxHistory(`C:/docs/${index}.docx`, text(url("A")));
    }
    pushDocxHistory("C:/docs/0.docx", text(url("A")));
    pushDocxHistory("C:/docs/new.docx", text(url("A")));
    expect(getDocxHistory("C:/docs/0.docx").undo).toHaveLength(2);
    expect(getDocxHistory("C:/docs/1.docx").undo).toEqual([]);
  });
});

describe("syncDocxHistoryOnLoad / noteDocxHistoryDirty", () => {
  it("keeps history when the reloaded bytes match the base and nothing was left unsaved", () => {
    pushDocxHistory(PATH, write(url("A"), url("B")));
    syncDocxHistoryOnLoad(PATH, OTHER_PREFIX("B"));
    expect(getDocxHistory(PATH).undo).toHaveLength(1);
  });

  it("clears history when the file changed on disk", () => {
    pushDocxHistory(PATH, write(url("A"), url("B")));
    syncDocxHistoryOnLoad(PATH, url("X"));
    expect(getDocxHistory(PATH).undo).toEqual([]);
  });

  it("clears history when the editor left with unsaved edits (draft lost)", () => {
    pushDocxHistory(PATH, text(url("A")));
    noteDocxHistoryDirty(PATH, true);
    expect(getDocxHistory(PATH).dirty).toBe(true);
    syncDocxHistoryOnLoad(PATH, url("A"));
    expect(getDocxHistory(PATH).undo).toEqual([]);
  });

  it("noteDocxHistoryDirty does not create history for unknown files", () => {
    noteDocxHistoryDirty("C:/docs/none.docx", true);
    syncDocxHistoryOnLoad("C:/docs/none.docx", url("A"));
    expect(getDocxHistory("C:/docs/none.docx")).toMatchObject({ undo: [], dirty: false });
  });
});

describe("helpers", () => {
  it("isSavePoint / baseAfter", () => {
    const save = write(url("A"), url("B"), DOCX_HISTORY_SAVE_LABEL);
    expect(isSavePoint(save)).toBe(true);
    expect(isSavePoint(write(url("A"), url("B")))).toBe(false);
    expect(isSavePoint(text(url("A")))).toBe(false);
    expect(isSavePoint(undefined)).toBe(false);
    expect(baseAfter(save, DOCX_HISTORY_DIRECTION.UNDO)).toBe(url("A"));
    expect(baseAfter(save, DOCX_HISTORY_DIRECTION.REDO)).toBe(url("B"));
    expect(baseAfter(text(url("Z")), DOCX_HISTORY_DIRECTION.UNDO)).toBe(url("Z"));
  });
});
