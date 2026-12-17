import { beforeEach, describe, expect, it, vi } from "vitest";

import { OFFICE_CHOICE_TONE } from "../office-save/officeChoice";
import { confirmDiscardForLegacy, XLSX_LEGACY_CHOICE } from "./xlsxLegacyConfirm";

const askOfficeChoice = vi.hoisted(() => vi.fn());
const clearOfficeDraft = vi.hoisted(() => vi.fn());
const markFileTabDirty = vi.hoisted(() => vi.fn());

vi.mock("../office-save/officeChoice", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../office-save/officeChoice")>()),
  askOfficeChoice,
}));
vi.mock("../office-save/officeDraftStore", () => ({ clearOfficeDraft }));
vi.mock("../../stores/editorFileDirty", () => ({ markFileTabDirty }));

const PATH = "C:/w/book.xlsx";

beforeEach(() => {
  askOfficeChoice.mockReset();
  clearOfficeDraft.mockReset();
  markFileTabDirty.mockReset();
});

describe("confirmDiscardForLegacy", () => {
  it("问「保留修改 / 放弃并切回」，默认（关窗、Esc）按保留", async () => {
    askOfficeChoice.mockResolvedValue(XLSX_LEGACY_CHOICE.KEEP);
    await confirmDiscardForLegacy(PATH);
    const [request] = askOfficeChoice.mock.calls[0]!;
    expect(request.cancelId).toBe(XLSX_LEGACY_CHOICE.KEEP);
    expect(request.options.map((o: { id: string; tone: string }) => [o.id, o.tone])).toEqual([
      [XLSX_LEGACY_CHOICE.KEEP, OFFICE_CHOICE_TONE.CANCEL],
      [XLSX_LEGACY_CHOICE.DISCARD, OFFICE_CHOICE_TONE.DANGER],
    ]);
  });

  it("选保留：不切，草稿和未保存标记都不动", async () => {
    askOfficeChoice.mockResolvedValue(XLSX_LEGACY_CHOICE.KEEP);
    expect(await confirmDiscardForLegacy(PATH)).toBe(false);
    expect(clearOfficeDraft).not.toHaveBeenCalled();
    expect(markFileTabDirty).not.toHaveBeenCalled();
  });

  it("选放弃：清掉 Canvas 草稿和标签的未保存标记，再切", async () => {
    askOfficeChoice.mockResolvedValue(XLSX_LEGACY_CHOICE.DISCARD);
    expect(await confirmDiscardForLegacy(PATH)).toBe(true);
    expect(clearOfficeDraft).toHaveBeenCalledWith(PATH);
    expect(markFileTabDirty).toHaveBeenCalledWith(PATH, false);
  });
});
