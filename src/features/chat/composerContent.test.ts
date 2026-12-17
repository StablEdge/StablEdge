// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { OFFICE_REF_ATTR, buildOfficeReference } from "../../components/Chat/chatInput";
import { composerNodes } from "./composerContent";
import { insertIntoComposer, useComposerInsertTarget } from "./composerInsert";

function officeRef() {
  return buildOfficeReference({
    absPath: "D:/ws/docs/方案.docx",
    kind: "docx",
    locator: { kind: "docx", startBlock: 1, endBlock: 2, startBlockId: "p1", endBlockId: "p2" },
    text: "第二段\n第三段",
    workspaceRoot: "D:/ws",
  });
}

describe("composerContent officeRef", () => {
  it("Office 引用落成 office 引用 chip，后面补空格接着打字", () => {
    const ref = officeRef();
    const nodes = composerNodes([{ kind: "officeRef", ref }]);
    expect(nodes).toHaveLength(2);
    const chip = nodes[0];
    expect(chip instanceof HTMLElement && chip.hasAttribute(OFFICE_REF_ATTR)).toBe(true);
    expect(chip.textContent).toContain(ref.fileName);
    expect(chip.textContent).toContain(ref.label);
    expect(nodes[1].textContent).toBe(" ");
  });

  it("经插入通道写进输入框", () => {
    const el = document.createElement("div");
    el.contentEditable = "true";
    document.body.appendChild(el);
    const syncFromDom = vi.fn();
    const hook = renderHook(() =>
      useComposerInsertTarget("office-t1", { current: el }, syncFromDom),
    );
    const ref = officeRef();
    expect(insertIntoComposer("office-t1", [{ kind: "officeRef", ref }])).toBe(true);
    expect(el.querySelector(`[${OFFICE_REF_ATTR}]`)?.textContent).toContain(ref.fileName);
    expect(syncFromDom).toHaveBeenCalledTimes(1);
    hook.unmount();
    el.remove();
  });
});
