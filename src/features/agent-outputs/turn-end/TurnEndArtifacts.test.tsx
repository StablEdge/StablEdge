import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number; n?: number }) => {
      const value = options?.count ?? options?.n;
      return value === undefined ? key : `${key}:${value}`;
    },
  }),
}));
// 卡片本身（缩略图、菜单、宿主调用）另有单测，这里只看轮末列哪些文件、怎么排。
vi.mock("../ArtifactPreviewCard", () => ({
  ArtifactPreviewCard: ({ item }: { item: { fileName: string } }) => (
    <div data-testid="output-file-card" data-variant="preview">
      {item.fileName}
    </div>
  ),
}));
vi.mock("../ArtifactTile", () => ({
  ARTIFACT_TILE_ATTR: "data-artifact-tile",
  ArtifactTile: ({ item }: { item: { fileName: string } }) => (
    <div data-testid="output-file-card" data-variant="tile" data-artifact-tile="" tabIndex={0}>
      {item.fileName}
    </div>
  ),
}));

import { useArtifactOutputStore } from "../../../stores/artifactOutputStore";
import { useChatStore, type AgentFileOutput } from "../../../stores/chatStore";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import {
  PREF_KEY_ARTIFACTS_SHOW_AT_TURN_END,
  PREF_KEY_ARTIFACTS_SHOW_IN_SIDEBAR,
} from "../artifactDisplayPrefs";
import { TurnEndArtifacts } from "./TurnEndArtifacts";

const THREAD = "thread-a";
const TURN = "turn-1";

function output(name: string, turnId: string): AgentFileOutput {
  return {
    file_name: name,
    stored_path: `D:/out/${name}`,
    file_size: 1,
    turnId,
    title: name,
    description: "",
    source: "generated",
    primary: true,
  };
}

function seedOutputs(outputs: AgentFileOutput[]) {
  useChatStore.setState({ fileOutputsByThread: { [THREAD]: outputs } });
}

const cards = () => screen.queryAllByTestId("output-file-card").map((el) => el.textContent);

const PANEL_INITIAL = useArtifactOutputStore.getState();

beforeEach(() => {
  useUiPreferences.setState({ values: {} });
});

afterEach(() => {
  useChatStore.setState({ fileOutputsByThread: {} });
  useUiPreferences.setState({ values: {} });
  useArtifactOutputStore.setState({
    panelOpen: PANEL_INITIAL.panelOpen,
    panelOwner: PANEL_INITIAL.panelOwner,
    panelFilter: PANEL_INITIAL.panelFilter,
    panelSection: PANEL_INITIAL.panelSection,
  });
});

describe("TurnEndArtifacts", () => {
  it("只列出本轮的文件，别的轮次的不出现", () => {
    seedOutputs([output("a.png", TURN), output("b.md", "turn-2"), output("c.docx", TURN)]);
    render(<TurnEndArtifacts threadId={THREAD} turnId={TURN} />);

    expect(cards()).toEqual(["a.png", "c.docx"]);
  });

  it("本轮没有文件或没有对话 id 时不渲染", () => {
    seedOutputs([output("b.md", "turn-2")]);
    const { rerender } = render(<TurnEndArtifacts threadId={THREAD} turnId={TURN} />);
    expect(screen.queryByTestId("turn-end-artifacts")).toBeNull();

    rerender(<TurnEndArtifacts threadId={null} turnId={TURN} />);
    expect(screen.queryByTestId("turn-end-artifacts")).toBeNull();
  });

  it("设置关掉「每轮结束处显示」后隐藏，重新打开后恢复", () => {
    seedOutputs([output("a.png", TURN)]);
    useUiPreferences.setState({ values: { [PREF_KEY_ARTIFACTS_SHOW_AT_TURN_END]: "0" } });
    render(<TurnEndArtifacts threadId={THREAD} turnId={TURN} />);
    expect(screen.queryByTestId("turn-end-artifacts")).toBeNull();

    act(() => {
      useUiPreferences.setState({ values: { [PREF_KEY_ARTIFACTS_SHOW_AT_TURN_END]: "1" } });
    });
    expect(cards()).toEqual(["a.png"]);
  });

  it("流式中新到的文件立刻追加", () => {
    seedOutputs([output("a.png", TURN)]);
    render(<TurnEndArtifacts threadId={THREAD} turnId={TURN} />);

    act(() => seedOutputs([output("a.png", TURN), output("b.pdf", TURN)]));
    expect(cards()).toEqual(["a.png", "b.pdf"]);
  });

  it("多个文件全部放进横向缩略图条，不再折叠，表头写「共 N 个」", () => {
    const names = ["1.md", "2.md", "3.md", "4.md", "5.md"];
    seedOutputs(names.map((name) => output(name, TURN)));
    render(<TurnEndArtifacts threadId={THREAD} turnId={TURN} />);

    expect(cards()).toEqual(names);
    const gallery = screen.getByTestId("artifact-turn-gallery");
    expect(screen.getByRole("list", { name: "turn.stripLabel" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(names.length);
    expect(gallery).toHaveTextContent("turn.summaryTitle");
    expect(screen.getByText(`turn.summaryCount:${names.length}`)).toBeInTheDocument();
    expect(screen.queryByText(/turn\.expandRest/)).toBeNull();
    expect(screen.queryByText("turn.collapse")).toBeNull();
  });

  it("本轮只有一张图片时是单张大图卡，没有表头和缩略图条", () => {
    seedOutputs([output("a.png", TURN)]);
    render(<TurnEndArtifacts threadId={THREAD} turnId={TURN} />);

    expect(screen.getByTestId("output-file-card")).toHaveAttribute("data-variant", "preview");
    expect(screen.queryByTestId("artifact-turn-gallery")).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("只有一个非图片文件时仍用缩略图条", () => {
    seedOutputs([output("b.md", TURN)]);
    render(<TurnEndArtifacts threadId={THREAD} turnId={TURN} />);

    expect(screen.getByTestId("output-file-card")).toHaveAttribute("data-variant", "tile");
    expect(screen.getByText("turn.summaryCount:1")).toBeInTheDocument();
  });

  it("「在产物栏查看」打开产物栏的本对话视图", () => {
    seedOutputs([output("a.png", TURN), output("b.md", TURN)]);
    render(<TurnEndArtifacts threadId={THREAD} turnId={TURN} />);

    fireEvent.click(screen.getByRole("button", { name: "turn.openPanel" }));
    const state = useArtifactOutputStore.getState();
    expect(state.panelOpen).toBe(true);
    expect(state.panelFilter).toBe("thread");
    expect(state.panelSection).toBe("artifacts");
  });

  it("设置关掉「在右侧产物栏显示」时不出「在产物栏查看」，缩略图条照常", () => {
    seedOutputs([output("a.png", TURN), output("b.md", TURN)]);
    useUiPreferences.setState({ values: { [PREF_KEY_ARTIFACTS_SHOW_IN_SIDEBAR]: "0" } });
    render(<TurnEndArtifacts threadId={THREAD} turnId={TURN} />);

    expect(screen.queryByRole("button", { name: "turn.openPanel" })).toBeNull();
    expect(cards()).toEqual(["a.png", "b.md"]);
  });
});
