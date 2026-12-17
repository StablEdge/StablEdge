/**
 * 拖拽的小零件：输入框落点（只回答接没接住，放入交给示例卡会话）、入参形状检查（不洗不截）、
 * 跟随指针的预览容器。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import { startParamsOf } from "./chipDragParams";
import { dropPluginChipIntoComposer } from "./composerPluginChipDrop";
import { PLUGIN_CHIP_DRAG_PREVIEW_ATTR } from "./constants";
import { createPluginChipDragPreview } from "./pluginChipDragPreview";
import {
  CHAT_CHIP_DRAFT_THREAD_ID,
  insertPluginChipRequest,
  type PluginChatChipDecl,
} from "./pluginChipPort";

vi.mock("./pluginChipPort", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./pluginChipPort")>()),
  insertPluginChipRequest: vi.fn(async () => true),
}));

const REQUEST = { pluginId: "dev.demo", chipId: "card" };
const POINT = { x: 5, y: 6 };
const LONG_TEXT = "长".repeat(5_000);
const DECL: PluginChatChipDecl = {
  chipId: "card",
  title: "示例卡",
  description: null,
  iconDataUrl: null,
  publisher: null,
  open: { kind: "none", id: null },
  pluginId: "dev.demo",
  pluginName: "演示插件",
  verified: true,
};

afterEach(() => {
  vi.mocked(insertPluginChipRequest).mockClear();
  document.body.innerHTML = "";
});

describe("dropPluginChipIntoComposer", () => {
  it("没有编辑区：接不住，不调插入", () => {
    const syncFromDom = vi.fn();
    expect(
      dropPluginChipIntoComposer({ threadId: "t1", editable: null, syncFromDom }, REQUEST, POINT),
    ).toBe(false);
    expect(insertPluginChipRequest).not.toHaveBeenCalled();
  });

  it.each([null, undefined])("新对话草稿（threadId=%s）：按草稿值交给插入接口", (threadId) => {
    const syncFromDom = vi.fn();
    const editable = document.createElement("div");
    expect(dropPluginChipIntoComposer({ threadId, editable, syncFromDom }, REQUEST, POINT)).toBe(
      true,
    );
    expect(insertPluginChipRequest).toHaveBeenCalledWith(
      { threadId: CHAT_CHIP_DRAFT_THREAD_ID, editable },
      REQUEST,
      POINT,
    );
  });

  it("同步回答接住；放入成功后把编辑区同步回状态", async () => {
    const syncFromDom = vi.fn();
    const editable = document.createElement("div");
    expect(
      dropPluginChipIntoComposer({ threadId: "t1", editable, syncFromDom }, REQUEST, POINT),
    ).toBe(true);
    expect(insertPluginChipRequest).toHaveBeenCalledWith(
      { threadId: "t1", editable },
      REQUEST,
      POINT,
    );
    await vi.waitFor(() => expect(syncFromDom).toHaveBeenCalledTimes(1));
  });

  it("宿主拒绝放入：不同步", async () => {
    vi.mocked(insertPluginChipRequest).mockResolvedValueOnce(false);
    const syncFromDom = vi.fn();
    const editable = document.createElement("div");
    dropPluginChipIntoComposer({ threadId: "t1", editable, syncFromDom }, REQUEST, null);
    expect(insertPluginChipRequest).toHaveBeenCalledWith(
      { threadId: "t1", editable },
      REQUEST,
      undefined,
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(syncFromDom).not.toHaveBeenCalled();
  });
});

describe("startParamsOf", () => {
  const base = { phase: "start", drag_id: "d1", chip: "card", x: 1, y: 2 };

  it("没有覆盖字段时 overrides 为 undefined", () => {
    expect(startParamsOf(base)).toEqual({
      dragId: "d1",
      chipId: "card",
      overrides: undefined,
      point: { x: 1, y: 2 },
    });
  });

  it("只查形状：超长文本原样交给宿主裁决，不截断", () => {
    expect(startParamsOf({ ...base, text: LONG_TEXT, files: [] }).overrides).toEqual({
      text: LONG_TEXT,
      files: [],
    });
  });

  it.each([
    ["chip 为空", { chip: "" }],
    ["label 不是字符串", { label: 3 }],
    ["files 不是字符串数组", { files: ["a", 1] }],
    ["坐标不是有限数", { x: Number.NaN }],
    ["没有 drag_id", { drag_id: "" }],
  ])("%s：INVALID_REQUEST", (_name, patch) => {
    expect(() => startParamsOf({ ...base, ...patch })).toThrow(
      expect.objectContaining({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST }),
    );
  });
});

describe("createPluginChipDragPreview", () => {
  const node = () => document.querySelector<HTMLElement>(`[${PLUGIN_CHIP_DRAG_PREVIEW_ATTR}]`);

  it("声明和坐标都到了才显示；不接指针；remove 后消失", () => {
    const preview = createPluginChipDragPreview();
    preview.moveTo(POINT);
    expect(node()).toBeNull();
    preview.show(DECL);
    expect(node()?.style.visibility).toBe("visible");
    expect(node()?.className).toContain("pointer-events-none");
    expect(node()?.textContent).toContain(DECL.title);
    preview.moveTo(null);
    expect(node()?.style.visibility).toBe("hidden");
    preview.remove();
    expect(node()).toBeNull();
  });
});
