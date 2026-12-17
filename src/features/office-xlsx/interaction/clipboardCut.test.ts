import { beforeEach, describe, expect, it, vi } from "vitest";

import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxClipboardMark, XlsxGridApi } from "../ui/gridTypes";
import { cutSelection } from "./clipboardCut";

const copySelection = vi.hoisted(() => vi.fn());
vi.mock("./clipboardCopy", () => ({ copySelection }));

const RANGE = { r0: 1, c0: 1, r1: 3, c1: 2 };
const session = {} as XlsxSessionHandle;

function fakeApi() {
  let mark: XlsxClipboardMark | null = null;
  const api = {
    sheetId: "1",
    selection: () => ({ ranges: [RANGE], activeRange: 0, active: { r: 1, c: 1 }, object: null }),
    clipboardMark: () => mark,
    setClipboardMark: vi.fn((next: XlsxClipboardMark | null) => {
      mark = next;
    }),
  } as unknown as XlsxGridApi;
  return { api, mark: () => mark };
}

describe("cutSelection", () => {
  beforeEach(() => {
    copySelection.mockReset();
  });

  it("复制写完（挂了 cut=false 的框）之后再标成剪切", async () => {
    const { api, mark } = fakeApi();
    copySelection.mockImplementation(async (_s: unknown, a: XlsxGridApi) => {
      a.setClipboardMark({ sheetId: "1", range: RANGE, cut: false });
      return true;
    });
    await expect(cutSelection(session, api)).resolves.toBe(true);
    expect(mark()).toEqual({ sheetId: "1", range: RANGE, cut: true });
  });

  it("复制失败、或等待期间框被清掉，都不挂剪切框", async () => {
    const failed = fakeApi();
    copySelection.mockResolvedValue(false);
    await expect(cutSelection(session, failed.api)).resolves.toBe(false);
    expect(failed.mark()).toBeNull();

    const cleared = fakeApi();
    copySelection.mockResolvedValue(true);
    await expect(cutSelection(session, cleared.api)).resolves.toBe(false);
    expect(cleared.mark()).toBeNull();
  });
});
