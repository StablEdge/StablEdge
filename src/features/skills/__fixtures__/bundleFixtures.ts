/** 合集相关测试共用的夹具：Skill / 合集数据与「打开合集卡 ⋯ 点菜单项」。 */
import { fireEvent, screen } from "@testing-library/react";
import type { SkillInfo } from "../../../components/Skills/skillTypes";

const BUNDLE_MORE_MENU_TEST_ID = "bundle-more-menu";

export function skill(
  name: string,
  source = "upload",
  uuid: string | undefined = `u-${name}`,
): SkillInfo {
  return {
    name,
    uuid,
    description: `${name} desc`,
    version: "1.0.0",
    enabled: true,
    is_builtin: false,
    source_path: `/skills/${name}`,
    installed_at: 0,
    last_used_at: null,
    use_count: 0,
    source,
  };
}

export function bundleOf(id: string, name: string, kind: string, members: string[]) {
  return {
    bundleId: id,
    name,
    kind,
    sourceType: kind === "manual" ? "manual" : "local_directory",
    sourceRef: "",
    installedAt: 0,
    members: members.map((n) => ({ skillUuid: `u-${n}`, skillName: n })),
    enabledCount: members.length,
    memberCount: members.length,
  };
}

/** 打开第 `index` 张合集卡的 ⋯，再点名为 `label` 的菜单项。 */
export async function openBundleMenuItem(index: number, label: string | RegExp) {
  fireEvent.click(screen.getAllByTestId(BUNDLE_MORE_MENU_TEST_ID)[index]);
  fireEvent.click(await screen.findByRole("menuitem", { name: label }));
}
