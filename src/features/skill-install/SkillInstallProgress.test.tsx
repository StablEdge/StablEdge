import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (event: { payload: unknown }) => void;

const listen = vi.hoisted(() => ({ listener: undefined as Listener | undefined }));

vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn(async (_event: string, callback: Listener) => {
    listen.listener = callback;
    return () => undefined;
  }),
}));
vi.mock("../../platform/log", () => ({ logger: { warn: vi.fn() } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
  }),
}));

import { SkillInstallFiles } from "./SkillInstallFiles";
import { SkillInstallProgress } from "./SkillInstallProgress";

describe("SkillInstallProgress", () => {
  beforeEach(() => {
    listen.listener = undefined;
  });

  it("收到校验进度后显示 N/总数，文件多时提示可能需要几分钟", async () => {
    render(<SkillInstallProgress phase="previewing" />);
    expect(screen.queryByText("install.progress.slowHint")).toBeNull();

    await waitFor(() => expect(listen.listener).toBeTypeOf("function"));
    act(() => listen.listener?.({ payload: { phase: "verifying", processed: 200, total: 50000 } }));

    expect(
      screen.getByText('install.progress.verifying:{"processed":200,"total":50000}'),
    ).toBeInTheDocument();
    expect(screen.getByText("install.progress.slowHint")).toBeInTheDocument();
  });

  it("少量文件不显示耗时提示", async () => {
    render(<SkillInstallProgress phase="installing" />);
    await waitFor(() => expect(listen.listener).toBeTypeOf("function"));
    act(() => listen.listener?.({ payload: { phase: "extracting", processed: 3, total: 3 } }));

    expect(
      screen.getByText('install.progress.extracting:{"processed":3,"total":3}'),
    ).toBeInTheDocument();
    expect(screen.queryByText("install.progress.slowHint")).toBeNull();
  });
});

describe("SkillInstallFiles", () => {
  const files = [{ path: "SKILL.md", size: 1 }];

  it("列表被截断时注明总数与已列出的个数", () => {
    render(<SkillInstallFiles files={files} total={50000} />);
    expect(
      screen.getByText('install.filesTruncated:{"count":50000,"shown":1}'),
    ).toBeInTheDocument();
  });

  it("未截断时沿用原来的文件数文案", () => {
    render(<SkillInstallFiles files={files} total={1} />);
    expect(screen.getByText('install.files:{"count":1}')).toBeInTheDocument();
  });
});
