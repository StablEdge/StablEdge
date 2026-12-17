import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));

import { useBrowserAgentActingStore } from "../../stores/browserAgentActingStore";
import { BrowserAgentActingBar } from "./BrowserAgentActingBar";

const TAB = "tab-1";

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("BrowserAgentActingBar · 真实 store 的停止", () => {
  it("点击停止经 store.stop 调用宿主 BROWSER_TAB_AGENT_STOP", async () => {
    useBrowserAgentActingStore
      .getState()
      .onStep({ tab_id: TAB, thread_id: "thread-1", step: "click" });
    const user = userEvent.setup();
    render(<BrowserAgentActingBar tabId={TAB} />);
    await user.click(screen.getByRole("button", { name: "停止" }));
    expect(invokeCmd).toHaveBeenCalledWith(CMD.BROWSER_TAB_AGENT_STOP, { tabId: TAB });
    await waitFor(() => expect(screen.getByRole("button", { name: "停止" })).toBeEnabled());
  });
});
