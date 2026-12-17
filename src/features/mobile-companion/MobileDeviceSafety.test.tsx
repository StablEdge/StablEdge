import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const setMobileDeviceSafetyAllowed = vi.hoisted(() => vi.fn());
const clearMobileSafetyKey = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../api/mobile", () => ({ setMobileDeviceSafetyAllowed, clearMobileSafetyKey }));

import type { MobileDeviceView } from "../../generated/commands";
import { MobileDeviceSafety } from "./MobileDeviceSafety";

const device = (patch: Partial<MobileDeviceView>) =>
  ({
    device_id: "d1",
    name: "iPhone",
    safety_allowed: false,
    safety_key_fingerprint: null,
    ...patch,
  }) as MobileDeviceView;

/** 测试里的 `run` 直接执行动作，便于断言调了哪个命令。 */
const run = vi.fn((action: () => Promise<unknown>) => void action());

beforeEach(() => {
  run.mockClear();
  setMobileDeviceSafetyAllowed.mockReset().mockResolvedValue(undefined);
  clearMobileSafetyKey.mockReset().mockResolvedValue(undefined);
});

describe("MobileDeviceSafety", () => {
  it("开关关闭时不显示密钥行，打开开关经 run 调宿主", () => {
    render(<MobileDeviceSafety device={device({})} busy={false} run={run} />);
    expect(screen.queryByTestId("mobile-safety-key")).toBeNull();
    fireEvent.click(screen.getByTestId("mobile-safety-allowed"));
    expect(run).toHaveBeenCalledTimes(1);
    expect(setMobileDeviceSafetyAllowed).toHaveBeenCalledWith("d1", true);
  });

  it("已允许但未登记密钥时提示未登记", () => {
    render(<MobileDeviceSafety device={device({ safety_allowed: true })} busy={false} run={run} />);
    expect(screen.getByTestId("mobile-safety-key").textContent).toBe(
      "channel.mobile.safetyKey.none",
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("已登记密钥时可清除", () => {
    render(
      <MobileDeviceSafety
        device={device({ safety_allowed: true, safety_key_fingerprint: "AB:CD" })}
        busy={false}
        run={run}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "channel.mobile.safetyKey.clear" }));
    expect(clearMobileSafetyKey).toHaveBeenCalledWith("d1");
  });

  it("面板忙时开关与清除按钮都禁用", () => {
    render(
      <MobileDeviceSafety
        device={device({ safety_allowed: true, safety_key_fingerprint: "AB:CD" })}
        busy
        run={run}
      />,
    );
    expect(screen.getByTestId("mobile-safety-allowed")).toBeDisabled();
    expect(screen.getByRole("button")).toBeDisabled();
  });
});
