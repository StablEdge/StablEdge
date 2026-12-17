import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { initI18n } from "../../i18n";
import { ChatInputActionBar } from "./ChatInputActionBar";

describe("ChatInputActionBar", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
  });

  it("附件按钮用回形针图标，与文件夹按钮区分", () => {
    render(
      <ChatInputActionBar
        variant="general"
        enableThinking
        setEnableThinking={vi.fn()}
        canSend={false}
        onFilePick={vi.fn()}
        onSend={vi.fn()}
      />,
    );

    const button = screen.getByRole("button", { name: "添加附件" });
    expect(button.querySelector("svg.lucide-paperclip")).toBeInTheDocument();
    fireEvent.click(button);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("传入 onFolderPick 时只有一个附件按钮，点开后选文件或文件夹", async () => {
    const onFolderPick = vi.fn();
    const onFilePick = vi.fn();
    render(
      <ChatInputActionBar
        variant="general"
        enableThinking
        setEnableThinking={vi.fn()}
        canSend={false}
        onFilePick={onFilePick}
        onFolderPick={onFolderPick}
        onSend={vi.fn()}
      />,
    );

    const trigger = screen.getByRole("button", { name: "添加附件" });
    expect(onFilePick).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("menuitem", { name: "添加文件夹" }));
    expect(onFolderPick).toHaveBeenCalledTimes(1);
    expect(onFilePick).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());

    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("menuitem", { name: "添加文件" }));
    expect(onFilePick).toHaveBeenCalledTimes(1);
  });

  it("有内容但额度不足时禁用发送并展示原因", () => {
    render(
      <ChatInputActionBar
        variant="general"
        enableThinking
        setEnableThinking={vi.fn()}
        canSend={false}
        sendDisabledReason="额度不足，请前往网页端申请提额"
        onFilePick={vi.fn()}
        onSend={vi.fn()}
      />,
    );
    const send = screen.getByRole("button", { name: "额度不足，请前往网页端申请提额" });
    expect(send).toBeDisabled();
  });

  it("Agent 准入异常时仍允许打开模型列表", () => {
    render(
      <ChatInputActionBar
        variant="general"
        enableThinking
        setEnableThinking={vi.fn()}
        canSend={false}
        canUseAgent={false}
        onFilePick={vi.fn()}
        onSend={vi.fn()}
      />,
    );

    expect(screen.getByTestId("model-cascader-trigger")).toBeEnabled();
  });

  it("运行中输入框为空时显示停止按钮，用实色红底白图标", () => {
    const onStop = vi.fn();
    render(
      <ChatInputActionBar
        variant="general"
        enableThinking
        setEnableThinking={vi.fn()}
        isStreaming
        canSend={false}
        onFilePick={vi.fn()}
        onSend={vi.fn()}
        onStop={onStop}
      />,
    );
    const stop = screen.getByRole("button", { name: "停止" });
    expect(stop).toHaveClass("bg-badge-danger", "text-on-badge");
    expect(stop).not.toHaveClass("text-on-danger");
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledWith();
  });

  it("运行中输入框有内容时，停止按钮换成排队发送按钮", () => {
    const onSend = vi.fn();
    const onStop = vi.fn();
    render(
      <ChatInputActionBar
        variant="general"
        enableThinking
        setEnableThinking={vi.fn()}
        isStreaming
        canSend
        onFilePick={vi.fn()}
        onSend={onSend}
        onStop={onStop}
      />,
    );
    expect(screen.queryByRole("button", { name: "停止" })).toBeNull();
    const queue = screen.getByRole("button", { name: "排队发送（本轮结束后发出）" });
    expect(queue).toBeEnabled();
    fireEvent.click(queue);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onStop).not.toHaveBeenCalled();
  });

  it("stopOnlyWhileStreaming（气泡内编辑）时，运行中有内容也只显示停止", () => {
    render(
      <ChatInputActionBar
        variant="general"
        enableThinking
        setEnableThinking={vi.fn()}
        isStreaming
        canSend
        stopOnlyWhileStreaming
        onFilePick={vi.fn()}
        onSend={vi.fn()}
        onStop={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "停止" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "排队发送（本轮结束后发出）" })).toBeNull();
  });

  it("模型选择器按内容宽度显示，不撑满操作栏", () => {
    render(
      <ChatInputActionBar
        variant="general"
        enableThinking
        setEnableThinking={vi.fn()}
        canSend={false}
        onFilePick={vi.fn()}
        onSend={vi.fn()}
      />,
    );

    const trigger = screen.getByTestId("model-cascader-trigger");
    expect(trigger).not.toHaveClass("w-full");
    expect(trigger.parentElement).not.toHaveClass("flex-1");
  });
});
