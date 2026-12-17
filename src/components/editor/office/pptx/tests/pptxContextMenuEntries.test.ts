// @vitest-environment jsdom
import type { TFunction } from "i18next";
import { describe, expect, it, vi } from "vitest";
import type { EditTarget } from "../../../../../shared/ui/editMenu";
import type { PptxCommentsController } from "../comments/usePptxCommentsController";
import { PPTX_MENU_TARGET } from "../contextmenu/pptxContextMenuConstants";
import {
  buildPptxMenuEntries,
  PPTX_MENU_DIVIDER,
  type PptxMenuDeps,
  type PptxMenuEntry,
  type PptxMenuItemEntry,
} from "../contextmenu/pptxContextMenuEntries";
import type { PptxMenuTarget } from "../contextmenu/pptxContextMenuTarget";
import type { PptxHistoryControls } from "../history/usePptxHistory";

const SLIDE = 1;
const t = ((key: string) => key) as unknown as TFunction;
const OBJECTS: PptxMenuTarget = {
  kind: PPTX_MENU_TARGET.OBJECTS,
  slideIndex: SLIDE,
  count: 1,
  shapeId: "title",
};
const BLANK: PptxMenuTarget = { kind: PPTX_MENU_TARGET.BLANK, slideIndex: SLIDE };
const THUMB: PptxMenuTarget = { kind: PPTX_MENU_TARGET.THUMB, slideIndex: SLIDE };

function comments(overrides: Partial<PptxCommentsController> = {}): PptxCommentsController {
  return {
    editing: { busy: false },
    visible: true,
    setVisible: vi.fn(),
    setScope: vi.fn(),
    selectThread: vi.fn(),
    startComposing: vi.fn(),
    threadsBySlide: [[], []],
    ...overrides,
  } as unknown as PptxCommentsController;
}

function history(overrides: Partial<PptxHistoryControls> = {}): PptxHistoryControls {
  return {
    canUndo: true,
    canRedo: true,
    busy: false,
    undo: vi.fn(async () => true),
    redo: vi.fn(async () => true),
    ...overrides,
  } as unknown as PptxHistoryControls;
}

function actions() {
  return {
    copyReference: vi.fn(),
    referToChat: vi.fn(),
    selectAll: vi.fn(),
    clearSelection: vi.fn(),
  };
}

function deps(overrides: Partial<PptxMenuDeps> = {}): PptxMenuDeps {
  return {
    t,
    actions: actions(),
    comments: comments(),
    history: history(),
    clipboardReadable: true,
    ...overrides,
  };
}

function items(entries: PptxMenuEntry[]): PptxMenuItemEntry[] {
  return entries.filter((entry): entry is PptxMenuItemEntry => entry !== PPTX_MENU_DIVIDER);
}

function ids(entries: PptxMenuEntry[]): string[] {
  return entries.map((entry) => (entry === PPTX_MENU_DIVIDER ? "|" : entry.id));
}

function byId(entries: PptxMenuEntry[], id: string): PptxMenuItemEntry {
  const found = items(entries).find((entry) => entry.id === id);
  if (!found) throw new Error(`missing entry ${id}`);
  return found;
}

