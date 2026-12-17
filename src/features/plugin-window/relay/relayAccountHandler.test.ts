import { describe, expect, it, vi } from "vitest";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD as M,
} from "../../../generated/pluginWorkspaceProtocol";
import { PLUGIN_ORIGIN_SURFACE } from "../../../entities/chat/pluginOrigin";
import { createRelayAccountHandler } from "./relayAccountHandler";
import type { PluginWindowRelayContext } from "./relayHandlers";

interface Source {
  balance: number;
}

function context(granted: string[]): PluginWindowRelayContext {
  return {
    pluginId: "com.example.float",
    workspaceId: "float",
    instanceId: "inst-window-1",
    granted,
    userActivated: false,
    surfaceKind: PLUGIN_ORIGIN_SURFACE.WINDOW,
  };
}

function setup() {
  const readSource = vi.fn((): Source => ({ balance: 42 }));
  const handler = createRelayAccountHandler<Source>({
    permissionOf: {
      [M.ACCOUNT_BALANCE_GET]: "account.balance",
      [M.ACCOUNT_USAGE_GET]: "account.usage",
    },
    projectors: {
      [M.ACCOUNT_BALANCE_GET]: (source) => ({ status: "ok", balance: source.balance }),
      [M.ACCOUNT_USAGE_GET]: () => ({ status: "ok" }),
    },
    readSource,
  });
  return { handler, readSource };
}

const DENIED = expect.objectContaining({
  code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
});

describe("createRelayAccountHandler", () => {
  it("projects the source when the window session holds the permission", async () => {
    const { handler } = setup();
    await expect(handler(M.ACCOUNT_BALANCE_GET, {}, context(["account.balance"]))).resolves.toEqual(
      { status: "ok", balance: 42 },
    );
  });

  it("denies when only a different account permission is granted", async () => {
    const { handler, readSource } = setup();
    await expect(handler(M.ACCOUNT_BALANCE_GET, {}, context(["account.usage"]))).rejects.toEqual(
      DENIED,
    );
    expect(readSource).not.toHaveBeenCalled();
  });

  it("denies methods it has no permission or projector for", async () => {
    const { handler } = setup();
    await expect(
      handler(M.ACCOUNT_USAGE_BY_MODEL, {}, context(["account.usage.models"])),
    ).rejects.toEqual(DENIED);
    await expect(handler("toString", {}, context(["account.balance"]))).rejects.toEqual(DENIED);
  });
});
