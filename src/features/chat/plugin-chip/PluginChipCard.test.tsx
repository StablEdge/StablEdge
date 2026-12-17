import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetCapabilitySnapshot,
  resetPluginIconCache,
} from "../capability-mention/catalog/capabilitySnapshotStore";
import { useComposerChipCard } from "../chips/useComposerChipCard";
import { PLUGIN_CHIP_I18N } from "./constants";
import { PluginChipPill } from "./PluginChipPill";
import { invalidatePluginChipDecls } from "./pluginChipDecls";
import { createPluginChipFromRef } from "./pluginChipElement";
import { listPluginChatChips } from "./pluginChipHost";
import { buildPluginChipRef } from "./pluginChipRef";
import {
  seedPlugins,
  testDecl,
  testPluginRecord,
  TEST_CHIP_ID,
  TEST_PLUGIN_ID,
} from "./pluginChipTestFixtures";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../../i18n/t", () => ({ tChat: (key: string) => key }));
vi.mock("../../plugin-pages/openPluginSurface", () => ({
  openPluginSurface: vi.fn(() => Promise.resolve(true)),
}));
vi.mock("./pluginChipHost", () => ({
  resolvePluginChip: vi.fn(),
  listPluginChatChips: vi.fn(() => Promise.resolve([])),
}));

const CARD_TEST_ID = "plugin-chip-card";

function ref(overrides: { verified?: boolean; pluginName?: string } = {}) {
  return buildPluginChipRef({
    pluginId: TEST_PLUGIN_ID,
    chipId: TEST_CHIP_ID,
    label: "月报",
    title: "月度报告",
    ...overrides,
  })!;
}

/** 输入框：命令式包裹 + 事件委托的悬停卡（同 ChatInput 的接法）。 */
function ComposerHarness({ chip }: { chip: HTMLElement }) {
  const editableRef = useRef<HTMLDivElement>(null);
  const card = useComposerChipCard(editableRef);
  return (
    <>
      <div
        ref={(el) => {
          editableRef.current = el;
          if (el && !el.contains(chip)) el.append(chip);
        }}
        onMouseOver={card.onMouseOver}
        onMouseOut={card.onMouseOut}
        onClick={card.pinFromClick}
      />
      {card.popover}
    </>
  );
}

async function settle(): Promise<void> {
  await waitFor(() => expect(listPluginChatChips).toHaveBeenCalled());
  await act(async () => {});
}

beforeEach(() => {
  invalidatePluginChipDecls();
  seedPlugins([testPluginRecord()]);
  vi.mocked(listPluginChatChips).mockReset();
  vi.mocked(listPluginChatChips).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  resetCapabilitySnapshot();
  resetPluginIconCache();
  document.body.innerHTML = "";
});

describe("输入框里的插件包裹悬停卡", () => {
  it("单击包裹弹出与气泡同款的卡：标题、说明、插件名、发布者、未验证、状态", async () => {
    vi.mocked(listPluginChatChips).mockResolvedValue([
      testDecl({ verified: false, publisher: "示例发布者" }),
    ]);
    const chip = createPluginChipFromRef(ref(), { iconDataUrl: null, verified: false });
    render(<ComposerHarness chip={chip} />);
    expect(chip.title).toBe("");
    fireEvent.click(chip);
    await settle();
    const card = screen.getByTestId(CARD_TEST_ID);
    expect(card).toHaveTextContent("月度报告");
    expect(card).toHaveTextContent("本月数据");
    expect(card).toHaveTextContent("示例插件");
    expect(card).toHaveTextContent(PLUGIN_CHIP_I18N.CARD_PUBLISHER);
    expect(card).toHaveTextContent("示例发布者");
    expect(card).toHaveTextContent(PLUGIN_CHIP_I18N.UNVERIFIED);
    expect(card).toHaveTextContent(PLUGIN_CHIP_I18N.STATUS_OK);
  });

  it("插件已停用、拿不到声明：未验证与插件名用引用里放入时记下的值", async () => {
    seedPlugins([testPluginRecord(TEST_PLUGIN_ID, "disabled")]);
    const reference = ref({ verified: false, pluginName: "放入时的名字" });
    const chip = createPluginChipFromRef(reference, { iconDataUrl: null, verified: false });
    render(<ComposerHarness chip={chip} />);
    fireEvent.click(chip);
    await settle();
    const card = screen.getByTestId(CARD_TEST_ID);
    expect(card).toHaveTextContent(PLUGIN_CHIP_I18N.UNVERIFIED);
    expect(card).toHaveTextContent("放入时的名字");
    expect(card).toHaveTextContent(PLUGIN_CHIP_I18N.STATUS_DISABLED);
    expect(card).not.toHaveTextContent(PLUGIN_CHIP_I18N.CARD_PUBLISHER);
  });
});

describe("气泡里的插件包裹悬停卡", () => {
  it("声明加载前就按 metadata 画「未验证」；声明到了以最新值为准", async () => {
    let resolveList: (list: ReturnType<typeof testDecl>[]) => void = () => undefined;
    vi.mocked(listPluginChatChips).mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    const { container } = render(<PluginChipPill reference={ref({ verified: false })} />);
    expect(container.textContent).toContain(PLUGIN_CHIP_I18N.UNVERIFIED);
    await act(async () => resolveList([testDecl({ verified: true })]));
    await waitFor(() => expect(container.textContent).not.toContain(PLUGIN_CHIP_I18N.UNVERIFIED));
  });

  it("没有发布者时不显示发布者行", async () => {
    vi.mocked(listPluginChatChips).mockResolvedValue([testDecl()]);
    const { container } = render(<PluginChipPill reference={ref()} />);
    await settle();
    fireEvent.click(container.querySelector("[role=button]")!);
    const card = await screen.findByTestId(CARD_TEST_ID);
    expect(card).toHaveTextContent("示例插件");
    expect(card).not.toHaveTextContent(PLUGIN_CHIP_I18N.CARD_PUBLISHER);
  });
});