describe("PPTX context menu entries", () => {
  it("lists the approved object menu", () => {
    expect(ids(buildPptxMenuEntries(OBJECTS, deps()))).toEqual([
      "copyObjects",
      "referObjects",
      "newComment",
      "|",
      "selectObjects",
      "clearSelection",
    ]);
  });

  it("anchors a new comment to the right-clicked object", () => {
    const c = comments();
    byId(buildPptxMenuEntries(OBJECTS, deps({ comments: c })), "newComment").run();
    expect(c.startComposing).toHaveBeenCalledWith({ shapeId: "title" });
  });

  it("hides every new-comment item when read-only", () => {
    const readOnly = deps({ comments: comments({ editing: null }) });
    for (const target of [OBJECTS, BLANK, THUMB]) {
      const list = ids(buildPptxMenuEntries(target, readOnly));
      expect(list).not.toContain("newComment");
      expect(list).not.toContain("commentSlide");
    }
    expect(ids(buildPptxMenuEntries(BLANK, readOnly))).toContain("showComments");
  });

  it("greys out new comments while comments are being written", () => {
    const busy = deps({ comments: comments({ editing: { busy: true } } as never) });
    expect(byId(buildPptxMenuEntries(OBJECTS, busy), "newComment").disabled).toBe(true);
  });

  it("greys out undo / redo when nothing is left or a step is running", () => {
    const empty = buildPptxMenuEntries(BLANK, deps({ history: history({ canUndo: false }) }));
    expect(byId(empty, "undo").disabled).toBe(true);
    expect(byId(empty, "redo").disabled).toBe(false);
    const running = buildPptxMenuEntries(BLANK, deps({ history: history({ busy: true }) }));
    expect(byId(running, "undo").disabled).toBe(true);
    expect(byId(running, "redo").disabled).toBe(true);
  });

  it("runs undo without waiting for its result", () => {
    const h = history();
    byId(buildPptxMenuEntries(BLANK, deps({ history: h })), "undo").run();
    expect(h.undo).toHaveBeenCalledTimes(1);
  });

  it("leaves out undo / redo when the editor gives no history", () => {
    const list = ids(buildPptxMenuEntries(BLANK, deps({ history: undefined })));
    expect(list).not.toContain("undo");
    expect(list).not.toContain("redo");
  });

  it("toggles comment visibility from the blank menu", () => {
    const c = comments({ visible: true });
    byId(buildPptxMenuEntries(BLANK, deps({ comments: c })), "showComments").run();
    expect(c.setVisible).toHaveBeenCalledWith(false);
  });

  it("comments on the right-clicked slide from a thumbnail, without an object", () => {
    const c = comments();
    byId(buildPptxMenuEntries(THUMB, deps({ comments: c })), "commentSlide").run();
    expect(c.startComposing).toHaveBeenCalledWith({ slideIndex: SLIDE, shapeId: null });
  });

  it("offers viewing a slide's comments only when it has some", () => {
    expect(ids(buildPptxMenuEntries(THUMB, deps()))).not.toContain("viewComments");
    const thread = { id: "c1", slideIndex: SLIDE };
    const c = comments({ threadsBySlide: [[], [thread]] } as never);
    byId(buildPptxMenuEntries(THUMB, deps({ comments: c })), "viewComments").run();
    expect(c.setVisible).toHaveBeenCalledWith(true);
    expect(c.selectThread).toHaveBeenCalledWith(thread);
  });

  it("puts the shared edit commands first on text being typed", () => {
    const input = document.createElement("div");
    const edit: EditTarget = { kind: "editable", element: input, range: null };
    const target: PptxMenuTarget = {
      kind: PPTX_MENU_TARGET.TEXT,
      slideIndex: SLIDE,
      shapeId: "title",
      edit,
    };
    const spies = actions();
    const entries = buildPptxMenuEntries(target, deps({ actions: spies }));
    expect(ids(entries).slice(0, 5)).toEqual(["cut", "copy", "paste", "|", "selectAll"]);
    byId(entries, "copyTextBox").run();
    expect(spies.copyReference).toHaveBeenCalledWith("title");
    byId(entries, "referTextBox").run();
    expect(spies.referToChat).toHaveBeenCalledWith("title");
  });

  it("puts a refer-to-chat item right below every copy-reference item", () => {
    const input = document.createElement("div");
    const text: PptxMenuTarget = {
      kind: PPTX_MENU_TARGET.TEXT,
      slideIndex: SLIDE,
      shapeId: "title",
      edit: { kind: "editable", element: input, range: null },
    };
    const pairs: Array<[PptxMenuTarget, string, string]> = [
      [OBJECTS, "copyObjects", "referObjects"],
      [BLANK, "copySlide", "referSlide"],
      [THUMB, "copyThumb", "referThumb"],
      [text, "copyTextBox", "referTextBox"],
    ];
    for (const [target, copyId, referId] of pairs) {
      const entries = buildPptxMenuEntries(target, deps());
      const list = ids(entries);
      expect(list[list.indexOf(copyId) + 1]).toBe(referId);
      expect(byId(entries, referId).label).toBe("office.reference.toChat");
      expect(byId(entries, copyId).label).not.toBe("office.reference.toChat");
    }
    // 复制引用项仍是复制：Ctrl+C 提示不动。
    expect(byId(buildPptxMenuEntries(BLANK, deps()), "copySlide").shortcut).not.toBe("");
  });
});
