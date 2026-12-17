/** 「复制一份来改」：调宿主生成去掉保护的副本、打开副本；失败时在工具栏提示；进行中不重复发起。 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CMD } from "../../../../platform/commands";
import { DOCX_REVIEW_NOTICE_TONE } from "../../ui/review/useDocxReviewActions";
import { useDocxProtectedCopy } from "../../ui/review/useDocxProtectedCopy";

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../../platform/invoke", () => ({ invokeCmd }));

const openFile = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../../../stores/editorStore", () => ({
  useEditorStore: { getState: () => ({ openFile }) },
}));

const PATH = "C:/w/合同.docx";
const COPY = "C:/w/合同（副本）.docx";

beforeEach(() => {
  invokeCmd.mockReset();
  openFile.mockClear();
});

describe("useDocxProtectedCopy", () => {
  it("asks the host for an unprotected copy next to the file and opens it", async () => {
    invokeCmd.mockResolvedValue({ success: true, path: COPY, byte_size: 1 });
    const setNotice = vi.fn();
    const { result } = renderHook(() => useDocxProtectedCopy(PATH, setNotice));
    await act(() => result.current.make());
    expect(invokeCmd).toHaveBeenCalledWith(CMD.OFFICE_DOCX_UNPROTECTED_COPY, {
      request: { path: PATH, suffix: "office.docx.protection.copySuffix" },
    });
    expect(openFile).toHaveBeenCalledWith(COPY);
    expect(setNotice).not.toHaveBeenCalled();
    expect(result.current.copying).toBe(false);
  });

  it("shows a notice and opens nothing when the copy fails (e.g. encrypted file)", async () => {
    invokeCmd.mockRejectedValue(new Error("not a zip"));
    const setNotice = vi.fn();
    const { result } = renderHook(() => useDocxProtectedCopy(PATH, setNotice));
    await act(() => result.current.make());
    expect(openFile).not.toHaveBeenCalled();
    expect(setNotice).toHaveBeenCalledWith({
      tone: DOCX_REVIEW_NOTICE_TONE.ERROR,
      text: "office.docx.protection.copyFailed",
    });
  });

  it("ignores a second click while the first copy is still running", async () => {
    let finish: (value: unknown) => void = () => {};
    invokeCmd.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const { result } = renderHook(() => useDocxProtectedCopy(PATH, vi.fn()));
    let first: Promise<void> = Promise.resolve();
    act(() => {
      first = result.current.make();
    });
    expect(result.current.copying).toBe(true);
    await act(() => result.current.make());
    expect(invokeCmd).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish({ success: true, path: COPY, byte_size: 1 });
      await first;
    });
    expect(result.current.copying).toBe(false);
  });
});
