/**
 * 设置 › 高级与诊断 › 沙箱状态：按宿主状态报告画出「可用 / 此系统未经验证 / 不可用和原因 /
 * AppArmor 的修复命令」。非 Linux 的固定回答整块不画；不认识的原因码和建议种类不能把页面弄坏；
 * 「重新检查」每点一次都重新查一遍。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxStatus } from "../../../../generated/commands";
import { i18n, initI18n } from "../../../../i18n";

const query = vi.hoisted(() => vi.fn());
vi.mock("../../../../platform/sandboxStatus", () => ({ querySandboxStatus: query }));

import { SandboxStatusSection } from "./SandboxStatusSection";

const USABLE = "沙箱可用";
const UNUSABLE = "沙箱不可用";
const UNVERIFIED = "此系统未经验证";
const FIX_TITLE = "修复办法";
const RECHECK = "重新检查";
const CHECKING = "正在检查";
const QUERY_FAILED = "没能查到沙箱状态";
const COPY = "复制";
const COPIED = "已复制";

const RELOAD = "sudo apparmor_parser -r /etc/apparmor.d/stabledge-sandbox";
// 改用包里那份：先加载、加载成了才放到位，连成一条命令。反过来的话加载不了时会在系统目录里留一份坏文件。
const USE_PACKAGED =
  "sudo apparmor_parser -r /usr/share/stabledge/apparmor/stabledge-sandbox && sudo install -m 644 /usr/share/stabledge/apparmor/stabledge-sandbox /etc/apparmor.d/stabledge-sandbox";
const REMOVE_DISABLE_LINK = "sudo rm /etc/apparmor.d/disable/stabledge-sandbox";

const APPARMOR_REASON = "SBX_USERNS_APPARMOR";

function report(patch: Partial<SandboxStatus> = {}): SandboxStatus {
  return {
    usable: true,
    reason: null,
    system: "verified",
    apparmor: null,
    groupLimits: null,
    ...patch,
  };
}

function unusable(reason: string): SandboxStatus {
  return report({ usable: false, reason });
}

/** AppArmor 不放行的报告；`advice` 留成字符串，好喂一个宿主以后才会有的建议种类。 */
function apparmorBlocked(advice: string): SandboxStatus {
  return {
    ...unusable(APPARMOR_REASON),
    apparmor: {
      facts: {
        installed: true,
        disabled: false,
        matchesPackaged: null,
        packagedCopySaved: false,
        packagedAvailable: true,
      },
      advice,
    },
  } as SandboxStatus;
}

/** 语言包里这个键的中文；键不在时 i18next 原样返回键名，所以顺带断言它确实有译文。 */
function zh(key: string): string {
  const value = i18n.t(`settings:${key}`);
  expect(value).not.toBe(key);
  return value;
}

function shownCommands(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll("code")).map((node) => node.textContent ?? "");
}

