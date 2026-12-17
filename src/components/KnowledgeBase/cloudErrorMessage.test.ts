// 云知识库 / 存储的未实名（4501 / 4506）文案与登录、审批统一为「请先完成实名认证」（Q-99）。
import { beforeAll, describe, expect, it } from "vitest";
import { i18n, initI18n } from "../../i18n";
import { StorageApiError } from "../../api/storageErrors";
import { cloudErrorMessage, renameErrorMessage } from "./cloudErrorMessage";

const REAL_NAME_REQUIRED_ZH = "请先完成实名认证";
const ENTERPRISE_UNAUTHORIZED_CODE = 5501;

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("cloudErrorMessage 未实名", () => {
  it("4501 / 4506 显示统一提示", () => {
    const t = i18n.getFixedT("zh-CN", "kb");
    for (const code of [4501, 4506]) {
      const error = new StorageApiError(code, 403, "real name required");
      expect(cloudErrorMessage(t, error)).toBe(REAL_NAME_REQUIRED_ZH);
      expect(renameErrorMessage(t, error)).toBe(REAL_NAME_REQUIRED_ZH);
    }
  });

  it("其它 403 不受影响", () => {
    const t = i18n.getFixedT("zh-CN", "kb");
    const error = new StorageApiError(ENTERPRISE_UNAUTHORIZED_CODE, 403, "permission");
    expect(cloudErrorMessage(t, error)).not.toBe(REAL_NAME_REQUIRED_ZH);
  });
});
