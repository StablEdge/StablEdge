import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { XMarkdown } from "@ant-design/x-markdown";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { markdownComponents, markdownDomPurifyConfig } from "./markdownConfig";
import { resetPathKindCacheForTest } from "./pathKind";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_EDITOR_PANEL_HIDDEN } from "../Layout/layoutPrefs";
import {
  OPEN_WITH_PREFS_VERSION,
  PREF_KEY_OPEN_WITH,
} from "../../features/open-with/openWithConstants";
import { currentOs } from "../../features/open-with/openWithPrefs";
import {
  PATH_KIND_MISSING_TTL_MS,
  PATH_MISSING_RECHECK_LIMIT,
} from "../../features/chat/markdown-links/constants";

const invokeCmd = vi.fn();
const openFile = vi.fn(async () => undefined);
const revealRange = vi.fn();

vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../stores/editorStore", () => ({
  useEditorStore: { getState: () => ({ openFile, revealRange }) },
}));
vi.mock("../../stores/fileRevealStore", () => ({
  useFileRevealStore: { getState: () => ({ reveal: vi.fn() }) },
}));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: async () => "C:\\Users\\wna" }));

const EXISTING: Record<string, boolean> = {
  "D:\\测试\\报告.md": true,
  "D:\\测试\\报告.docx": true,
  "D:\\测试": false,
  "C:\\Users\\wna\\Desktop\\报告.md": true,
};

function renderMarkdown(content: string) {
  return render(
    <XMarkdown
      content={content}
      components={markdownComponents}
      dompurifyConfig={markdownDomPurifyConfig}
    />,
  );
}

beforeEach(() => {
  // 偏好全空会命中新安装预设（仅对话、编辑器隐藏），点击会改走临时预览窗；
  // 本文件验证的是「进内置编辑器」的路径，故显式声明编辑器栏可见。
  useUiPreferences.setState({ values: { [PREF_KEY_EDITOR_PANEL_HIDDEN]: "0" } });
  resetPathKindCacheForTest();
  invokeCmd.mockReset();
  openFile.mockClear();
  revealRange.mockClear();
  invokeCmd.mockImplementation(async (cmd: string, args: { path: string }) => {
    if (cmd !== "fs_stat") return null;
    if (!(args.path in EXISTING)) throw new Error("not found");
    return { size: 1, is_file: EXISTING[args.path] };
  });
});

describe("回复中的本机路径链接", () => {
  it("存在的文件路径渲染为链接，点击进内置编辑器并定位行", async () => {
    renderMarkdown("见 `D:\\测试\\报告.md:3`");
    const link = await screen.findByTestId("chat-path-link");
    fireEvent.click(link);
    await waitFor(() => expect(openFile).toHaveBeenCalledWith("D:\\测试\\报告.md"));
    expect(revealRange).toHaveBeenCalledWith("D:\\测试\\报告.md", 3, 3);
    expect(screen.getByTestId("file-card-open-menu")).toBeInTheDocument();
  });

  it("文件夹交给系统打开", async () => {
    renderMarkdown("目录 `D:\\测试`");
    fireEvent.click(await screen.findByTestId("chat-path-link"));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith("fs_open_path", { path: "D:\\测试" }),
    );
    expect(openFile).not.toHaveBeenCalled();
  });

  it("不存在的路径保持普通行内代码", async () => {
    renderMarkdown("见 `D:\\不存在\\a.md`");
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledWith("fs_stat", expect.anything()));
    expect(screen.queryByTestId("chat-path-link")).toBeNull();
  });

  it("Markdown 链接里的盘符路径不被 DOMPurify 剥掉", async () => {
    renderMarkdown("[报告](<D:\\测试\\报告.docx>)");
    const link = await screen.findByTestId("chat-path-link");
    expect(link).toHaveTextContent("报告");
    fireEvent.click(link);
    // docx 默认在应用内打开（拍板 §5.1）。
    await waitFor(() => expect(openFile).toHaveBeenCalledWith("D:\\测试\\报告.docx"));
  });

  it("按「打开方式」设置：docx 设成系统默认后交给系统打开", async () => {
    useUiPreferences.setState({
      values: {
        [PREF_KEY_EDITOR_PANEL_HIDDEN]: "0",
        [PREF_KEY_OPEN_WITH]: JSON.stringify({
          v: OPEN_WITH_PREFS_VERSION,
          os: currentOs(),
          categories: {},
          exts: { docx: "system" },
        }),
      },
    });
    renderMarkdown("[报告](<D:\\测试\\报告.docx>)");
    fireEvent.click(await screen.findByTestId("chat-path-link"));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith("fs_open_path", { path: "D:\\测试\\报告.docx" }),
    );
    expect(openFile).not.toHaveBeenCalled();
  });

  it("`~/` 与 `~\\` 路径展开到主目录后再 stat 与打开", async () => {
    for (const raw of ["~/Desktop/报告.md:2", "~\\Desktop\\报告.md:2"]) {
      openFile.mockClear();
      const view = renderMarkdown(`见 \`${raw}\``);
      fireEvent.click(await screen.findByTestId("chat-path-link"));
      await waitFor(() =>
        expect(openFile).toHaveBeenCalledWith("C:\\Users\\wna\\Desktop\\报告.md"),
      );
      expect(invokeCmd).toHaveBeenCalledWith(
        "fs_stat",
        expect.objectContaining({ path: "C:\\Users\\wna\\Desktop\\报告.md" }),
      );
      view.unmount();
    }
  });

  it("先提到、后创建的路径：TTL 到期后重查，文件出现就变成链接", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      renderMarkdown("见 `D:\\稍后\\新.md`");
      await vi.waitFor(() =>
        expect(invokeCmd).toHaveBeenCalledWith("fs_stat", { path: "D:\\稍后\\新.md" }),
      );
      expect(screen.queryByTestId("chat-path-link")).toBeNull();
      EXISTING["D:\\稍后\\新.md"] = true;
      await vi.advanceTimersByTimeAsync(PATH_KIND_MISSING_TTL_MS);
      await vi.waitFor(() => expect(screen.getByTestId("chat-path-link")).toBeInTheDocument());
    } finally {
      delete EXISTING["D:\\稍后\\新.md"];
      vi.useRealTimers();
    }
  });

  it("一直不存在的路径最多重查 PATH_MISSING_RECHECK_LIMIT 次", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      renderMarkdown("见 `D:\\不存在\\a.md`");
      const stats = () => invokeCmd.mock.calls.filter(([cmd]) => cmd === "fs_stat").length;
      await vi.waitFor(() => expect(stats()).toBe(1));
      for (let i = 0; i < PATH_MISSING_RECHECK_LIMIT + 2; i += 1) {
        await vi.advanceTimersByTimeAsync(PATH_KIND_MISSING_TTL_MS);
      }
      expect(stats()).toBe(1 + PATH_MISSING_RECHECK_LIMIT);
      expect(screen.queryByTestId("chat-path-link")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("普通行内代码不查询文件系统", () => {
    renderMarkdown("调用 `useState` 即可");
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});
