import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetCapabilitySnapshot,
  resetPluginIconCache,
} from "../capability-mention/catalog/capabilitySnapshotStore";
import { CHAT_CHIP_ATTR } from "../chips/chatChipMarker";
import { openPluginSurface } from "../../plugin-pages/openPluginSurface";
import { PLUGIN_CHIP_KIND, PLUGIN_CHIP_STATE_ATTR, PLUGIN_CHIP_STATUS } from "./constants";
import { PluginChipPill } from "./PluginChipPill";
import { invalidatePluginChipDecls } from "./pluginChipDecls";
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

const REF = buildPluginChipRef({ pluginId: TEST_PLUGIN_ID, chipId: TEST_CHIP_ID, label: "月报" })!;

function pill(container: HTMLElement): HTMLElement {
  const node = container.querySelector<HTMLElement>(`[${CHAT_CHIP_ATTR}="${PLUGIN_CHIP_KIND}"]`);
  if (!node) throw new Error("pill not rendered");
  return node;
}

beforeEach(() => {
  invalidatePluginChipDecls();
  vi.mocked(openPluginSurface).mockClear();
  vi.mocked(listPluginChatChips).mockResolvedValue([testDecl()]);
});

afterEach(() => {
  cleanup();
  resetCapabilitySnapshot();
  resetPluginIconCache();
});

describe("PluginChipPill", () => {
  it("可用且声明了打开方式：双击按声明打开", async () => {
    seedPlugins([testPluginRecord()]);
    const { container } = render(<PluginChipPill reference={REF} threadId="t1" />);
    expect(pill(container).textContent).toContain("月报");
    await waitFor(() => expect(listPluginChatChips).toHaveBeenCalled());
    await waitFor(() => {
      fireEvent.doubleClick(pill(container));
      expect(openPluginSurface).toHaveBeenCalledWith(
        TEST_PLUGIN_ID,
        { kind: "workspace", id: "main" },
        "t1",
      );
    });
  });

  it("插件已停用：虚线灰、双击不打开", async () => {
    seedPlugins([testPluginRecord(TEST_PLUGIN_ID, "disabled")]);
    const { container } = render(<PluginChipPill reference={REF} />);
    await waitFor(() => expect(listPluginChatChips).toHaveBeenCalled());
    await act(async () => {});
    const node = pill(container);
    expect(node.getAttribute(PLUGIN_CHIP_STATE_ATTR)).toBe(PLUGIN_CHIP_STATUS.DISABLED);
    expect(node.className).toContain("border-dashed");
    fireEvent.doubleClick(node);
    expect(openPluginSurface).not.toHaveBeenCalled();
  });

  it("声明的打开方式为 none 时双击不打开", async () => {
    seedPlugins([testPluginRecord()]);
    vi.mocked(listPluginChatChips).mockResolvedValue([
      testDecl({ open: { kind: "none", id: null } }),
    ]);
    const { container } = render(<PluginChipPill reference={REF} />);
    await waitFor(() => expect(listPluginChatChips).toHaveBeenCalled());
    await act(async () => {});
    fireEvent.doubleClick(pill(container));
    expect(openPluginSurface).not.toHaveBeenCalled();
  });
});
