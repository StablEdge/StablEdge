import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../entities/chat/types";
import type { SidebarMenuEntry } from "../../../components/Layout/workspaceSidebar/SidebarContextMenu";
import { useForkMenuEntries } from "./forkMenuEntries";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const PARENT: Thread = { id: "p", title: "原对话", createdAt: 0, updatedAt: 1 };
const KID: Thread = { id: "k", title: "分叉", createdAt: 0, updatedAt: 2 };
const ANCHOR = { x: 0, y: 0 };

const keyOf = (entry: SidebarMenuEntry) => (entry ? entry.key : String(entry));

function Entries({
  threads,
  kidParents = new Map(),
  released = {},
  base,
}: {
  threads: Thread[];
  kidParents?: Map<string, string>;
  released?: Record<string, string>;
  base?: () => SidebarMenuEntry[];
}) {
  const entries = useForkMenuEntries(threads, kidParents, released, base);
  return <span data-testid="keys">{entries("k", ANCHOR).map(keyOf).join(",")}</span>;
}

describe("fork 右键菜单项（Q345）", () => {
  it("已释放且原对话还在：给「放回原对话下」；原对话不在了就不给", () => {
    const { rerender } = render(<Entries threads={[PARENT, KID]} released={{ k: "p" }} />);
    expect(screen.getByTestId("keys")).toHaveTextContent("null,forkRestore");
    rerender(<Entries threads={[KID]} released={{ k: "p" }} />);
    expect(screen.getByTestId("keys")).toHaveTextContent(/^$/);
  });

  it("挂在原对话下的子行给「释放」，并排在调用方菜单项（主从项）之前", () => {
    const base = (): SidebarMenuEntry[] => [
      { key: "masterSlave", icon: null, label: "x", onSelect: vi.fn() },
    ];
    render(<Entries threads={[PARENT, KID]} kidParents={new Map([["k", "p"]])} base={base} />);
    expect(screen.getByTestId("keys")).toHaveTextContent("null,forkRelease,masterSlave");
  });
});
