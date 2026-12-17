/**
 * 设置 › 打开方式 › HTML 预览：两项默认值与编辑器预览条读写同一组偏好键。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCommand: vi.fn(async () => undefined),
}));

import { useUiPreferences } from "../../../../stores/uiPreferencesStore";
import {
  PREF_KEY_HTML_PREVIEW_NETWORK,
  PREF_KEY_HTML_PREVIEW_RUN_SCRIPTS,
} from "../../../editor/html-script-preview/constants";
import { HtmlPreviewSettingsSection } from "./HtmlPreviewSettingsSection";

beforeEach(() => {
  useUiPreferences.setState({ values: {} });
});

describe("HtmlPreviewSettingsSection", () => {
  it("默认开着运行脚本；关掉后写进偏好，联网方式变为不可改", () => {
    render(<HtmlPreviewSettingsSection />);
    const toggle = screen.getByRole("switch");
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    expect(useUiPreferences.getState().values[PREF_KEY_HTML_PREVIEW_RUN_SCRIPTS]).toBe("off");
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    expect(useUiPreferences.getState().values[PREF_KEY_HTML_PREVIEW_NETWORK]).toBeUndefined();
  });

  it("偏好里的未知联网值按默认「仅加载资源」显示", () => {
    useUiPreferences.setState({ values: { [PREF_KEY_HTML_PREVIEW_NETWORK]: "bogus" } });
    render(<HtmlPreviewSettingsSection />);
    // 测试环境的 t() 返回键名：下拉当前显示的是「仅加载资源」档位的文案键。
    expect(screen.getByText("file.htmlRunNetworkResources")).toBeInTheDocument();
    expect(screen.queryByText("file.htmlRunNetworkOffline")).toBeNull();
    expect(screen.queryByText("file.htmlRunNetworkFull")).toBeNull();
  });
});
