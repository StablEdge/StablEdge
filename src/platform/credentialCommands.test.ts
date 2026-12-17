import { describe, expect, expectTypeOf, it } from "vitest";

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";
import { CMD, type ContractArgs, type ContractResult } from "./commands";

describe("credentialCommands", () => {
  it("契约键与 CMD 字典同值", () => {
    expect(CMD.CREDENTIAL_SESSION_GET).toBe("credential_session_get");
    expect(CMD.CREDENTIAL_SESSION_REFRESH).toBe("credential_session_refresh");
  });

  it("拆出 commands.ts 后入参 / 返回仍从生成签名推导，refresh 无入参", () => {
    expectTypeOf<ContractArgs<typeof CMD.CREDENTIAL_SESSION_REFRESH>>().toEqualTypeOf<undefined>();
    expectTypeOf<ContractResult<typeof CMD.CREDENTIAL_SESSION_REFRESH>>().toEqualTypeOf<
      GeneratedCommandResult<G["credentialSessionRefresh"]>
    >();
    expectTypeOf<ContractArgs<typeof CMD.CREDENTIAL_COMPANY_SWITCH>>().toEqualTypeOf<{
      companyUserUuid: Parameters<G["credentialCompanySwitch"]>[0];
      companyUuid?: Parameters<G["credentialCompanySwitch"]>[1];
    }>();
  });

  it("受信设备转发命令（Q-104）：契约键与 CMD 同值，入参是一整份 request", () => {
    expect(CMD.CREDENTIAL_DEVICE_TRUST_OP).toBe("credential_device_trust_op");
    expectTypeOf<ContractArgs<typeof CMD.CREDENTIAL_DEVICE_TRUST_OP>>().toEqualTypeOf<{
      request: Parameters<G["credentialDeviceTrustOp"]>[0];
    }>();
    expectTypeOf<ContractResult<typeof CMD.CREDENTIAL_DEVICE_TRUST_OP>>().toEqualTypeOf<
      GeneratedCommandResult<G["credentialDeviceTrustOp"]>
    >();
  });
});
