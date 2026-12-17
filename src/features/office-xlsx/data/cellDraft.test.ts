import { describe, expect, it, vi } from "vitest";
import { XlsxCellDraftStore, type XlsxCellDraft } from "./cellDraft";

const draft: XlsxCellDraft = {
  mode: "enter",
  sheetId: "1",
  row: 0,
  col: 0,
  text: "",
  original: "5",
  from: "cell",
};

describe("XlsxCellDraftStore", () => {
  it("改文字、切编辑模式都通知；内容没变不通知", () => {
    const store = new XlsxCellDraftStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.set(draft);
    store.setText("12");
    store.setText("12");
    store.toEditMode();
    expect(store.get()).toEqual({ ...draft, text: "12", mode: "edit" });
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("就绪时 setText / toEditMode 不起编辑；取消订阅后不再通知", () => {
    const store = new XlsxCellDraftStore();
    const listener = vi.fn();
    const stop = store.subscribe(listener);
    store.setText("x");
    store.toEditMode();
    expect(store.get()).toBeNull();
    stop();
    store.set(draft);
    expect(listener).not.toHaveBeenCalled();
  });
});
