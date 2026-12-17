import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SKILL_FILE_PREVIEW_MAX_BYTES, SkillDetailModal } from "./SkillDetailModal";
import type { SkillInfo } from "./skillTypes";

const invokeCmd = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock("../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../platform/emit", () => ({ emitUiEvent: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../platform/sidecar", () => ({
  sidecarFetch: vi.fn().mockResolvedValue(undefined),
  SidecarNotReadyError: class SidecarNotReadyError extends Error {},
}));
vi.mock("../../platform/log", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
  },
}));
vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

const skill: SkillInfo = {
  id: 7,
  name: "document-review",
  custom_name: "文档审查",
  description: "Review documents",
  version: "1.0.0",
  enabled: true,
  is_builtin: false,
  source_path: "C:\\skills\\document-review",
  installed_at: 1,
  last_used_at: null,
  use_count: 3,
  source: "agent",
};

describe("SkillDetailModal", () => {
  it("uses the workspace modal surface and standard close control", async () => {
    const onClose = vi.fn();
    render(<SkillDetailModal skill={skill} onClose={onClose} onSaved={vi.fn()} />);

    const dialog = screen.getByRole("dialog", {
      name: /文档审查.*document-review.*v1\.0\.0/,
    });
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.firstElementChild).toHaveClass("w-modal-lg", "h-modal-lg");

    await waitFor(() => expect(screen.getByText("detail.empty")).toBeInTheDocument());
    expect(invokeCmd).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "detail.close" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  function fileEditor(): HTMLTextAreaElement {
    const el = document.querySelector("textarea");
    if (!el) throw new Error("file editor not rendered");
    return el;
  }

  function mockSkillFile(head: { text: string; truncated: boolean; total_size: number }) {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === "fs_list_dir") {
        return [{ name: "SKILL.md", path: "C:\\skills\\document-review\\SKILL.md", is_dir: false }];
      }
      if (cmd === "fs_read_text_head") return head;
      return [];
    });
  }

  it("reads only the head of the file and shows a notice when truncated", async () => {
    mockSkillFile({ text: "# head", truncated: true, total_size: 10 * 1024 * 1024 });
    render(<SkillDetailModal skill={skill} onClose={vi.fn()} onSaved={vi.fn()} />);

    expect(await screen.findByTestId("skill-file-truncated")).toHaveTextContent("detail.truncated");
    expect(invokeCmd).toHaveBeenCalledWith("fs_read_text_head", {
      path: "C:\\skills\\document-review\\SKILL.md",
      maxBytes: SKILL_FILE_PREVIEW_MAX_BYTES,
    });
    expect(invokeCmd).not.toHaveBeenCalledWith("fs_read_text", expect.anything());
    const editor = fileEditor();
    expect(editor.value).toBe("# head");
    // 截断后保存会把尾部写丢，只读。
    expect(editor.readOnly).toBe(true);
    expect(screen.getByRole("button", { name: "detail.save" })).toBeDisabled();
  });

  it("stays editable without a notice when the whole file fits", async () => {
    mockSkillFile({ text: "# all", truncated: false, total_size: 5 });
    render(<SkillDetailModal skill={skill} onClose={vi.fn()} onSaved={vi.fn()} />);

    await waitFor(() => expect(fileEditor().value).toBe("# all"));
    expect(screen.queryByTestId("skill-file-truncated")).not.toBeInTheDocument();
    expect(fileEditor().readOnly).toBe(false);
  });
});
