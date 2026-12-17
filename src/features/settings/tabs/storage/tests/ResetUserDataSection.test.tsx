import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n, tSettings } from "../../../../../i18n";
import { CMD } from "../../../../../platform/commands";
import { ERROR_CODE } from "../../../../../platform/errorCodes";
import { CommandError } from "../../../../../platform/invoke";
import { STORAGE_KEY } from "../../../../../platform/storage";

const { invokeCmd, clearScoped } = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  clearScoped: vi.fn(),
}));

vi.mock("../../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../../platform/invoke")>()),
  invokeCmd,
}));
// 只换本测试要断言的两项；其余照原实现（组件依赖链上的 store 在模块顶层就会用到别的导出）。
vi.mock("../../../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../../platform/accountScope")>()),
  requireAccountScopeToken: () => ({ generation: 7 }),
}));
vi.mock("../../../../../platform/scopedStorage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../../platform/scopedStorage")>()),
  clearCurrentAccountScopedStorage: clearScoped,
}));

import { ResetUserDataSection } from "../ResetUserDataSection";

const plan = {
  planHash: "hash-1",
  deleteDomains: [
    { domainId: "tenant_user.user_db", location: "<user_root>/user.db", present: true },
    { domainId: "tenant_user.conversations", present: false },
  ],
  frontendDomainIds: ["frontend.persist_keys"],
  preservedExternal: [],
  manualCleanupDomainIds: [],
  keyringItemsToClear: 2,
};

function failReset(code: string) {
  invokeCmd.mockImplementation(async (command: string) => {
    if (command === CMD.STORAGE_RESET_PREVIEW) return plan;
    if (command === CMD.STORAGE_RESET_CURRENT_USER_DATA) {
      throw new CommandError({ code, message: "boom", retryable: false });
    }
    return undefined;
  });
}

async function openAndConfirm() {
  render(<ResetUserDataSection />);
  fireEvent.click(screen.getByRole("button", { name: tSettings("storage.reset.preview") }));
  fireEvent.change(await screen.findByRole("textbox"), {
    target: { value: "RESET-USER-DATA" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Delete permanently and restart" }));
}

describe("ResetUserDataSection", () => {
  beforeEach(async () => {
    await initI18n("en-US");
    invokeCmd.mockReset();
    clearScoped.mockReset();
    localStorage.clear();
  });

  it("lists frontend domains and marks absent storage domains", async () => {
    failReset(ERROR_CODE.STORAGE_RESET_INTERRUPTED);
    render(<ResetUserDataSection />);
    fireEvent.click(screen.getByRole("button", { name: tSettings("storage.reset.preview") }));

    expect(await screen.findByText("frontend.persist_keys")).toBeInTheDocument();
    expect(screen.getByText("tenant_user.conversations (not present)")).toBeInTheDocument();
    expect(screen.getByText("<user_root>/user.db")).toBeInTheDocument();
  });

  it("partial failure signs out locally and only offers a restart", async () => {
    localStorage.setItem(STORAGE_KEY.SE_AUTH, "1");
    localStorage.setItem(STORAGE_KEY.SE_AUTH_TOKEN, "token");
    failReset(ERROR_CODE.STORAGE_RESET_PARTIAL);
    await openAndConfirm();

    expect(await screen.findByText(/Credentials were cleared/)).toBeInTheDocument();
    expect(localStorage.getItem(STORAGE_KEY.SE_AUTH)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY.SE_AUTH_TOKEN)).toBeNull();
    expect(clearScoped).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Delete permanently and restart" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: tSettings("storage.reset.restart") }));
    expect(invokeCmd).toHaveBeenCalledWith(CMD.APP_RELAUNCH);
  });

  it("interrupted reset keeps the session and requires a restart", async () => {
    localStorage.setItem(STORAGE_KEY.SE_AUTH, "1");
    failReset(ERROR_CODE.STORAGE_RESET_INTERRUPTED);
    await openAndConfirm();

    expect(
      await screen.findByText(tSettings("storage.reset.restartRequired.interrupted")),
    ).toBeInTheDocument();
    expect(localStorage.getItem(STORAGE_KEY.SE_AUTH)).toBe("1");
    expect(
      screen.getByRole("button", { name: tSettings("storage.reset.restart") }),
    ).toBeInTheDocument();
  });

  it("reports a failed relaunch after a successful reset", async () => {
    invokeCmd.mockImplementation(async (command: string) => {
      if (command === CMD.STORAGE_RESET_PREVIEW) return plan;
      if (command === CMD.STORAGE_RESET_CURRENT_USER_DATA) {
        return { localstorage_keys_to_clear: ["k1"] };
      }
      if (command === CMD.APP_RELAUNCH) throw new Error("relaunch failed");
      return undefined;
    });
    localStorage.setItem("k1", "v");
    await openAndConfirm();

    expect(
      await screen.findByText(tSettings("storage.reset.restartRequired.relaunchFailed")),
    ).toBeInTheDocument();
    expect(localStorage.getItem("k1")).toBeNull();
    expect(clearScoped).toHaveBeenCalledWith({ generation: 7 });
    expect(screen.queryByRole("button", { name: tSettings("storage.reset.restart") })).toBeNull();
  });
});
