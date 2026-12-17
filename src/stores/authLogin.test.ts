import { describe, expect, it } from "vitest";
import { selectableCompanies } from "./authLogin";
import type { CompanyContext } from "../api/auth/userBackend";

const base: CompanyContext = {
  companyUuid: "co-1",
  companyUserUuid: "mem-1",
  companyName: "Acme",
  shortName: "AC",
  logoUrl: "",
  status: 1,
  companyStatus: 1,
  ownershipDepartment: null,
};

describe("selectableCompanies", () => {
  it("keeps active affiliations, drops inactive and duplicate rows for the same company", () => {
    const listed = selectableCompanies([
      base,
      { ...base, companyUserUuid: "mem-2", status: 0 },
      { ...base, companyUserUuid: "mem-3", companyStatus: 2 },
      { ...base, companyUserUuid: "mem-4", status: null, companyStatus: null },
      {
        ...base,
        companyUuid: "co-2",
        companyUserUuid: "mem-5",
        status: null,
        companyStatus: null,
      },
    ]);
    expect(listed.map((item) => item.companyUserUuid)).toEqual(["mem-1", "mem-5"]);
  });
});
