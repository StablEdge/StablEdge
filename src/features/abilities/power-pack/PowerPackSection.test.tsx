import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAbilityFocusRequestStore } from "../../../stores/abilityFocusRequestStore";
import { resetPowerPackStore } from "../../chat/power-pack/powerPackStore";
import { PowerPackSection } from "./PowerPackSection";

const mocks = vi.hoisted(() => ({ list: vi.fn() }));

vi.mock("../../../platform/powerPack", () => ({ listPowerPacks: mocks.list }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("PowerPackSection 撞名指引", () => {
  beforeEach(() => {
    mocks.list.mockReset();
    resetPowerPackStore();
    useAbilityFocusRequestStore.getState().clearRequest();
  });

  it("说明下面多一行 Skill 合集与能力合集的区别", async () => {
    mocks.list.mockResolvedValue([]);
    render(<PowerPackSection />);
    expect(screen.getByText("powerPack.intro")).toBeInTheDocument();
    expect(screen.getByText("powerPack.bundleHint")).toBeInTheDocument();
    await screen.findByText("powerPack.empty.title");
  });

  it("空状态按钮把用户带到「已装载 › Skills」：发出 skill 域、id 为空的聚焦请求", async () => {
    mocks.list.mockResolvedValue([]);
    render(<PowerPackSection />);
    fireEvent.click(await screen.findByRole("button", { name: "powerPack.empty.goSkills" }));
    expect(useAbilityFocusRequestStore.getState().request).toEqual({ kind: "skill", id: "" });
  });
});
