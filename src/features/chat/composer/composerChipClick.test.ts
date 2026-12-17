// @vitest-environment jsdom

import type React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  openCapabilityRef: vi.fn(),
  openFileChip: vi.fn(),
  openSkillChip: vi.fn(),
  revealFolderChip: vi.fn(),
  openImageLightbox: vi.fn(),
  isPluginRemoved: vi.fn(() => false),
}));

vi.mock("../chips/chatChipOpeners", () => ({
  openCapabilityRef: mocks.openCapabilityRef,
  openFileChip: mocks.openFileChip,
  openSkillChip: mocks.openSkillChip,
  revealFolderChip: mocks.revealFolderChip,
}));
vi.mock("../../../components/Chat/imageLightboxStore", () => ({
  openImageLightbox: mocks.openImageLightbox,
}));
vi.mock("../capability-mention/catalog/capabilitySnapshotStore", () => ({
  isPluginRemoved: mocks.isPluginRemoved,
}));

import { FILE_ATTR, FILE_CLOSE_ATTR, SKILL_ATTR } from "../../../components/Chat/chatInput";
import { serializeCapabilityRef } from "../capability-mention/ref/capabilityRef";
import { CAPABILITY_REF_DATA_ATTR } from "../capability-mention/ref/constants";
import { handleComposerChipClick, handleComposerChipDoubleClick } from "./composerChipClick";

function mouse(target: HTMLElement) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const event = {
    target,
    preventDefault,
    stopPropagation,
  } as unknown as React.MouseEvent<HTMLElement>;
  return { event, preventDefault, stopPropagation };
}

function fileChip(attrs: Record<string, string>): HTMLElement {
  const chip = document.createElement("span");
  chip.setAttribute(FILE_ATTR, "f1");
  for (const [name, value] of Object.entries(attrs)) chip.setAttribute(name, value);
  const label = document.createElement("span");
  label.textContent = "name";
  chip.append(label);
  document.body.append(chip);
  return chip;
}

beforeEach(() => {
  document.body.replaceChildren();
  for (const fn of Object.values(mocks)) fn.mockClear();
});

describe("输入框包裹：单击", () => {
  it("单击包裹本身不打开（只选中），× 仍是单击移除", () => {
    const chip = fileChip({ "data-file-path": "D:/a.txt" });
    const onMutate = vi.fn();
    const onRemoveFile = vi.fn();
    expect(handleComposerChipClick(mouse(chip).event, { onMutate, onRemoveFile })).toBe(false);
    expect(mocks.openFileChip).not.toHaveBeenCalled();

    const close = document.createElement("span");
    close.setAttribute(FILE_CLOSE_ATTR, "f1");
    chip.append(close);
    expect(handleComposerChipClick(mouse(close).event, { onMutate, onRemoveFile })).toBe(true);
    expect(onRemoveFile).toHaveBeenCalledWith("f1");
    expect(onMutate).toHaveBeenCalled();
    expect(chip.isConnected).toBe(false);
  });
});

describe("输入框包裹：双击打开", () => {
  it("图片看大图，文件在编辑器打开，文件夹在文件面板定位", () => {
    const image = fileChip({ "data-file-kind": "image", "data-file-path": "D:/a.png" });
    const hit = mouse(image.firstElementChild as HTMLElement);
    expect(handleComposerChipDoubleClick(hit.event)).toBe(true);
    expect(hit.preventDefault).toHaveBeenCalled();
    expect(mocks.openImageLightbox).toHaveBeenCalledWith(
      expect.objectContaining({ path: "D:/a.png" }),
    );

    handleComposerChipDoubleClick(mouse(fileChip({ "data-file-path": "D:/a.txt" })).event);
    expect(mocks.openFileChip).toHaveBeenCalledWith("D:/a.txt");

    const folder = fileChip({ "data-file-path": "D:/docs", "data-file-is-directory": "true" });
    handleComposerChipDoubleClick(mouse(folder).event);
    expect(mocks.revealFolderChip).toHaveBeenCalledWith("D:/docs");
  });

  it("技能和能力跳能力页；已卸载的插件带上 missing", () => {
    const skill = document.createElement("span");
    skill.setAttribute(SKILL_ATTR, "pdf");
    document.body.append(skill);
    handleComposerChipDoubleClick(mouse(skill).event);
    expect(mocks.openSkillChip).toHaveBeenCalledWith("pdf");

    const ref = { kind: "plugin", title: "PPT", target: "demo.ppt" } as const;
    const cap = document.createElement("span");
    cap.setAttribute(CAPABILITY_REF_DATA_ATTR, serializeCapabilityRef(ref));
    document.body.append(cap);
    mocks.isPluginRemoved.mockReturnValueOnce(true);
    handleComposerChipDoubleClick(mouse(cap).event);
    expect(mocks.openCapabilityRef).toHaveBeenCalledWith(ref, true);
  });

  it("双击正文不拦（照常双击选词）", () => {
    const text = document.createElement("span");
    document.body.append(text);
    const hit = mouse(text);
    expect(handleComposerChipDoubleClick(hit.event)).toBe(false);
    expect(hit.preventDefault).not.toHaveBeenCalled();
  });
});
