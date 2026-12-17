import { beforeEach, describe, expect, it, vi } from "vitest";

const apiGet = vi.hoisted(() => vi.fn());
vi.mock("./client", () => ({ apiClient: { get: apiGet } }));

import { AGREEMENT_CODE, agreementQueryPath, fetchAgreement } from "./agreements";

beforeEach(() => apiGet.mockReset());

describe("fetchAgreement", () => {
  it("经 apiClient.get 请求公开协议接口并解包 UB 包络", async () => {
    apiGet.mockResolvedValue({
      code: 0,
      message: "ok",
      data: {
        items: [{ code: "privacy_policy", title: "隐私协议", content: "# 正文", version: 2 }],
      },
    });

    const doc = await fetchAgreement(AGREEMENT_CODE.PRIVACY_POLICY);

    expect(apiGet).toHaveBeenCalledWith("/agreements?enabled=true&code=privacy_policy");
    expect(doc).toEqual({
      code: "privacy_policy",
      title: "隐私协议",
      content: "# 正文",
      version: 2,
    });
  });

  it("没有条目或正文为空时返回 null", async () => {
    apiGet.mockResolvedValue({ code: 0, message: "ok", data: { items: [] } });
    await expect(fetchAgreement(AGREEMENT_CODE.USER_AGREEMENT)).resolves.toBeNull();

    apiGet.mockResolvedValue({
      code: 0,
      data: { items: [{ code: "user_agreement", title: "t", content: " " }] },
    });
    await expect(fetchAgreement(AGREEMENT_CODE.USER_AGREEMENT)).resolves.toBeNull();
  });

  it("业务码非 0 时抛错，交给弹窗的失败态", async () => {
    apiGet.mockResolvedValue({ code: 4001, message: "bad" });
    await expect(fetchAgreement(AGREEMENT_CODE.AI_CONTENT_POLICY)).rejects.toThrow("bad");
  });

  it("查询串固定带 enabled=true", () => {
    expect(agreementQueryPath(AGREEMENT_CODE.AI_CONTENT_POLICY)).toBe(
      "/agreements?enabled=true&code=ai_content_policy",
    );
  });
});
