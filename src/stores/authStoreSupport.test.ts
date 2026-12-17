import { describe, expect, it } from "vitest";
import type { CompanyContext } from "../api/auth/userBackend";
import { identityAfterCompany } from "./authStoreSupport";

function token(payload: Record<string, unknown>): string {
  const encoded = btoa(JSON.stringify(payload))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `header.${encoded}.signature`;
}

const company: CompanyContext = {
  companyUuid: "company-uuid",
  companyUserUuid: "member-uuid",
  companyName: "Company",
  shortName: "Company",
  logoUrl: "",
  status: 1,
  companyStatus: 1,
  ownershipDepartment: null,
};

describe("identityAfterCompany", () => {
  it("never lets a legacy JWT user id replace the login response UUID", () => {
    expect(
      identityAfterCompany(
        "5a2f20360bc540f096c115ba79232c6f",
        company,
        token({ sub: "412", user_id: 412, company_uuid: "company-uuid" }),
      ),
    ).toEqual({
      userId: "5a2f20360bc540f096c115ba79232c6f",
      tenantId: "company-uuid",
    });
  });

  it("still accepts the authenticated company UUID from the enterprise token", () => {
    expect(
      identityAfterCompany(
        "5a2f20360bc540f096c115ba79232c6f",
        company,
        token({ sub: "412", company_uuid: "token-company" }),
      ),
    ).toEqual({
      userId: "5a2f20360bc540f096c115ba79232c6f",
      tenantId: "token-company",
    });
  });
});