describe("SandboxStatusSection", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    query.mockReset();
  });

  it("非 Linux 的固定回答：整块不画，不显示成「沙箱不可用」", async () => {
    query.mockResolvedValue(
      report({ usable: false, reason: "NOT_APPLICABLE", system: "not_applicable" }),
    );
    const { container } = render(<SandboxStatusSection />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(screen.queryByText(UNUSABLE)).toBeNull();
  });

  it("可用且在已验证名单里：只说可用", async () => {
    query.mockResolvedValue(report());
    const { container } = render(<SandboxStatusSection />);
    expect(await screen.findByText(USABLE)).toBeInTheDocument();
    expect(screen.queryByText(UNVERIFIED)).toBeNull();
    expect(screen.queryByText(FIX_TITLE)).toBeNull();
    expect(shownCommands(container)).toEqual([]);
  });

  it("可用但不在已验证名单里：照样说可用，另标「此系统未经验证」", async () => {
    query.mockResolvedValue(report({ system: "unverified" }));
    render(<SandboxStatusSection />);
    expect(await screen.findByText(USABLE)).toBeInTheDocument();
    expect(screen.getByText(UNVERIFIED)).toBeInTheDocument();
  });

  it("不可用：给这个原因码的说明，原因码原样显示", async () => {
    query.mockResolvedValue(unusable("SBX_BWRAP_NOT_FOUND"));
    const { container } = render(<SandboxStatusSection />);
    expect(await screen.findByText(UNUSABLE)).toBeInTheDocument();
    expect(
      screen.getByText(zh("agent.sandboxStatus.reason.SBX_BWRAP_NOT_FOUND")),
    ).toBeInTheDocument();
    expect(screen.getByText("原因码：SBX_BWRAP_NOT_FOUND")).toBeInTheDocument();
    expect(screen.queryByText(FIX_TITLE)).toBeNull();
    expect(shownCommands(container)).toEqual([]);
  });

  it.each([
    "SBX_BWRAP_UNTRUSTED",
    "SBX_BWRAP_VERSION_UNKNOWN",
    "SBX_USERNS_DISABLED",
    "SBX_USERNS_APPARMOR",
    "SBX_LANDLOCK_UNAVAILABLE",
    "LAUNCHER_MISSING",
    "PROBE_PROTO_TOO_OLD",
  ])("不可用：%s 有自己的说明", async (reason) => {
    query.mockResolvedValue(unusable(reason));
    render(<SandboxStatusSection />);
    expect(await screen.findByText(UNUSABLE)).toBeInTheDocument();
    const text = zh(`agent.sandboxStatus.reason.${reason}`);
    expect(text).not.toBe(zh("agent.sandboxStatus.reason.other"));
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("不认识的原因码：用通用说明，原因码照样显示", async () => {
    query.mockResolvedValue(unusable("SBX_SOMETHING_NEW"));
    render(<SandboxStatusSection />);
    expect(await screen.findByText(UNUSABLE)).toBeInTheDocument();
    expect(screen.getByText(zh("agent.sandboxStatus.reason.other"))).toBeInTheDocument();
    expect(screen.getByText("原因码：SBX_SOMETHING_NEW")).toBeInTheDocument();
  });

  it.each([
    { advice: "install", commands: [USE_PACKAGED] },
    { advice: "reinstall_package", commands: [] },
    { advice: "enable", commands: [REMOVE_DISABLE_LINK, RELOAD] },
    { advice: "restore_packaged", commands: [USE_PACKAGED] },
    { advice: "reload", commands: [RELOAD] },
  ])("AppArmor 不放行，建议 $advice：给说明和要执行的命令", async ({ advice, commands }) => {
    query.mockResolvedValue(apparmorBlocked(advice));
    const { container } = render(<SandboxStatusSection />);
    expect(await screen.findByText(FIX_TITLE)).toBeInTheDocument();
    expect(
      screen.getByText(zh(`agent.sandboxStatus.apparmor.advice.${advice}`)),
    ).toBeInTheDocument();
    expect(shownCommands(container)).toEqual(commands);
    expect(screen.queryAllByRole("button", { name: COPY })).toHaveLength(commands.length);
    const hint = zh("agent.sandboxStatus.apparmor.commandsHint");
    expect(screen.queryAllByText(hint)).toHaveLength(commands.length > 0 ? 1 : 0);
  });

  it("不认识的建议种类：只显示原因，不给修复办法", async () => {
    query.mockResolvedValue(apparmorBlocked("something_new"));
    const { container } = render(<SandboxStatusSection />);
    expect(await screen.findByText(UNUSABLE)).toBeInTheDocument();
    expect(screen.getByText(`原因码：${APPARMOR_REASON}`)).toBeInTheDocument();
    expect(screen.queryByText(FIX_TITLE)).toBeNull();
    expect(shownCommands(container)).toEqual([]);
  });

  it("「重新检查」再查一遍：查的时候按钮不可点、不留着上一次的结论", async () => {
    let finish: (status: SandboxStatus) => void = () => undefined;
    query.mockResolvedValueOnce(unusable("SBX_BWRAP_NOT_FOUND")).mockReturnValueOnce(
      new Promise<SandboxStatus>((resolve) => {
        finish = resolve;
      }),
    );
    render(<SandboxStatusSection />);
    expect(await screen.findByText(UNUSABLE)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: RECHECK }));
    expect(await screen.findByText(CHECKING)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RECHECK })).toBeDisabled();
    expect(screen.queryByText(UNUSABLE)).toBeNull();

    finish(report());
    expect(await screen.findByText(USABLE)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RECHECK })).toBeEnabled();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("查询本身失败：说没查到，可以再查", async () => {
    query.mockRejectedValueOnce(new Error("ipc down")).mockResolvedValueOnce(report());
    render(<SandboxStatusSection />);
    expect(await screen.findByText(QUERY_FAILED)).toBeInTheDocument();
    expect(screen.queryByText(USABLE)).toBeNull();
    expect(screen.queryByText(UNUSABLE)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: RECHECK }));
    expect(await screen.findByText(USABLE)).toBeInTheDocument();
    expect(screen.queryByText(QUERY_FAILED)).toBeNull();
  });

  it("「复制」把这一条命令原样放进剪贴板", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    query.mockResolvedValue(apparmorBlocked("enable"));
    render(<SandboxStatusSection />);
    expect(await screen.findByText(FIX_TITLE)).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("button", { name: COPY })[0]);
    expect(writeText).toHaveBeenCalledWith(REMOVE_DISABLE_LINK);
    expect(await screen.findByRole("button", { name: COPIED })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: COPY })).toHaveLength(1);
  });
});
