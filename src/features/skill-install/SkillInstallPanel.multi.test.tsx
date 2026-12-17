import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SkillInstallPanel } from "./SkillInstallPanel";

const platform = vi.hoisted(() => ({
  getSkillInstallContext: vi.fn(),
  previewSkillInstall: vi.fn(),
  commitSkillInstall: vi.fn(),
  commitSkillInstallMany: vi.fn(),
}));

// 宿主批量接口在宿主分支上并行实现，这里整体模拟平台模块（契约 §2「前端只 import 不实现」）。
vi.mock("../../platform/skillInstall", () => ({
  ...platform,
  toSkillInstallError: (error: unknown) => error,
}));
vi.mock("../../platform/dialog", () => ({
  pickDirectoryPath: vi.fn(async () => "C:/skills/office-kit"),
  pickFilePath: vi.fn(),
}));
vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("../../stores/abilityHighlightStore", () => ({ markAbilityInstalled: vi.fn() }));
// 进度条订阅宿主 `skill_install_progress`；这里不发进度，只给一个空的解除函数。
vi.mock("../../platform/listen", () => ({ listenHostEvent: vi.fn(async () => () => undefined) }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && "count" in opts ? `${key}:${String(opts.count)}` : key,
  }),
}));

function candidate(id: string, name: string) {
  return {
    candidate_id: id,
    relative_path: name,
    candidate_hash: `hash-${id}`,
    metadata: { name },
    files: [],
    risks: [],
  };
}

function preview(candidates: ReturnType<typeof candidate>[]) {
  return {
    preview_token: "token-1",
    expires_at: 0,
    source_type: "local_directory",
    source_hash: "src",
    source_trust: "local",
    install_root: "C:/root",
    candidates,
    risks: [],
  };
}

async function openPreview(count: number) {
  render(<SkillInstallPanel onClose={vi.fn()} />);
  fireEvent.click(screen.getByText("install.fromDirectory"));
  await screen.findByText(`install.candidates:${count}`);
}

describe("SkillInstallPanel 多选与合集", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    platform.getSkillInstallContext.mockResolvedValue({
      install_root: "C:/root",
      legacy_sources: [],
    });
  });

  it("多个候选默认全选、合集开关默认打开，合集名取来源目录名，走批量提交", async () => {
    platform.previewSkillInstall.mockResolvedValue(
      preview([candidate("a", "docx"), candidate("b", "xlsx")]),
    );
    platform.commitSkillInstallMany.mockResolvedValue({
      installed: ["docx", "xlsx"],
      bundleId: "b1",
    });
    render(<SkillInstallPanel onClose={vi.fn()} installedSkillNames={new Set(["xlsx"])} />);
    fireEvent.click(screen.getByText("install.fromDirectory"));
    await screen.findByText("install.candidates:2");

    const boxes = screen.getAllByRole("checkbox");
    expect(boxes.filter((box) => (box as HTMLInputElement).checked)).toHaveLength(3);
    expect(screen.getByText("install.candidateUpdate")).toBeInTheDocument();
    expect(screen.getByText("install.candidateNew")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "install.asBundle" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByLabelText("install.bundleName")).toHaveValue("office-kit");

    fireEvent.click(screen.getByText("install.confirmMany:2"));
    await waitFor(() =>
      expect(platform.commitSkillInstallMany).toHaveBeenCalledWith("token-1", ["a", "b"], {
        name: "office-kit",
      }),
    );
    expect(platform.commitSkillInstall).not.toHaveBeenCalled();
  });

  it("只选 1 个且关掉合集时走原来的单个提交", async () => {
    platform.previewSkillInstall.mockResolvedValue(
      preview([candidate("a", "docx"), candidate("b", "xlsx")]),
    );
    platform.commitSkillInstall.mockResolvedValue({ installed: true, name: "docx" });
    await openPreview(2);

    // 复选框顺序：全选、docx、xlsx。
    fireEvent.click(screen.getAllByRole("checkbox")[2]);
    fireEvent.click(screen.getByRole("switch", { name: "install.asBundle" }));
    fireEvent.click(screen.getByText("install.confirm"));
    await waitFor(() =>
      expect(platform.commitSkillInstall).toHaveBeenCalledWith({
        preview_token: "token-1",
        candidate_id: "a",
        candidate_hash: "hash-a",
      }),
    );
    expect(platform.commitSkillInstallMany).not.toHaveBeenCalled();
  });

  it("单个候选不显示合集开关", async () => {
    platform.previewSkillInstall.mockResolvedValue(preview([candidate("a", "docx")]));
    await openPreview(1);
    expect(screen.queryByRole("switch", { name: "install.asBundle" })).toBeNull();
  });

  it("合集名清空时不能提交", async () => {
    platform.previewSkillInstall.mockResolvedValue(
      preview([candidate("a", "docx"), candidate("b", "xlsx")]),
    );
    await openPreview(2);
    fireEvent.change(screen.getByLabelText("install.bundleName"), { target: { value: "  " } });
    expect(screen.getByText("install.confirmMany:2").closest("button")).toBeDisabled();
  });

  it("软链接来源被拒时给出选主副本目录的提示", async () => {
    platform.previewSkillInstall.mockRejectedValue({
      code: "SKILL_INSTALL_SYMLINK_REJECTED",
      message: "symlink",
      retryable: false,
    });
    render(<SkillInstallPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByText("install.fromDirectory"));
    expect(await screen.findByText("install.symlinkHint")).toBeInTheDocument();
  });
});
