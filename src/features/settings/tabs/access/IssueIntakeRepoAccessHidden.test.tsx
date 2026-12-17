/** Q308 备用开关：`INTAKE_PUBLIC_REPO_ENABLED` 为 false 时，设置页不渲染仓库公开切换与风险提示。 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { initI18n } from "../../../../i18n";

vi.mock("../../../issues/intake/externalRiskConstants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../issues/intake/externalRiskConstants")>()),
  INTAKE_PUBLIC_REPO_ENABLED: false,
}));

import { EXTERNAL_RISK_REPO_TEST_ID } from "../../../issues/intake/externalRiskConstants";
import { IssueIntakeRepoAccess } from "./IssueIntakeRepoAccess";
import { REPO_ACCESS_PUBLIC } from "./repoAccess";

describe("IssueIntakeRepoAccess with public repos switched off", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("renders nothing even when a repo is already public", () => {
    const { container } = render(
      <IssueIntakeRepoAccess
        repos="acme/app"
        value={{ "acme/app": REPO_ACCESS_PUBLIC }}
        onChange={() => undefined}
      />,
    );
    expect(container.textContent).toBe("");
    expect(screen.queryByTestId("intake-repo-access")).toBeNull();
    expect(screen.queryByTestId(EXTERNAL_RISK_REPO_TEST_ID)).toBeNull();
    expect(screen.queryByRole("radio", { name: "公开" })).toBeNull();
  });
});
