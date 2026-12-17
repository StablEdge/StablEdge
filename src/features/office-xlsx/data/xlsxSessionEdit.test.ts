import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  XlsxEditRequest,
  XlsxEditResult,
  XlsxSessionOpenResult,
} from "../../../generated/commands";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { CommandError } from "../../../platform/invoke";
import type { XlsxBlockCache } from "./blockCacheTypes";
import { rangeValuesOp, type XlsxOfficeOp } from "./editOps";
import {
  XLSX_MAX_CACHED_BLOCKS_PER_EDIT,
  XLSX_PARTIAL_POLL_MS,
  XlsxSessionEdit,
  type XlsxSessionEditDeps,
} from "./xlsxSessionEdit";

const set = (value: string) => rangeValuesOp("1", { r0: 0, c0: 0, r1: 0, c1: 0 }, [[value]]);
const CACHED = [{ sheetId: "1", br: 0, bc: 0 }];

function result(rev: number, patch: Partial<XlsxEditResult> = {}): XlsxEditResult {
  return {
    rev,
    inverse: [],
    patches: [],
    invalidBlocks: [],
    layoutChanged: [],
    sheetsChanged: false,
    partial: false,
    newStyles: null,
    ...patch,
  };
}

function cacheStub() {
  return {
    cachedKeys: vi.fn((_limit: number) => CACHED),
    applyPatches: vi.fn(),
    invalidate: vi.fn(),
    invalidateSheet: vi.fn(),
  };
}

function setup(overrides: Partial<XlsxSessionEditDeps> = {}) {
  const cache = cacheStub();
  const requests: XlsxEditRequest[] = [];
  let rev = 0;
  const send = vi.fn(async (request: XlsxEditRequest) => {
    requests.push(request);
    rev = request.ops.length > 0 ? request.baseRev + 1 : request.baseRev;
    return result(rev);
  });
  const deps: XlsxSessionEditDeps = {
    sessionId: () => "xs-1",
    initialRev: 0,
    blockCache: cache as unknown as XlsxBlockCache,
    reopen: vi.fn(),
    replayOps: () => [],
    clearClipboardMark: vi.fn(),
    send,
    ...overrides,
  };
  return { edit: new XlsxSessionEdit(deps), deps, cache, requests, send };
}

const gone = () =>
  new CommandError({
    code: ERROR_CODE.OFFICE_XLSX_SESSION_GONE,
    message: "gone",
    retryable: false,
  });

describe("XlsxSessionEdit", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("串行发送，baseRev 取上一次回包的 rev，cachedBlocks 取前 64 块", async () => {
    const { edit, requests, cache } = setup();
    const first = edit.run([set("1")]);
    const second = edit.run([set("2")]);
    await Promise.all([first, second]);
    expect(requests.map((request) => request.baseRev)).toEqual([0, 1]);
    expect(requests[0]).toMatchObject({ sessionId: "xs-1", cachedBlocks: CACHED });
    expect(cache.cachedKeys).toHaveBeenCalledWith(XLSX_MAX_CACHED_BLOCKS_PER_EDIT);
    expect(edit.rev).toBe(2);
  });

  it("前一批没回包时后一批不发", async () => {
    let release: (value: XlsxEditResult) => void = () => undefined;
    const send = vi.fn(
      (_request: XlsxEditRequest) => new Promise<XlsxEditResult>((resolve) => (release = resolve)),
    );
    const { edit } = setup({ send });
    void edit.run([set("1")]);
    void edit.run([set("2")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
    release(result(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("回包落地：补丁进缓存、失效块标旧、布局变了整表作废，再交给 onResult", async () => {
    const patch = { sheetId: "1", r: 0, c: 0, s: 0, t: "n" as const, v: "5" };
    const out = result(1, {
      patches: [patch],
      invalidBlocks: [{ sheetId: "2", br: 0, bc: 0 }],
      layoutChanged: ["3"],
      sheetsChanged: true,
    });
    const onResult = vi.fn();
    const { edit, cache } = setup({ send: async () => out, onResult });
    await edit.run([set("5")]);
    expect(cache.applyPatches).toHaveBeenCalledWith([patch], 1);
    expect(cache.invalidate).toHaveBeenCalledWith([{ sheetId: "2", br: 0, bc: 0 }]);
    expect(cache.invalidateSheet).toHaveBeenCalledWith("3");
    expect(onResult).toHaveBeenCalledWith(out);
  });

  it("用户动作清剪切框，轮询不清；partial 时轮询到算完为止", async () => {
    const replies = [result(1, { partial: true }), result(1, { partial: true }), result(1)];
    const send = vi.fn(async (_request: XlsxEditRequest) => replies.shift()!);
    const { edit, deps } = setup({ send });
    await edit.run([set("1")]);
    expect(deps.clearClipboardMark).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(XLSX_PARTIAL_POLL_MS);
    await vi.advanceTimersByTimeAsync(XLSX_PARTIAL_POLL_MS);
    await vi.advanceTimersByTimeAsync(XLSX_PARTIAL_POLL_MS * 3);
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[1]![0]).toMatchObject({ ops: [], baseRev: 1 });
    expect(deps.clearClipboardMark).toHaveBeenCalledTimes(1);
  });

  it("会话丢了：重开、按草稿日志重放，再发这一批；句柄同一次重开的通知不再重放", async () => {
    const open = { rev: 0 } as XlsxSessionOpenResult;
    const log: XlsxOfficeOp[] = [set("a"), set("b")];
    const requests: XlsxEditRequest[] = [];
    let failed = false;
    const send = vi.fn(async (request: XlsxEditRequest) => {
      requests.push(request);
      if (!failed) {
        failed = true;
        throw gone();
      }
      return result(request.baseRev + 1);
    });
    const { edit, deps } = setup({
      send,
      initialRev: 5,
      reopen: vi.fn(async () => open),
      replayOps: () => log,
    });
    await edit.run([set("c")]);
    expect(deps.reopen).toHaveBeenCalledTimes(1);
    // 传失败那次用的会话号，句柄据此判断是否已被别的请求重开过
    expect(deps.reopen).toHaveBeenCalledWith(requests[0]?.sessionId);
    expect(requests.slice(1).map((request) => [request.baseRev, request.ops])).toEqual([
      [0, log],
      [1, [set("c")]],
    ]);
    await edit.handleReopen(open);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("句柄自己重开时按新 rev 重放；草稿为空不发请求", async () => {
    const { edit, send } = setup({ initialRev: 3 });
    await edit.handleReopen({ rev: 7 } as XlsxSessionOpenResult);
    expect(send).not.toHaveBeenCalled();
    expect(edit.rev).toBe(7);
  });

  it("一批失败不挡后面的；别的错误原样抛出不重开", async () => {
    const send = vi
      .fn<(request: XlsxEditRequest) => Promise<XlsxEditResult>>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(result(1));
    const { edit, deps } = setup({ send });
    await expect(edit.run([set("1")])).rejects.toThrow("boom");
    await expect(edit.run([set("2")])).resolves.toMatchObject({ rev: 1 });
    expect(deps.reopen).not.toHaveBeenCalled();
  });
});
