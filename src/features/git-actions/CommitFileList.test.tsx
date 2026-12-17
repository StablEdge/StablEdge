import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GitChange } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_OPEN_WITH } from "../open-with/openWithConstants";
import { emptyPrefs, serializeOpenWithPrefs } from "../open-with/openWithPrefs";

const openChatFile = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const invokeCmd = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count === undefined ? key : `${key}:${options.count}`,
    i18n: { language: "en-US" },
  }),
}));
vi.mock("../chat-peek/openFromChat", () => ({ openChatFile }));
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("./gitActionsStore", () => ({ useGitActionsStore: { setState: vi.fn() } }));
vi.mock("./forgeStore", () => ({ useForgeStore: { getState: () => ({}) } }));

import { CommitFileList } from "./CommitFileList";
import { useGitPublishStore } from "./gitPublishStore";

const ROOT = "D:\\proj";
const now = Date.now();
const CHANGES: GitChange[] = [
  { path: `${ROOT}\\src\\a.ts`, status: "modified", mtime_ms: now },
  { path: `${ROOT}\\README.md`, status: "modified", mtime_ms: null },
  { path: `${ROOT}\\src-tauri\\target\\x.o`, status: "untracked", mtime_ms: now },
  { path: `${ROOT}\\src-tauri\\target\\y.o`, status: "untracked", mtime_ms: now },
];

function renderList() {
  render(
    <CommitFileList
      root={ROOT}
      changes={CHANGES}
      draft={useGitPublishStore.getState().drafts[ROOT.toLowerCase().replace(/\\/g, "/")]}
      readOnly={false}
      onOpenFile={vi.fn()}
    />,
  );
}

beforeEach(() => {
  useGitPublishStore.setState({ drafts: {} });
  useUiPreferences.setState({ values: {} });
  openChatFile.mockClear();
  invokeCmd.mockClear();
});

describe("CommitFileList", () => {
  it("按时间分组；产物单独折叠在最后，「全选」不含产物", () => {
    renderList();
    const groups = screen.getAllByTestId("git-commit-group").map((g) => g.dataset.group);
    expect(groups).toEqual(["today", "unknown"]);
    expect(screen.getByText("gitActions.commit.selectAll:2")).toBeInTheDocument();
    expect(screen.getByText("gitActions.commit.artifacts:2")).toBeInTheDocument();
    // 产物区默认折叠：只渲染两个普通文件行。
    expect(screen.getAllByTestId("git-commit-file")).toHaveLength(2);

    fireEvent.click(screen.getByTestId("git-commit-artifacts-toggle"));
    const artifactGroup = screen
      .getAllByTestId("git-commit-group")
      .find((g) => g.dataset.group === "src-tauri/target");
    expect(artifactGroup).toBeDefined();
    // 产物目录本身也默认折叠，避免一次渲染上万行。
    expect(screen.getAllByTestId("git-commit-file")).toHaveLength(2);
  });

  it("切到按目录分组，仓库根散文件排最后", () => {
    renderList();
    fireEvent.click(screen.getByTestId("git-commit-mode-folder"));
    const groups = screen.getAllByTestId("git-commit-group").map((g) => g.dataset.group);
    expect(groups).toEqual(["src", ""]);
    fireEvent.click(screen.getByTestId("git-commit-mode-time"));
  });

  it("点文件名按「默认打开方式」打开：默认进编辑器，设为系统默认时交给系统", () => {
    renderList();
    fireEvent.click(screen.getByTitle(`${ROOT}\\src\\a.ts`));
    expect(openChatFile).toHaveBeenCalledWith(`${ROOT}\\src\\a.ts`, {
      range: undefined,
      direct: true,
    });

    useUiPreferences.setState({
      values: {
        [PREF_KEY_OPEN_WITH]: serializeOpenWithPrefs({ ...emptyPrefs(), exts: { ts: "system" } }),
      },
    });
    fireEvent.click(screen.getByTitle(`${ROOT}\\src\\a.ts`));
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_OPEN_PATH, { path: `${ROOT}\\src\\a.ts` });
    expect(openChatFile).toHaveBeenCalledTimes(1);
  });

  it("产物区勾选框一次勾上全部产物", () => {
    renderList();
    fireEvent.click(screen.getByTestId("git-commit-artifacts-check"));
    const draft = Object.values(useGitPublishStore.getState().drafts)[0];
    expect(draft?.checked).toEqual({
      [`${ROOT}\\src-tauri\\target\\x.o`]: true,
      [`${ROOT}\\src-tauri\\target\\y.o`]: true,
    });
  });
});
