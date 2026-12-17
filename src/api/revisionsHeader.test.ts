import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform/invoke")>()),
  invokeCmd,
}));

import { AuthManagerRefresh } from "./auth/AuthManagerRefresh";
import {
  forwardResponseRevisions,
  parseRevisionsHeader,
  resetForwardedRevisions,
  REVISIONS_HEADER,
} from "./revisionsHeader";

class TestAuthManager extends AuthManagerRefresh {}

function withHeader(value: string | null, status = 200): Response {
  const headers = new Headers();
  if (value !== null) headers.set(REVISIONS_HEADER, value);
  return new Response("{}", { status, headers });
}

beforeEach(() => {
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue([]);
  resetForwardedRevisions();
});

describe("parseRevisionsHeader", () => {
  it("keeps positive integers and drops parameters and malformed items", () => {
    expect(
      parseRevisionsHeader("skill_catalog=42, notifications=7;ts=1, seat=-1, =4, x, q=abc"),
    ).toEqual({ skill_catalog: 42, notifications: 7 });
  });
});

describe("forwardResponseRevisions", () => {
  it("forwards the header to the host once per distinct value", () => {
    expect(forwardResponseRevisions(withHeader("quota=3"))).toBe(true);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.SYNC_NOTE_REVISIONS, {
      revisions: { quota: 3 },
      skillCatalogRevision: null,
    });
    expect(forwardResponseRevisions(withHeader("quota=3"))).toBe(false);
    expect(forwardResponseRevisions(withHeader(null))).toBe(false);
    expect(invokeCmd).toHaveBeenCalledOnce();
    resetForwardedRevisions();
    expect(forwardResponseRevisions(withHeader("quota=3"))).toBe(true);
  });
});

describe("AuthManagerRefresh wires the revisions header", () => {
  it("forwards headers from successful api and dab responses", async () => {
    const manager = new TestAuthManager();
    await manager.responseWithRetry(
      vi.fn().mockResolvedValue(withHeader("skill_catalog=5")),
      false,
      true,
    );
    await manager.responseWithRetry(
      vi.fn().mockResolvedValue(withHeader("notifications=9")),
      false,
      false,
      "dab",
    );
    expect(invokeCmd).toHaveBeenCalledWith(CMD.SYNC_NOTE_REVISIONS, {
      revisions: { skill_catalog: 5 },
      skillCatalogRevision: null,
    });
    expect(invokeCmd).toHaveBeenCalledWith(CMD.SYNC_NOTE_REVISIONS, {
      revisions: { notifications: 9 },
      skillCatalogRevision: null,
    });
  });

  it("forwards the header of the retried response after renewal", async () => {
    const manager = new TestAuthManager();
    vi.spyOn(manager, "renewForRetry").mockResolvedValue(true);
    const request = vi
      .fn()
      .mockResolvedValueOnce(withHeader(null, 401))
      .mockResolvedValueOnce(withHeader("quota=2"));
    await manager.responseWithRetry(request, false);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.SYNC_NOTE_REVISIONS, {
      revisions: { quota: 2 },
      skillCatalogRevision: null,
    });
  });

  it("ignores failed responses", async () => {
    const manager = new TestAuthManager();
    await expect(
      manager.responseWithRetry(vi.fn().mockResolvedValue(withHeader("quota=4", 500)), false),
    ).rejects.toThrow();
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});
