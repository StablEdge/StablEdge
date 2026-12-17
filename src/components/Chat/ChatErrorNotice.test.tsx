import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  createDabErrorDetail,
  decideDabError,
  DAB_ERROR_CODE,
  LOCAL_ERROR_CODE,
} from "../../entities/errors";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { ChatErrorNotice } from "./ChatErrorNotice";

const invokeMocks = vi.hoisted(() => ({
  invokeCommand: vi.fn(),
  invokeCmd: vi.fn(),
}));
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCommand: invokeMocks.invokeCommand,
  invokeCmd: invokeMocks.invokeCmd,
}));

const copyText = vi.fn(async (_text: string) => true);
vi.mock("./messageText", () => ({ copyText: (text: string) => copyText(text) }));
vi.mock("../../api/appInfo", () => ({
  getAppVersionInfo: async () => ({ version: "9.9.9", build_unix: 0, platform: "windows-x86_64" }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "errors.codes.modelNotFound": "当前模型已下线",
        "errors.codes.threadSaveFailed": "对话保存失败，下次发送时会自动补存",
        "errors.codes.sidecarOpFailed": "后台服务未就绪",
        "errors.actions.refreshModels": "刷新模型",
        "errors.actions.retry": "重试",
        "errors.actions.dismiss": "关闭提示",
      })[key] ?? key,
  }),
}));

describe("ChatErrorNotice", () => {
  it("shows localized text and actions without exposing raw message or code", () => {
    const detail = createDabErrorDetail(
      DAB_ERROR_CODE.MODEL_NOT_FOUND,
      "provider secret raw message",
      { retryable: false },
    );
    const refresh = vi.fn();
    const dismiss = vi.fn();
    render(
      <ChatErrorNotice
        notice={{
          detail,
          decision: decideDabError(detail),
          streamId: "stream-1",
          createdAt: 1,
        }}
        onRefreshModels={refresh}
        onDismiss={dismiss}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("当前模型已下线");
    expect(screen.queryByText(/provider secret|MODEL_NOT_FOUND/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "刷新模型" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭提示" }));
    expect(refresh).toHaveBeenCalledOnce();
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it("模型失败（可换模型）用淡蓝底、不描边，其他错误仍是红底（P-017 B3）", () => {
    const detail = createDabErrorDetail(DAB_ERROR_CODE.MODEL_NOT_FOUND, "x", { retryable: false });
    const base = decideDabError(detail);
    const { unmount } = render(
      <ChatErrorNotice
        notice={{
          detail,
          decision: { ...base, actions: [...base.actions, "pick_model"] },
          streamId: "s",
          createdAt: 1,
        }}
        threadId="thread-1"
        onRefreshModels={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByTestId("chat-error-notice-box")).toHaveClass("bg-info-soft");
    // 只换底色，语义不变：仍是 role="alert"。
    expect(screen.getByRole("alert")).not.toHaveClass("bg-danger-soft");
    unmount();

    render(
      <ChatErrorNotice
        notice={{ detail, decision: base, streamId: "s", createdAt: 1 }}
        threadId="thread-1"
        onRefreshModels={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByTestId("chat-error-notice-box")).not.toHaveClass("bg-info-soft");
    expect(screen.getByRole("alert")).toHaveClass("bg-danger-soft");
  });

  it.each([
    [LOCAL_ERROR_CODE.THREAD_SAVE_FAILED, "对话保存失败，下次发送时会自动补存"],
    [ERROR_CODE.SIDECAR_OP_FAILED, "后台服务未就绪"],
  ])("shows the dedicated text for %s instead of the unknown fallback", (code, text) => {
    const detail = createDabErrorDetail(code, "open C:\\Users\\alice\\app.db: SELECT * FROM t", {
      retryable: false,
    });
    render(
      <ChatErrorNotice
        notice={{ detail, decision: decideDabError(detail), streamId: "", createdAt: 1 }}
        onRefreshModels={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(text);
    expect(screen.queryByText(/errors\.codes\.unknown/)).toBeNull();
    expect(screen.queryByText(/alice|SELECT/)).toBeNull();
  });

  it("copies a diagnostic report only on request", async () => {
    const detail = createDabErrorDetail("SOMETHING_NEW", "gateway exploded", { retryable: false });
    render(
      <ChatErrorNotice
        notice={{ detail, decision: decideDabError(detail), streamId: "stream-2", createdAt: 1 }}
        threadId="thread-7"
        onRefreshModels={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(screen.queryByText(/gateway exploded/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "errors.actions.copyDetails" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledOnce());
    const report = copyText.mock.calls[0][0];
    expect(report).toContain("app: 9.9.9");
    expect(report).toContain("thread: thread-7");
    expect(report).toContain("code: SOMETHING_NEW");
    expect(report).toContain("message: gateway exploded");
  });

  describe("retry button (Q-86)", () => {
    function retryableNotice(retryable: boolean) {
      const detail = createDabErrorDetail(
        DAB_ERROR_CODE.SKILL_AUTHORITY_UNAVAILABLE,
        "skill authority unavailable",
        { retryable },
      );
      return { detail, decision: decideDabError(detail), streamId: "stream-r", createdAt: 1 };
    }

    it("stays hidden when the decision cannot retry, even with a handler", () => {
      const notice = retryableNotice(false);
      expect(notice.decision.canRetry).toBe(false);
      render(
        <ChatErrorNotice
          notice={notice}
          onRefreshModels={vi.fn()}
          onDismiss={vi.fn()}
          onRetry={vi.fn()}
        />,
      );
      expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    });

    it("stays hidden when the caller has no turn to rerun", () => {
      const notice = retryableNotice(true);
      expect(notice.decision.canRetry).toBe(true);
      render(<ChatErrorNotice notice={notice} onRefreshModels={vi.fn()} onDismiss={vi.fn()} />);
      expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    });

    it("fires once and disables itself against double clicks", () => {
      const retry = vi.fn();
      render(
        <ChatErrorNotice
          notice={retryableNotice(true)}
          onRefreshModels={vi.fn()}
          onDismiss={vi.fn()}
          onRetry={retry}
        />,
      );
      const button = screen.getByRole("button", { name: "重试" });
      fireEvent.click(button);
      fireEvent.click(button);
      expect(retry).toHaveBeenCalledOnce();
      expect(button).toBeDisabled();
    });
  });

  it("packs local logs from the error bar and offers to reveal the zip", async () => {
    const path = "D:\\out\\stabledge-logs.zip";
    invokeMocks.invokeCommand.mockResolvedValueOnce({
      path,
      files: ["logs/host.log", "environment.json", "manifest.json"],
      total_bytes: 10,
      truncated: false,
    });
    invokeMocks.invokeCmd.mockResolvedValueOnce(undefined);
    const detail = createDabErrorDetail("SOMETHING_NEW", "boom", { retryable: false });
    render(
      <ChatErrorNotice
        notice={{ detail, decision: decideDabError(detail), streamId: "", createdAt: 1 }}
        onRefreshModels={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "logBundle.action" }));
    await waitFor(() =>
      expect(invokeMocks.invokeCommand).toHaveBeenCalledWith(CMD.DIAGNOSTICS_LOG_BUNDLE_EXPORT),
    );
    fireEvent.click(await screen.findByRole("button", { name: "logBundle.reveal" }));
    expect(invokeMocks.invokeCmd).toHaveBeenCalledWith(CMD.FS_REVEAL_IN_EXPLORER, { path });
  });
});
