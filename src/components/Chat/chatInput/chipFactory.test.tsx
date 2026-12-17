import { describe, expect, it } from "vitest";

import { FOLDER_OPEN_OUTLINED_SVG_HTML } from "../constants";
import { createFileChip, FILE_CLOSE_ATTR, type AttachedFile } from "./chipFactory";

function attachedFile(overrides: Partial<AttachedFile>): AttachedFile {
  return {
    id: "file-1",
    name: "docs",
    size: 0,
    path: "D:/workspace/docs",
    ...overrides,
  };
}

describe("createFileChip", () => {
  it("目录附件使用 FolderOpenOutlined 图标", () => {
    const chip = createFileChip(attachedFile({ isDirectory: true }));
    expect(chip.innerHTML).toContain('data-icon="folder-open"');
    expect(chip.innerHTML).toContain(FOLDER_OPEN_OUTLINED_SVG_HTML);
  });

  it("普通文件不使用目录图标", () => {
    const chip = createFileChip(attachedFile({ name: "note.md", isDirectory: false }));
    expect(chip.innerHTML).not.toContain('data-icon="folder-open"');
  });

  it("图片附件只有缩略图和右上角删除角标，不带文件名与边框", () => {
    const chip = createFileChip(
      attachedFile({
        name: "shot.png",
        path: "D:/shot.png",
        thumbnailUrl: "data:image/png;base64,AA",
      }),
    );
    expect(chip.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,AA");
    expect(chip.textContent).not.toContain("shot.png");
    expect(chip.className).not.toContain("border");
    expect(chip.className).not.toContain("px-");
    const close = chip.querySelector(`[${FILE_CLOSE_ATTR}]`);
    expect(close?.getAttribute(FILE_CLOSE_ATTR)).toBe("file-1");
    expect(close?.className).toContain("absolute");
    expect(chip.getAttribute("data-file-name")).toBe("shot.png");
  });
});
