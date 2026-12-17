import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { initI18n } from "../../i18n";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { useConnectWizardStore } from "../connect-hub/wizard/connectWizardStore";
import { ThirdpartyForgeNotice } from "./ThirdpartyForgeNotice";
import { thirdpartyForgeHint } from "./thirdpartyForgeHint";

const err = (code: string) => new CommandError({ code, message: "detail", retryable: false });

describe("第三方 Skill 拉取的代码托管账号提示（Q334）", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });
  beforeEach(() => {
    useConnectWizardStore.setState({ request: null });
  });

  it("按错误码识别需要账号 / 令牌失效，其余不提示", () => {
    expect(thirdpartyForgeHint(err(ERROR_CODE.FORGE_ACCOUNT_REQUIRED))).toBe("accountRequired");
    expect(thirdpartyForgeHint(err(ERROR_CODE.FORGE_TOKEN_INVALID))).toBe("tokenInvalid");
    expect(thirdpartyForgeHint(err(ERROR_CODE.SKILL_THIRDPARTY_OP_FAILED))).toBeNull();
    expect(thirdpartyForgeHint(new Error("x"))).toBeNull();
  });

  it("显示提示，按钮就地打开连接向导并直接从 GitHub 登录开始", () => {
    render(<ThirdpartyForgeNotice hint="accountRequired" detail="HTTP 404" />);
    expect(screen.getByText(/连接或导入 github\.com 账号/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "连接 GitHub 账号" }));
    expect(useConnectWizardStore.getState().request).toEqual({ platform: "github" });
  });
});
