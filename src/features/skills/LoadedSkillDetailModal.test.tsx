import { act, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import {
  requestAbilityFocus,
  useAbilityFocusRequestStore,
} from "../../stores/abilityFocusRequestStore";
import { LoadedSkillDetailModal } from "./LoadedSkillDetailModal";
import { useAbilityFocusRequest } from "./useAbilityFocusRequest";

const FILE_TREE_TEST_ID = "skill-detail-file-tree";

// 真组件一挂载就读目录；这里只关心包装组件选了哪一个。
vi.mock("../../components/Skills/SkillDetailModal", () => ({
  SkillDetailModal: ({ skill }: { skill: SkillInfo }) => (
    <div data-testid={FILE_TREE_TEST_ID}>{skill.source_path}</div>
  ),
}));
vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

const SEALED_UUID = "00000000-0000-4000-8000-0000000000aa";

function skill(overrides: Partial<SkillInfo> = {}): SkillInfo {
  return {
    name: "demo-local",
    description: "local demo",
    version: "1.0.0",
    enabled: true,
    is_builtin: false,
    source: "upload",
    source_path: "C:/skills/demo-local",
    installed_at: 0,
    last_used_at: null,
    use_count: 0,
    ...overrides,
  };
}

const SEALED = skill({
  name: "demo-sealed",
  description: "sealed demo",
  version: "2",
  source: "enterprise_managed",
  source_path: "",
  uuid: SEALED_UUID,
  enterprise_skill_uuid: SEALED_UUID,
});

/** 顶部搜索定位：和 `SkillStore` 一样，命中的技能交给详情弹窗。 */
function FocusHarness({ skills }: { skills: SkillInfo[] }) {
  const [detail, setDetail] = useState<SkillInfo | null>(null);
  useAbilityFocusRequest({
    skills,
    skillsLoaded: true,
    onFocus: (_domain, hit) => {
      if (hit) setDetail(hit);
    },
  });
  return detail ? (
    <LoadedSkillDetailModal skill={detail} onClose={vi.fn()} onSaved={vi.fn()} />
  ) : null;
}

afterEach(() => {
  useAbilityFocusRequestStore.getState().clearRequest();
});

describe("LoadedSkillDetailModal", () => {
  it("sealed Skill 渲染名片，不渲染文件树", () => {
    render(<LoadedSkillDetailModal skill={SEALED} onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("demo-sealed")).toBeTruthy();
    expect(screen.getByText("enterprise.detail.sealedHint")).toBeTruthy();
    expect(screen.queryByTestId(FILE_TREE_TEST_ID)).toBeNull();
  });

  it("普通 Skill 照旧进 SkillDetailModal", () => {
    render(<LoadedSkillDetailModal skill={skill()} onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByTestId(FILE_TREE_TEST_ID)).toHaveTextContent("C:/skills/demo-local");
    expect(screen.queryByText("enterprise.detail.sealedHint")).toBeNull();
  });

  it("顶部搜索定位到 sealed Skill：打开名片而不是读目录", () => {
    render(<FocusHarness skills={[skill(), SEALED]} />);
    act(() => requestAbilityFocus("skill", "demo-sealed"));
    expect(screen.getByText("enterprise.detail.sealedHint")).toBeTruthy();
    expect(screen.getByText(SEALED_UUID)).toBeTruthy();
    expect(screen.queryByTestId(FILE_TREE_TEST_ID)).toBeNull();
  });
});
