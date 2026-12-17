import { afterEach, describe, expect, it } from "vitest";
import { createFileChip } from "../../../components/Chat/chatInput";
import { hasPendingImage, readComposerPayload } from "./composerPayload";

function editableWith(...nodes: (Node | string)[]) {
  const el = document.createElement("div");
  el.append(...nodes);
  document.body.append(el);
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("readComposerPayload", () => {
  it("只把已落盘的图片 chip 算进图片附件，目录与普通文件不算", () => {
    const el = editableWith(
      "看图 ",
      createFileChip({ id: "1", name: "a.PNG", size: 1, path: "D:/a.PNG" }),
      createFileChip({ id: "2", name: "notes.md", size: 1, path: "D:/notes.md" }),
      createFileChip({
        id: "3",
        name: "pics.png",
        size: 0,
        path: "D:/pics.png",
        isDirectory: true,
      }),
    );
    const payload = readComposerPayload(el);
    expect(payload.imageAttachments).toEqual([
      { path: "D:/a.PNG", name: "a.PNG", mime_type: "image/png" },
    ]);
    expect(payload.text).toContain("看图");
  });

  it("SVG（含大小写混合扩展名）按普通文件附上，不进图片附件；jpg 归一为 image/jpeg", () => {
    const el = editableWith(
      createFileChip({ id: "1", name: "Logo.SVG", size: 1, path: "D:/Logo.SVG" }),
      createFileChip({ id: "2", name: "shot.JPG", size: 1, path: "D:/shot.JPG" }),
    );
    const payload = readComposerPayload(el);
    expect(payload.imageAttachments).toEqual([
      { path: "D:/shot.JPG", name: "shot.JPG", mime_type: "image/jpeg" },
    ]);
    expect(payload.text).toContain("D:/Logo.SVG");
  });

  it("没有结构化内容时各字段为 undefined，正文去首尾空白", () => {
    const payload = readComposerPayload(editableWith("  hi  "));
    expect(payload).toEqual({
      text: "hi",
      explicitSkills: undefined,
      mentionUsers: undefined,
      codeReferences: undefined,
      officeReferences: undefined,
      imageAttachments: undefined,
    });
  });
});

describe("hasPendingImage", () => {
  it("粘贴的图片还没拿到路径时为 true", () => {
    expect(
      hasPendingImage(editableWith(createFileChip({ id: "1", name: "p.png", size: 1, path: "" }))),
    ).toBe(true);
    expect(
      hasPendingImage(
        editableWith(createFileChip({ id: "1", name: "p.png", size: 1, path: "D:/p.png" })),
      ),
    ).toBe(false);
  });
});
