// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, waitFor } from "@testing-library/react";

import { normalizeRemoteAttachmentMarkers } from "./chatInput/remoteAttachmentMarkers";
import { renderUserContent } from "./UserMessageContent";
import { CHAT_CHIP_ATTR, CHAT_CHIP_SELECTED_ATTR } from "../../features/chat/chips/chatChipMarker";
import {
  currentMediaItem,
  useMediaViewerStore,
} from "../../features/media/viewer/mediaViewerStore";

vi.mock("../editor/revealCodeReference", () => ({
  revealCodeReference: vi.fn(),
}));
vi.mock("../../platform/invoke", () => ({
  invokeCmd: vi.fn().mockResolvedValue({
    thumbnail_data_url: "data:image/png;base64,thumb",
  }),
}));

describe("renderUserContent", () => {
  it("常规用户气泡里的目录附件使用 FolderOpenOutlined 图标", () => {
    const { container } = render(
      <div>{renderUserContent("请查看 <file:file-1|docs|D:/workspace/docs|directory>")}</div>,
    );

    expect(container.innerHTML).toContain('data-icon="folder-open"');
    expect(container.textContent).toContain("docs");
  });

  it("带点的插件技能名整体渲染为一个技能 chip", () => {
    const { container } = render(
      <div>{renderUserContent("#plugin.com.stabledge.pc-control 帮我截屏")}</div>,
    );
    const chips = container.querySelectorAll("span > span.font-bold");
    expect(chips).toHaveLength(1);
    expect(chips[0].parentElement?.textContent).toBe("/plugin.com.stabledge.pc-control");
  });

  it("句末的点不并入技能 chip", () => {
    const { container } = render(<div>{renderUserContent("用 #pptx.")}</div>);
    const chip = container.querySelector("span > span.font-bold")?.parentElement;
    expect(chip?.textContent).toBe("/pptx");
    expect(container.textContent).toBe("用 /pptx.");
  });

  it("旧数据兼容：正文里的 #name 仍渲染成技能 chip，显示为 /name", () => {
    const { container } = render(<div>{renderUserContent("#pdf 帮我整理")}</div>);
    const chip = container.querySelector("span > span.font-bold")?.parentElement;
    expect(chip?.textContent).toBe("/pdf");
  });

  it("正文里的绝对路径 /usr/bin 不会被当成技能 chip", () => {
    const { container } = render(<div>{renderUserContent("看下 /usr/bin 帮我")}</div>);
    expect(container.querySelector("span > span.font-bold")).toBeNull();
    expect(container.textContent).toBe("看下 /usr/bin 帮我");
  });

  it("U-04：专注终端输出块里的 user@host、正文邮箱不渲染成提及，正常 @名字 仍是提及", () => {
    const text =
      "终端报错：Bash ftwork · 命中关键词 denied\n```text\ntester@se-desk-u2404:~/ftwork$ cd\n@root\n```\n发 dev@example.com，@alice 看下";
    const { container } = render(<div>{renderUserContent(text)}</div>);
    const mentions = container.querySelectorAll(`[${CHAT_CHIP_ATTR}="mention"]`);
    expect([...mentions].map((chip) => chip.textContent?.replace(/^\W+/, ""))).toEqual(["alice"]);
    expect(container.textContent).toContain("tester@se-desk-u2404:~/ftwork$ cd");
    expect(container.textContent).toContain("dev@example.com");
  });

  it("「/」MCP 工具 marker 渲染成「服务 › 工具名」的包裹，名字用等宽字", () => {
    const { container } = render(
      <div>
        {renderUserContent('用 <mcp-tool:["Create issue","mcp__github__create_issue"]> 建单')}
      </div>,
    );
    const pill = container.querySelector(`[${CHAT_CHIP_ATTR}="mcp-tool"]`);
    expect(pill?.textContent).toBe("github›create_issue");
    expect(pill?.querySelector(".font-mono")?.textContent).toBe("create_issue");
    expect(container.textContent).toBe("用 github›create_issue 建单");
  });

  it("把已落库的远端文件说明还原为标准附件标签", () => {
    const oldText =
      "请分析\n[对方发来文件：账单.csv（已存到本机：C:\\Users\\me\\conversations\\t\\in\\ca.csv）]";
    const normalized = normalizeRemoteAttachmentMarkers(oldText);
    expect(normalized).toContain("<file:remote-");
    expect(normalized).toContain("|账单.csv|");

    const { container } = render(<div>{renderUserContent(oldText)}</div>);
    expect(container.textContent).toContain("账单.csv");
    expect(container.textContent).not.toContain("已存到本机");
    expect(container.querySelector("svg")).not.toBeNull();
  });

  // Q-28：图片和其它包裹一样，单击只选中，双击 / Enter 才打开灯箱；任何点击都不冒泡触发编辑。
  it("单击消息图片只选中、不冒泡触发整条消息编辑，双击或 Enter 才打开灯箱", async () => {
    const edit = vi.fn();
    const path = "D:/conversation/in/shot.png";
    const { getByRole } = render(
      <div onClick={edit}>{renderUserContent(`<file:image-1|shot.png|${path}>`)}</div>,
    );

    const imagePill = getByRole("button");
    expect(imagePill).toHaveAttribute(CHAT_CHIP_ATTR, "image");
    await waitFor(() => expect(imagePill.querySelector("img")).not.toBeNull());
    fireEvent.click(imagePill);

    expect(edit).not.toHaveBeenCalled();
    expect(imagePill).toHaveAttribute(CHAT_CHIP_SELECTED_ATTR);
    expect(currentMediaItem(useMediaViewerStore.getState())).toBeFalsy();

    fireEvent.doubleClick(imagePill);
    expect(currentMediaItem(useMediaViewerStore.getState())).toMatchObject({
      path,
      name: "shot.png",
    });
    act(() => useMediaViewerStore.getState().close());

    fireEvent.keyDown(imagePill, { key: "Enter" });
    expect(currentMediaItem(useMediaViewerStore.getState())).toMatchObject({ path });
    act(() => useMediaViewerStore.getState().close());
    expect(edit).not.toHaveBeenCalled();
  });
});
