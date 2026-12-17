import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { initI18n } from "../../../../i18n";
import { useArtifactOutputStore } from "../../../../stores/artifactOutputStore";
import { useUiPreferences } from "../../../../stores/uiPreferencesStore";
import {
  PREF_KEY_ARTIFACTS_SHOW_AT_TURN_END,
  PREF_KEY_ARTIFACTS_SHOW_IN_SIDEBAR,
} from "../../../agent-outputs/artifactDisplayPrefs";
import { SETTINGS_SEARCH_SECTIONS } from "../../../conversation-search/settingsSearchIndex";
import { ArtifactDisplaySettings } from "./ArtifactDisplaySettings";

const SIDEBAR = "在右侧产物栏显示";
const PEEK = "有新产物时弹出小窗";
const BADGE = "入口显示角标";
const TURN_END = "在每轮对话结束处显示";

const toggle = (name: string) => screen.getByRole("switch", { name });

describe("设置 › 通用 › 对话 ›「产物展示」", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    useUiPreferences.setState({ values: {} });
    useArtifactOutputStore.setState({ reminders: { peek: true, badge: true } });
  });

  it("四个开关缺省全开", () => {
    render(<ArtifactDisplaySettings />);

    expect(screen.getByText("产物展示")).toBeInTheDocument();
    for (const name of [SIDEBAR, PEEK, BADGE, TURN_END]) {
      expect(toggle(name)).toHaveAttribute("aria-checked", "true");
    }
  });

  it('两个主开关各自独立，写进 ui_pref 的 "0" / "1"', () => {
    render(<ArtifactDisplaySettings />);

    fireEvent.click(toggle(TURN_END));
    expect(useUiPreferences.getState().values[PREF_KEY_ARTIFACTS_SHOW_AT_TURN_END]).toBe("0");
    expect(useUiPreferences.getState().values[PREF_KEY_ARTIFACTS_SHOW_IN_SIDEBAR]).toBeUndefined();
    expect(toggle(SIDEBAR)).toHaveAttribute("aria-checked", "true");

    fireEvent.click(toggle(SIDEBAR));
    expect(useUiPreferences.getState().values[PREF_KEY_ARTIFACTS_SHOW_IN_SIDEBAR]).toBe("0");
    fireEvent.click(toggle(TURN_END));
    expect(useUiPreferences.getState().values[PREF_KEY_ARTIFACTS_SHOW_AT_TURN_END]).toBe("1");
  });

  it("提醒开关和产物栏齿轮读写同一份设置", () => {
    render(<ArtifactDisplaySettings />);

    fireEvent.click(toggle(PEEK));
    expect(useArtifactOutputStore.getState().reminders).toEqual({ peek: false, badge: true });

    // 齿轮那边改了，设置页跟着变。
    act(() => useArtifactOutputStore.getState().setReminders({ badge: false }));
    expect(toggle(BADGE)).toHaveAttribute("aria-checked", "false");
  });

  it("右侧产物栏关掉时两个提醒开关不可点，数值保留", () => {
    useUiPreferences.setState({ values: { [PREF_KEY_ARTIFACTS_SHOW_IN_SIDEBAR]: "0" } });
    render(<ArtifactDisplaySettings />);

    expect(screen.getByTestId("artifact-reminder-rows")).toHaveAttribute("aria-disabled", "true");
    expect(toggle(PEEK)).toBeDisabled();
    expect(toggle(BADGE)).toBeDisabled();
    expect(toggle(TURN_END)).not.toBeDisabled();
    expect(useArtifactOutputStore.getState().reminders).toEqual({ peek: true, badge: true });
  });

  it("设置搜索能搜到这一组", () => {
    expect(SETTINGS_SEARCH_SECTIONS["general.chat"]).toContain("general.chat.artifacts.title");
    expect(SETTINGS_SEARCH_SECTIONS["general.chat"]).toContain(
      "general.chat.artifacts.turnEnd.title",
    );
  });
});
