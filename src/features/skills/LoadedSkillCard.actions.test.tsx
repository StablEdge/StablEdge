import { fireEvent, render, screen } from "@testing-library/react";
import type { PointerEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import { LoadedSkillCard } from "./LoadedSkillCard";
import { useSkillDragStore } from "./skillDrop";
import { useSkillCardDrag } from "./useSkillCardDrag";

vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
    i18n: { language: "zh-CN" },
  }),
}));

const NAME = "demo-skill";
const TOGGLE_LABEL = `cli.card.toggle:${JSON.stringify({ name: NAME })}`;
const MORE_LABEL = `cli.card.more:${JSON.stringify({ name: NAME })}`;
const DRAG_UUID = "00000000-0000-4000-8000-000000000001";

function skill(overrides: Partial<SkillInfo> = {}): SkillInfo {
  return {
    name: NAME,
    uuid: DRAG_UUID,
    description: "demo",
    version: "1.0.0",
    enabled: true,
    is_builtin: false,
    source: "upload",
    source_path: `C:/skills/${NAME}`,
    installed_at: 0,
    last_used_at: null,
    use_count: 0,
    ...overrides,
  };
}

function renderCard(overrides: Partial<SkillInfo> = {}) {
  const handlers = { onToggle: vi.fn(), onDelete: vi.fn(), onOpen: vi.fn() };
  render(<LoadedSkillCard skill={skill(overrides)} {...handlers} />);
  return handlers;
}

async function openMenu() {
  fireEvent.click(screen.getByRole("button", { name: MORE_LABEL }));
  return screen.findByRole("menu");
}

/** 和 `SelectableLoadedSkill` 一样：外层按下交给 `useSkillCardDrag.start`。 */
function DragHarness() {
  const drag = useSkillCardDrag({ bundles: [], onDrop: vi.fn() });
  return (
    <div onPointerDown={(event: PointerEvent<HTMLElement>) => drag.start(DRAG_UUID, event)}>
      <LoadedSkillCard skill={skill()} onToggle={vi.fn()} onDelete={vi.fn()} onOpen={vi.fn()} />
    </div>
  );
}

const originalElementFromPoint = document.elementFromPoint;

function pressAndMove(target: HTMLElement) {
  document.elementFromPoint = vi.fn(() => null);
  fireEvent.pointerDown(target, { button: 0, clientX: 0, clientY: 0 });
  fireEvent.pointerMove(window, { clientX: 40, clientY: 40 });
}

afterEach(() => {
  fireEvent.pointerUp(window);
  useSkillDragStore.setState({ drag: null });
  document.elementFromPoint = originalElementFromPoint;
});

describe("LoadedSkillCard：开关与 ⋯", () => {
  it("开关切换启用状态，不触发 onOpen", () => {
    const { onToggle, onOpen } = renderCard();
    const toggle = screen.getByRole("switch", { name: TOGGLE_LABEL });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    fireEvent.keyDown(toggle, { key: "Enter" });
    expect(onToggle).toHaveBeenCalledWith(NAME, false);
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.queryByText("action.disable")).toBeNull();
  });

  it("⋯ 里只有标红的「卸载」，点了调 onDelete，不触发 onOpen", async () => {
    const { onDelete, onOpen } = renderCard({ enabled: false });
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    await openMenu();
    const items = screen.getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual(["action.uninstall"]);
    fireEvent.click(items[0]);
    expect(onDelete).toHaveBeenCalledWith(NAME);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("点卡片本身仍打开详情", () => {
    const { onOpen } = renderCard();
    fireEvent.click(screen.getByRole("button", { name: NAME }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("内置 Skill 有开关、没有 ⋯", () => {
    renderCard({ source: "builtin", is_builtin: true });
    expect(screen.getByRole("switch")).toBeTruthy();
    expect(screen.queryByRole("button", { name: MORE_LABEL })).toBeNull();
  });

  it("插件携带的 Skill 有开关、没有 ⋯", () => {
    renderCard({ source: "plugin", scope_type: "plugin", scope_id: "com.example.demo" });
    expect(screen.getByRole("switch")).toBeTruthy();
    expect(screen.queryByRole("button", { name: MORE_LABEL })).toBeNull();
  });

  it("sealed Skill 不显示开关，⋯ 里只有「卸载」", async () => {
    renderCard({ source: "enterprise_managed", source_path: "" });
    expect(screen.queryByRole("switch")).toBeNull();
    await openMenu();
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "action.uninstall",
    ]);
  });

  it("sealed Skill 点卡片也调 onOpen（由详情包装组件开名片）", () => {
    const { onOpen } = renderCard({ source: "enterprise_managed", source_path: "" });
    fireEvent.click(screen.getByRole("button", { name: NAME }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

describe("LoadedSkillCard：拖拽忽略开关与 ⋯", () => {
  it("在开关上按下拖动不开始拖", () => {
    render(<DragHarness />);
    pressAndMove(screen.getByRole("switch"));
    expect(useSkillDragStore.getState().drag).toBeNull();
  });

  it("在 ⋯ 上按下拖动不开始拖", () => {
    render(<DragHarness />);
    pressAndMove(screen.getByRole("button", { name: MORE_LABEL }));
    expect(useSkillDragStore.getState().drag).toBeNull();
  });

  it("对照：在卡片本身按下拖动会开始拖", () => {
    render(<DragHarness />);
    pressAndMove(screen.getByRole("button", { name: NAME }));
    expect(useSkillDragStore.getState().drag?.skillUuids).toEqual([DRAG_UUID]);
  });
});
