/**
 * 粘贴提示「文件粘不进来」：Windows 是微信 / Outlook 等虚拟文件读不出来；macOS 宿主已能读访达
 * 复制的文件路径（清单 §79），剩下的是别的应用放的、没有路径的文件，两端同用原文。
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { PasteNoticeAlerts } from "./PasteNoticeAlerts";
import { usePasteNoticeStore } from "./pasteNotice";

const platform = vi.hoisted(() => ({ mac: false }));
vi.mock("../../../platform/os", () => ({ isMacOS: () => platform.mac }));

const KEY = "thread-1";

function renderAlerts() {
  return render(<PasteNoticeAlerts pasteKey={KEY} dismissButton={() => null} />);
}

describe("PasteNoticeAlerts 虚拟文件提示", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    platform.mac = false;
    usePasteNoticeStore.getState().dismissVirtualFile(KEY);
    usePasteNoticeStore.getState().reportVirtualFile(KEY);
  });

  it("Windows：原文（这个应用复制的文件）", () => {
    renderAlerts();
    expect(screen.getByTestId("virtual-file-paste-unsupported")).toHaveTextContent(
      "这个应用复制的文件无法直接粘贴",
    );
  });

  it("macOS：访达文件已能粘贴，剩下的同用原文", () => {
    platform.mac = true;
    renderAlerts();
    const alert = screen.getByTestId("virtual-file-paste-unsupported");
    expect(alert).toHaveTextContent("这个应用复制的文件无法直接粘贴");
    expect(alert).not.toHaveTextContent("访达");
  });
});
