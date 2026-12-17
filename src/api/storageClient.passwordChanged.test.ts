import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  renewForRetry: vi.fn(async () => true),
}));

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: mocks.fetch }));
vi.mock("./auth", () => ({
  authManager: {
    baseUrl: "https://ub.test/api/v1",
    ensureFreshToken: vi.fn(async () => undefined),
    establishEnterprise: vi.fn(async () => undefined),
    getActiveCompany: () => null,
    getEnterpriseToken: () => null,
    headers: (extra?: Record<string, string>) => ({ ...extra }),
    agentHeaders: (extra?: Record<string, string>) => ({ ...extra }),
    renewForRetry: mocks.renewForRetry,
  },
}));

import { PASSWORD_CHANGED_SOURCE, onPasswordChangedDetected } from "./auth/passwordChanged";
import { fetchStorage } from "./storageClient";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe("fetchStorage：他处改密 401（0077）", () => {
  let dispose: (() => void) | null = null;
  const listener = vi.fn();

  beforeEach(() => {
    mocks.fetch.mockReset();
    mocks.renewForRetry.mockClear();
    listener.mockReset();
    dispose = onPasswordChangedDetected(listener);
  });
  afterEach(() => dispose?.());

  it("401 + PASSWORD_CHANGED：上报一次，不续期、不重放，原样返回响应", async () => {
    const body = { code: 401, message: "token revoked", data: { error: "PASSWORD_CHANGED" } };
    mocks.fetch.mockResolvedValue(json(401, body));
    const response = await fetchStorage("/storage/files");
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(body);
    expect(listener).toHaveBeenCalledExactlyOnceWith(PASSWORD_CHANGED_SOURCE.HTTP);
    expect(mocks.renewForRetry).not.toHaveBeenCalled();
    expect(mocks.fetch).toHaveBeenCalledOnce();
  });

  it("普通 401：不上报，仍续期重放一次", async () => {
    mocks.fetch
      .mockResolvedValueOnce(json(401, { code: 401, message: "token revoked", data: null }))
      .mockResolvedValueOnce(json(200, { code: 0, message: "ok", data: {} }));
    const response = await fetchStorage("/storage/files");
    expect(response.status).toBe(200);
    expect(listener).not.toHaveBeenCalled();
    expect(mocks.renewForRetry).toHaveBeenCalledOnce();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });
});
