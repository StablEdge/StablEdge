import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import type { ArtifactItem } from "./types";

vi.mock("./ArtifactTile", () => ({
  ARTIFACT_TILE_ATTR: "data-artifact-tile",
  ArtifactTile: ({ item }: { item: ArtifactItem }) => (
    <div role="button" tabIndex={0} data-artifact-tile="" data-testid="tile">
      {item.fileName}
    </div>
  ),
}));

import { ArtifactStrip } from "./ArtifactStrip";
import { ARTIFACT_STRIP_STEP_PX } from "./galleryConstants";

const ITEMS: ArtifactItem[] = ["a.png", "b.md", "c.xlsx", "d.pdf", "e.html", "f.py"].map(
  (fileName, index) => ({ id: `o${index}`, fileName, storedPath: `x/${fileName}`, fileSize: 1 }),
);

const scrollBy = vi.fn();
const scrollIntoView = vi.fn();
const PATCHED = ["scrollBy", "scrollIntoView"] as const;
const originals = new Map<string, PropertyDescriptor | undefined>();

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  scrollBy.mockReset();
  scrollIntoView.mockReset();
  for (const name of PATCHED) {
    originals.set(name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
  }
  Object.defineProperty(HTMLElement.prototype, "scrollBy", {
    configurable: true,
    value: scrollBy,
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: scrollIntoView,
  });
});

afterEach(() => {
  // jsdom 原型上不一定有这两个方法：有就原样还回去，没有就删掉，不留给别的用例。
  for (const name of PATCHED) {
    const original = originals.get(name);
    if (original) Object.defineProperty(HTMLElement.prototype, name, original);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
  }
  originals.clear();
});

function setScroll(el: HTMLElement, { left, client, width }: Record<string, number>) {
  Object.defineProperty(el, "scrollLeft", { configurable: true, writable: true, value: left });
  Object.defineProperty(el, "clientWidth", { configurable: true, value: client });
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: width });
  fireEvent.scroll(el);
}

describe("ArtifactStrip", () => {
  it("是带名字、可聚焦的列表，每个产物一项", () => {
    render(<ArtifactStrip items={ITEMS} label="本轮产物" />);
    const list = screen.getByRole("list", { name: "本轮产物" });
    expect(list).toHaveAttribute("tabindex", "0");
    expect(screen.getAllByRole("listitem")).toHaveLength(ITEMS.length);
  });

  it("焦点在小块上时左右键移到相邻一块并滚进可视区，Home / End 到两头，到头不越界", () => {
    render(<ArtifactStrip items={ITEMS} label="本轮产物" />);
    const tiles = screen.getAllByTestId("tile");
    tiles[0].focus();

    fireEvent.keyDown(tiles[0], { key: "ArrowRight" });
    expect(tiles[1]).toHaveFocus();
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest", inline: "nearest" });

    fireEvent.keyDown(tiles[1], { key: "ArrowLeft" });
    expect(tiles[0]).toHaveFocus();
    fireEvent.keyDown(tiles[0], { key: "ArrowLeft" });
    expect(tiles[0]).toHaveFocus();

    fireEvent.keyDown(tiles[0], { key: "End" });
    expect(tiles[ITEMS.length - 1]).toHaveFocus();
    fireEvent.keyDown(tiles[ITEMS.length - 1], { key: "ArrowRight" });
    expect(tiles[ITEMS.length - 1]).toHaveFocus();
    fireEvent.keyDown(tiles[ITEMS.length - 1], { key: "Home" });
    expect(tiles[0]).toHaveFocus();
  });

  it("焦点在条本身时左右键按一块的距离滚动", () => {
    render(<ArtifactStrip items={ITEMS} label="本轮产物" />);
    const list = screen.getByRole("list");
    list.focus();
    fireEvent.keyDown(list, { key: "ArrowRight" });
    expect(scrollBy).toHaveBeenLastCalledWith({ left: ARTIFACT_STRIP_STEP_PX, behavior: "smooth" });
    fireEvent.keyDown(list, { key: "ArrowLeft" });
    expect(scrollBy).toHaveBeenLastCalledWith({
      left: -ARTIFACT_STRIP_STEP_PX,
      behavior: "smooth",
    });
    expect(list).toHaveFocus();
  });

  it("放得下时没有箭头；超出时按滚动位置出左右箭头，点箭头翻一屏", () => {
    render(<ArtifactStrip items={ITEMS} label="本轮产物" />);
    const list = screen.getByRole("list");
    expect(screen.queryByRole("button", { name: "向左滚动" })).toBeNull();
    expect(screen.queryByRole("button", { name: "向右滚动" })).toBeNull();

    setScroll(list, { left: 0, client: 744, width: 1106 });
    expect(screen.queryByRole("button", { name: "向左滚动" })).toBeNull();
    const right = screen.getByRole("button", { name: "向右滚动" });
    expect(right).toHaveAttribute("tabindex", "-1");
    fireEvent.click(right);
    expect(scrollBy).toHaveBeenLastCalledWith({
      left: 744 - ARTIFACT_STRIP_STEP_PX,
      behavior: "smooth",
    });

    setScroll(list, { left: 362, client: 744, width: 1106 });
    expect(screen.queryByRole("button", { name: "向右滚动" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "向左滚动" }));
    expect(scrollBy).toHaveBeenLastCalledWith({
      left: -(744 - ARTIFACT_STRIP_STEP_PX),
      behavior: "smooth",
    });

    setScroll(list, { left: 100, client: 744, width: 1106 });
    expect(screen.getByRole("button", { name: "向左滚动" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "向右滚动" })).toBeInTheDocument();
  });

  it("可视区比一块还窄时，箭头至少滚一块", () => {
    render(<ArtifactStrip items={ITEMS} label="本轮产物" />);
    const list = screen.getByRole("list");
    setScroll(list, { left: 0, client: 120, width: 1106 });
    fireEvent.click(screen.getByRole("button", { name: "向右滚动" }));
    expect(scrollBy).toHaveBeenLastCalledWith({ left: ARTIFACT_STRIP_STEP_PX, behavior: "smooth" });
  });
});
