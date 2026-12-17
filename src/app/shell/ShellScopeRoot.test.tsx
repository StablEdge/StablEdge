import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

const warnMock = vi.hoisted(() => vi.fn());
vi.mock("../../platform/log", () => ({
  logger: { warn: warnMock, debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import {
  MOBILE_SCOPE_KEY_PREFIX,
  SHELL_ROOT_ATTR,
  SHELL_SCOPE_KEY_PREFIX,
  checkShellRootStrays,
  scopeKey,
} from "./shellScopeKeys";
import { ShellScopeRoot } from "./ShellScopeRoot";

const DUPLICATE_KEY_MESSAGE = "same key";
const MAIN_UI_TEST_ID = "main-ui";
const LOGIN_TEST_ID = "login-page";

/** 主界面替身：与 AppLayout 一样渲染多个扁平子节点（标题栏 / 主区 / 状态栏）。 */
function FakeMainUi() {
  return (
    <div data-testid={MAIN_UI_TEST_ID}>
      <header />
      <main />
      <footer />
    </div>
  );
}

type Phase = { scopeRevision: number; isAuthenticated: boolean };

/** 复刻 AppShell 的同级结构：作用域主壳 + 仅登录态挂载的手机随行宿主。 */
function FakeShell({ scopeRevision, isAuthenticated }: Phase) {
  return (
    <>
      <ShellScopeRoot key={scopeKey(SHELL_SCOPE_KEY_PREFIX, scopeRevision)}>
        {isAuthenticated ? <FakeMainUi /> : <div data-testid={LOGIN_TEST_ID} />}
      </ShellScopeRoot>
      {isAuthenticated && (
        <span data-mobile-host key={scopeKey(MOBILE_SCOPE_KEY_PREFIX, scopeRevision)} />
      )}
    </>
  );
}

function duplicateKeyErrors(spy: MockInstance): unknown[][] {
  return spy.mock.calls.filter((args) =>
    args.some((arg) => String(arg).includes(DUPLICATE_KEY_MESSAGE)),
  );
}

describe("shell scope keys (F9 logout leftovers)", () => {
  let errorSpy: MockInstance;

  beforeEach(() => {
    warnMock.mockReset();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  it("gives sibling scope hosts distinct keys for the same revision", () => {
    expect(scopeKey(SHELL_SCOPE_KEY_PREFIX, 1)).not.toBe(scopeKey(MOBILE_SCOPE_KEY_PREFIX, 1));
  });

  it("keeps exactly one shell root through login → logout → re-login", () => {
    const phases: Phase[] = [
      { scopeRevision: 1, isAuthenticated: true },
      { scopeRevision: 2, isAuthenticated: false },
      { scopeRevision: 3, isAuthenticated: true },
    ];
    const { container, rerender } = render(<FakeShell {...phases[0]} />);

    for (const phase of phases) {
      act(() => rerender(<FakeShell {...phase} />));
      expect(container.querySelectorAll(`[${SHELL_ROOT_ATTR}]`)).toHaveLength(1);
      const mainCount = container.querySelectorAll(`[data-testid="${MAIN_UI_TEST_ID}"]`).length;
      const loginCount = container.querySelectorAll(`[data-testid="${LOGIN_TEST_ID}"]`).length;
      expect(mainCount).toBe(phase.isAuthenticated ? 1 : 0);
      expect(loginCount).toBe(phase.isAuthenticated ? 0 : 1);
      // 主壳必须是第一个节点：登录页 / 新主界面不会被旧 DOM 往下推。
      expect(container.firstElementChild?.hasAttribute(SHELL_ROOT_ATTR)).toBe(true);
    }

    expect(duplicateKeyErrors(errorSpy)).toHaveLength(0);
    expect(warnMock).not.toHaveBeenCalled();
  });

  // 根因定性：修复前两个兄弟都用裸 scopeRevision 作 key，退出再登录后旧主界面整块残留在前面。
  it("reproduces the leftover main UI when siblings share the bare revision key", () => {
    function Old({ scopeRevision, isAuthenticated }: Phase) {
      return (
        <>
          <div key={scopeRevision} data-old-shell>
            {isAuthenticated ? <FakeMainUi /> : <div data-testid={LOGIN_TEST_ID} />}
          </div>
          {isAuthenticated && <span key={scopeRevision} />}
        </>
      );
    }
    const { container, rerender } = render(<Old scopeRevision={1} isAuthenticated />);
    act(() => rerender(<Old scopeRevision={2} isAuthenticated={false} />));
    act(() => rerender(<Old scopeRevision={3} isAuthenticated />));
    expect(container.querySelectorAll("[data-old-shell]").length).toBeGreaterThan(1);
    expect(duplicateKeyErrors(errorSpy).length).toBeGreaterThan(0);
  });

  it("warns with a className summary when a stray shell root is left behind", () => {
    const stray = document.createElement("div");
    stray.setAttribute(SHELL_ROOT_ATTR, "");
    stray.className = "relative flex flex-1 overflow-hidden";
    const live = document.createElement("div");
    live.setAttribute(SHELL_ROOT_ATTR, "");
    document.body.append(stray, live);
    try {
      expect(checkShellRootStrays()).toBe(2);
      expect(warnMock).toHaveBeenCalledTimes(1);
      const [, detail] = warnMock.mock.calls[0] as [string, { children: string[] }];
      expect(detail.children).toContain("relative flex flex-1 overflow-hidden");
    } finally {
      stray.remove();
      live.remove();
    }
  });
});
