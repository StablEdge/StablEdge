import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CompanyContext } from "../api/auth/userBackend";
import type { AuthStoreContext } from "./authStoreContext";
import { adoptHostSession } from "./authAdoptHostSession";

const mocks = vi.hoisted(() => ({
  getHostSession: vi.fn(),
  ensureHostToken: vi.fn(),
  opCompanies: vi.fn(),
  invokeCmd: vi.fn(),
  setDeviceId: vi.fn(),
}));

vi.mock("../api/auth/hostCredentials", () => ({
  getHostSession: mocks.getHostSession,
  ensureHostToken: mocks.ensureHostToken,
}));
vi.mock("../api/auth/userBackend", () => ({ opCompanies: mocks.opCompanies }));
vi.mock("../api/auth", () => ({ authManager: { setDeviceId: mocks.setDeviceId } }));
vi.mock("../api/client", () => ({ apiClient: { baseUrl: "http://x/api/v1" } }));
vi.mock("../platform/invoke", () => ({ invokeCmd: mocks.invokeCmd }));

function company(companyUuid: string): CompanyContext {
  return {
    companyUuid,
    companyUserUuid: `cu-${companyUuid}`,
    companyName: companyUuid,
    shortName: companyUuid,
    logoUrl: "",
    status: 1,
    companyStatus: 1,
    ownershipDepartment: null,
  };
}

function makeCtx() {
  const persistCompanySession = vi.fn(async () => true);
  const persistPersonalSession = vi.fn(async () => true);
  return {
    ctx: { persistCompanySession, persistPersonalSession } as unknown as AuthStoreContext,
    persistCompanySession,
    persistPersonalSession,
  };
}

describe("adoptHostSession", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.invokeCmd.mockResolvedValue("device");
    mocks.ensureHostToken.mockImplementation(async (req?: { userFirst?: boolean }) => ({
      token: req?.userFirst ? "user-token" : "enterprise-token",
    }));
    mocks.opCompanies.mockResolvedValue([company("c1"), company("c2")]);
  });

  it("returns null when the host has no session so the keyring restore runs", async () => {
    mocks.getHostSession.mockResolvedValue(null);
    const { ctx, persistCompanySession } = makeCtx();

    await expect(adoptHostSession(ctx)).resolves.toBeNull();
    expect(persistCompanySession).not.toHaveBeenCalled();
  });

  it("takes over the live host session without handing a new one to the host", async () => {
    mocks.getHostSession.mockResolvedValue({
      userUuid: "u1",
      username: "alice",
      companyUuid: "c2",
    });
    const { ctx, persistCompanySession } = makeCtx();

    await expect(adoptHostSession(ctx)).resolves.toBe(true);
    expect(mocks.opCompanies).toHaveBeenCalledWith(
      expect.objectContaining({ token: "user-token", deviceId: "device" }),
    );
    expect(persistCompanySession).toHaveBeenCalledWith(
      expect.objectContaining({
        userUuid: "u1",
        userAccess: "user-token",
        enterpriseToken: "enterprise-token",
        handoff: "host-already-authoritative",
        company: expect.objectContaining({ companyUuid: "c2" }),
      }),
    );
  });

  it("takes over a personal host session (user, no company) without listing companies", async () => {
    mocks.getHostSession.mockResolvedValue({ userUuid: "u1", username: "bob", companyUuid: "" });
    const { ctx, persistCompanySession, persistPersonalSession } = makeCtx();

    await expect(adoptHostSession(ctx)).resolves.toBe(true);
    expect(mocks.opCompanies).not.toHaveBeenCalled();
    expect(mocks.ensureHostToken).toHaveBeenCalledWith({ userFirst: true });
    expect(persistCompanySession).not.toHaveBeenCalled();
    expect(persistPersonalSession).toHaveBeenCalledWith({
      userUuid: "u1",
      userAccess: "user-token",
      handoff: "host-already-authoritative",
      username: "bob",
    });
  });

  it("sends a personal host session that must change password to the change page first", async () => {
    mocks.getHostSession.mockResolvedValue({
      userUuid: "u1",
      username: "bob",
      companyUuid: "",
      mustChangePassword: true,
    });
    const { ctx, persistPersonalSession } = makeCtx();

    await expect(adoptHostSession(ctx)).resolves.toBe("password_change_required");
    expect(persistPersonalSession).not.toHaveBeenCalled();
  });

  it("falls back when the host company is no longer selectable", async () => {
    mocks.getHostSession.mockResolvedValue({ userUuid: "u1", username: null, companyUuid: "gone" });
    const { ctx, persistCompanySession } = makeCtx();

    await expect(adoptHostSession(ctx)).resolves.toBeNull();
    expect(persistCompanySession).not.toHaveBeenCalled();
  });
});
