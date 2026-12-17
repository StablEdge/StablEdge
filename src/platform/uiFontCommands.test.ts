import { describe, expect, expectTypeOf, it } from "vitest";

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";
import { CMD, type ContractArgs, type ContractResult } from "./commands";

describe("uiFontCommands", () => {
  it("契约键与 CMD 字典同值", () => {
    expect(CMD.UI_FONT_IMPORT).toBe("ui_font_import");
    expect(CMD.UI_FONT_LOAD).toBe("ui_font_load");
  });

  it("拆出 commands.ts 后入参 / 返回仍从生成签名推导，load 无入参", () => {
    expectTypeOf<ContractArgs<typeof CMD.UI_FONT_IMPORT>>().toEqualTypeOf<{
      sourcePaths: Parameters<G["uiFontImport"]>[0];
      scopeToken: Parameters<G["uiFontImport"]>[1];
    }>();
    expectTypeOf<ContractResult<typeof CMD.UI_FONT_IMPORT>>().toEqualTypeOf<
      GeneratedCommandResult<G["uiFontImport"]>
    >();
    expectTypeOf<ContractArgs<typeof CMD.UI_FONT_LOAD>>().toEqualTypeOf<undefined>();
    expectTypeOf<ContractResult<typeof CMD.UI_FONT_LOAD>>().toEqualTypeOf<
      GeneratedCommandResult<G["uiFontLoad"]>
    >();
  });
});
