import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokePluginHostService } = vi.hoisted(() => ({
  invokePluginHostService: vi.fn(),
}));

vi.mock("../../platform/pluginHostServices", () => ({ invokePluginHostService }));

import { invokePluginHostServiceFromBridge } from "./pluginHostServiceBridge";

describe("invokePluginHostServiceFromBridge", () => {
  beforeEach(() => invokePluginHostService.mockReset());

  it("binds Workspace host-service calls to the active instance", async () => {
    invokePluginHostService.mockResolvedValue({ body_type: "blob_ref" });

    await invokePluginHostServiceFromBridge(
      "com.example.media",
      {
        service_id: "host.net_fetch",
        method: "fetch",
        params: { response_type: "blob" },
      },
      "workspace-instance",
    );

    expect(invokePluginHostService).toHaveBeenCalledWith(
      "com.example.media",
      "host.net_fetch",
      "fetch",
      { response_type: "blob" },
      "workspace-instance",
    );
  });
});
