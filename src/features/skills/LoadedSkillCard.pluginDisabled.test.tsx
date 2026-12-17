import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import { skillDisabledPluginId, skillSyncErrorCode } from "../../components/Skills/skillTypes";
import { ERROR_CODE } from "../../platform/errorCodes";
import { useAbilityFocusRequestStore } from "../../stores/abilityFocusRequestStore";
import { LoadedSkillCard } from "./LoadedSkillCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

const PLUGIN_ID = "com.example.board";
const PLUGIN_DISABLED_ERROR = `${ERROR_CODE.SKILL_PLUGIN_DISABLED}: plugin not enabled`;

const pluginSkill: SkillInfo = {
  name: `plugin.${PLUGIN_ID}`,
  description: "board",
  version: "",
  enabled: true,
  is_builtin: false,
  source: "plugin",
  scope_type: "plugin",
  scope_id: PLUGIN_ID,
  source_path: `C:/skills/plugins/${PLUGIN_ID}`,
  installed_at: 0,
  last_used_at: null,
  use_count: 0,
};

function renderCard(skill: SkillInfo, onToggle = vi.fn()) {
  const view = render(<LoadedSkillCard skill={skill} onToggle={onToggle} onDelete={vi.fn()} />);
  return { ...view, onToggle };
}

beforeEach(() => {
  useAbilityFocusRequestStore.getState().clearRequest();
});

describe("LoadedSkillCard：所属插件未启用", () => {
  it("角标悬停显示「所属插件未启用」并给「去启用插件」，不显示解析失败与禁用按钮", () => {
    const { container } = renderCard({ ...pluginSkill, sync_error: PLUGIN_DISABLED_ERROR });
    const badge = screen.getByTestId("skill-unavailable-badge");
    expect(badge).toHaveTextContent("status.unavailable");
    // 有意的交互变化：原因从描述区的红字换到角标的悬停提示。
    expect(screen.getByTitle("status.pluginDisabled")).toBe(badge);
    expect(screen.queryByText("status.pluginDisabled")).toBeNull();
    expect(container.querySelector(".text-danger")).toBeNull();
    expect(badge).toHaveClass("bg-warning-soft", "text-warning");
    expect(badge).not.toHaveClass("bg-danger-soft", "text-danger");
    expect(screen.queryByText("status.unavailableHint")).toBeNull();
    expect(screen.getByText("action.enablePlugin")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("点「去启用插件」投递插件定位请求，不触发技能开关", () => {
    const { onToggle } = renderCard({ ...pluginSkill, sync_error: PLUGIN_DISABLED_ERROR });
    fireEvent.click(screen.getByTestId("skill-enable-plugin"));
    expect(useAbilityFocusRequestStore.getState().request).toEqual({
      kind: "plugin",
      id: PLUGIN_ID,
    });
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("其它不可用原因仍显示解析失败提示与原按钮", () => {
    renderCard({ ...pluginSkill, sync_error: "SKILL_MD_NOT_DISCOVERED" });
    expect(screen.getByText("status.unavailableHint")).toBeTruthy();
    const badge = screen.getByTestId("skill-unavailable-badge");
    expect(badge).toHaveClass("bg-danger-soft", "text-danger");
    expect(badge).toHaveAttribute("title", "SKILL_MD_NOT_DISCOVERED");
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByText("action.enablePlugin")).toBeNull();
  });

  it("插件启用后数据刷新（sync_error 清空），卡片恢复正常", () => {
    const { rerender } = renderCard({ ...pluginSkill, sync_error: PLUGIN_DISABLED_ERROR });
    rerender(
      <LoadedSkillCard
        skill={{ ...pluginSkill, sync_error: "" }}
        onToggle={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("skill-unavailable-badge")).toBeNull();
    expect(screen.queryByText("status.pluginDisabled")).toBeNull();
    expect(screen.queryByText("action.enablePlugin")).toBeNull();
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true");
  });
});

describe("skillDisabledPluginId", () => {
  it("取原因码前缀", () => {
    expect(skillSyncErrorCode({ sync_error: PLUGIN_DISABLED_ERROR })).toBe(
      ERROR_CODE.SKILL_PLUGIN_DISABLED,
    );
    expect(skillSyncErrorCode({ sync_error: "" })).toBe("");
  });

  it("优先用 scope_id，缺字段时按 plugin.<id> 名字反推", () => {
    expect(skillDisabledPluginId({ ...pluginSkill, sync_error: PLUGIN_DISABLED_ERROR })).toBe(
      PLUGIN_ID,
    );
    expect(
      skillDisabledPluginId({
        name: pluginSkill.name,
        sync_error: PLUGIN_DISABLED_ERROR,
      }),
    ).toBe(PLUGIN_ID);
  });

  it("其它原因或无原因返回 null", () => {
    expect(skillDisabledPluginId({ ...pluginSkill, sync_error: "SKILL_MD_YAML_INVALID: x" })).toBe(
      null,
    );
    expect(skillDisabledPluginId({ ...pluginSkill, sync_error: "" })).toBe(null);
  });
});
