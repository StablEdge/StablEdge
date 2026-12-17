/**
 * 立即写入入口 hook：读盘 / 版本记录 / 写盘接到宿主命令，结果转成工具栏提示；串行执行。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CMD } from "../../../../platform/commands";
import { ERROR_CODE } from "../../../../platform/errorCodes";
import { CommandError } from "../../../../platform/invoke";
import type { OfficeSaveResult } from "../../../office-save/officeSaveService";
import type { OfficeSaveOutcome } from "../../../office-save/useOfficeEditSession";
import { DOCX_REVIEW_NOTICE_MS } from "../../constants";
import type { DocxModel } from "../../model/docxModel";
import {
  DOCX_REVIEW_NOTICE_TONE,
  useDocxReviewActions,
  type DocxReviewSessionLike,
} from "../../ui/review/useDocxReviewActions";

vi.mock("react-i18next", () => {
  const t = (key: string, options?: object) =>
    options ? `${key}:${JSON.stringify(options)}` : key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCmd,
}));

const saveOfficeDocument = vi.hoisted(() => vi.fn());
vi.mock("../../../office-save/officeSaveService", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../office-save/officeSaveService")>()),
  saveOfficeDocument,
}));

// 哈希口径另有 node 用例覆盖；这里用可预期的假哈希，免得依赖 jsdom 的 crypto.subtle。
vi.mock("../../ui/review/docxReviewActions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../ui/review/docxReviewActions")>()),
  dataUrlSha256: async (dataUrl: string) => `h:${dataUrl}`,
}));

const PATH = "C:/w/review.docx";
const BASE_URL = "data:application/docx;base64,QkFTRQ==";
const DISK_CHANGED_URL = "data:application/docx;base64,T1RIRVI=";
const WRITTEN_URL = "data:application/docx;base64,V1JJVFRFTg==";
const WRITTEN: OfficeSaveResult = { dataUrl: WRITTEN_URL, byteSize: 7, modifiedMs: 42 };
const RESOLVE = { kind: "resolve", commentId: "c1", done: true } as const;

const parsedAfterWrite = { blocks: [] } as unknown as DocxModel;
const inspect = vi.fn(async () => parsedAfterWrite);

function sessionMock(overrides: Partial<DocxReviewSessionLike> = {}): DocxReviewSessionLike {
  return {
    dirty: false,
    baseDataUrl: BASE_URL,
    original: null,
    save: vi.fn(async (): Promise<OfficeSaveOutcome> => ({ ok: true, result: null })),
    noteWritten: vi.fn(),
    rebase: vi.fn(),
    ...overrides,
  };
}

function hostReturns(disk: string) {
  invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.FS_READ_AS_DATA_URL) return disk;
    if (cmd === CMD.OFFICE_VERSION_LIST_ALL) return [{ afterHash: `h:${BASE_URL}` }];
    throw new Error(`unexpected ${cmd}`);
  });
}

function renderActions(session: DocxReviewSessionLike) {
  return renderHook(() => useDocxReviewActions(PATH, session, inspect));
}

beforeEach(() => {
  invokeCmd.mockReset();
  saveOfficeDocument.mockReset();
  inspect.mockClear();
  hostReturns(BASE_URL);
  saveOfficeDocument.mockResolvedValue(WRITTEN);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useDocxReviewActions", () => {
  it("writes one op through office_save_docx, reparses and shows the written notice", async () => {
    const session = sessionMock();
    const { result } = renderActions(session);
    let ok = false;
    await act(async () => {
      ok = await result.current.run(RESOLVE);
    });
    expect(ok).toBe(true);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_READ_AS_DATA_URL, { path: PATH });
    expect(invokeCmd).toHaveBeenCalledWith(CMD.OFFICE_VERSION_LIST_ALL, { path: PATH });
    expect(saveOfficeDocument).toHaveBeenCalledTimes(1);
    expect(saveOfficeDocument.mock.calls[0][0]).toEqual({
      path: PATH,
      kind: "docx",
      dataUrl: BASE_URL,
      changeSet: {
        doc_kind: "docx",
        ops: [{ kind: "docx_set_comment_done", comment_id: "c1", done: true }],
      },
    });
    // 第二个参数是 hint（写入前的 original，供沿用块的稳定 key）；这个会话没有 original。
    expect(inspect).toHaveBeenCalledWith(WRITTEN_URL, null);
    expect(session.rebase).toHaveBeenCalledWith(WRITTEN_URL, parsedAfterWrite);
    expect(result.current.notice).toEqual({
      tone: DOCX_REVIEW_NOTICE_TONE.SUCCESS,
      text: "office.docx.review.writtenNotice",
    });
    expect(result.current.busy).toBe(false);
  });

  it("success notice disappears after the notice timeout; errors stay", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { result } = renderActions(sessionMock());
    await act(async () => {
      await result.current.run(RESOLVE);
    });
    expect(result.current.notice?.tone).toBe(DOCX_REVIEW_NOTICE_TONE.SUCCESS);
    act(() => vi.advanceTimersByTime(DOCX_REVIEW_NOTICE_MS));
    expect(result.current.notice).toBeNull();

    hostReturns(DISK_CHANGED_URL);
    await act(async () => {
      await result.current.run(RESOLVE);
    });
    act(() => vi.advanceTimersByTime(DOCX_REVIEW_NOTICE_MS * 2));
    expect(result.current.notice?.tone).toBe(DOCX_REVIEW_NOTICE_TONE.ERROR);
  });

  it("aborts with the auto-save error and never writes when saving pending edits fails", async () => {
    const session = sessionMock({
      dirty: true,
      save: vi.fn(async (): Promise<OfficeSaveOutcome> => ({ ok: false, error: "磁盘已满" })),
    });
    const { result } = renderActions(session);
    let ok = true;
    await act(async () => {
      ok = await result.current.run(RESOLVE);
    });
    expect(ok).toBe(false);
    expect(session.save).toHaveBeenCalledTimes(1);
    expect(saveOfficeDocument).not.toHaveBeenCalled();
    expect(session.rebase).not.toHaveBeenCalled();
    expect(result.current.notice).toEqual({
      tone: DOCX_REVIEW_NOTICE_TONE.ERROR,
      text: 'office.docx.review.errorAutoSave:{"reason":"磁盘已满"}',
    });
  });

  it("reports a conflict when the file on disk differs from the editor baseline", async () => {
    hostReturns(DISK_CHANGED_URL);
    const session = sessionMock();
    const { result } = renderActions(session);
    await act(async () => {
      await result.current.run(RESOLVE);
    });
    expect(saveOfficeDocument).not.toHaveBeenCalled();
    expect(result.current.notice?.text).toBe("office.docx.review.errorConflict");
  });

  it.each([
    [ERROR_CODE.OFFICE_REVISION_MISMATCH, "office.docx.review.errorStale"],
    [ERROR_CODE.OFFICE_WRITE_VALIDATION_FAILED, "office.docx.review.errorValidation"],
  ])("maps host error %s to its own message", async (code, text) => {
    saveOfficeDocument.mockRejectedValue(
      new CommandError({ code, message: "host says no", retryable: false }),
    );
    const { result } = renderActions(sessionMock());
    await act(async () => {
      await result.current.run(RESOLVE);
    });
    expect(result.current.notice).toEqual({ tone: DOCX_REVIEW_NOTICE_TONE.ERROR, text });
  });

  it("other write errors keep the save error text as the reason", async () => {
    saveOfficeDocument.mockRejectedValue(new Error("boom"));
    const { result } = renderActions(sessionMock());
    await act(async () => {
      await result.current.run(RESOLVE);
    });
    expect(result.current.notice?.text).toMatch(/^office\.docx\.review\.errorWrite:/);
  });

  it("runs serially: a second intent while writing is ignored", async () => {
    let release: (value: OfficeSaveResult) => void = () => undefined;
    saveOfficeDocument.mockImplementation(
      () => new Promise<OfficeSaveResult>((resolve) => (release = resolve)),
    );
    const { result } = renderActions(sessionMock());
    let first: Promise<boolean> = Promise.resolve(false);
    act(() => {
      first = result.current.run(RESOLVE);
    });
    await vi.waitFor(() => expect(saveOfficeDocument).toHaveBeenCalledTimes(1));
    expect(result.current.busy).toBe(true);
    let second = true;
    await act(async () => {
      second = await result.current.run({ kind: "deleteComment", commentId: "c1" });
    });
    expect(second).toBe(false);
    await act(async () => {
      release(WRITTEN);
      await first;
    });
    expect(saveOfficeDocument).toHaveBeenCalledTimes(1);
    expect(result.current.busy).toBe(false);
  });
});
