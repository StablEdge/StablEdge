/** 外部人员执行风险提示（Q308 后续）：设置页有仓库设为公开时提示一次；外部人员的待接入在接入按钮旁再提示。 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import type { IntakeItem } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { IssueIntakeRepoAccess } from "../../settings/tabs/access/IssueIntakeRepoAccess";
import { REPO_ACCESS_PUBLIC } from "../../settings/tabs/access/repoAccess";
import { ACTOR_TRUST_EXTERNAL, ACTOR_TRUST_MEMBER } from "./actorTrust";
import { EXTERNAL_RISK_ACCEPT_TEST_ID, EXTERNAL_RISK_REPO_TEST_ID } from "./externalRiskConstants";
import { IntakeDetail } from "./IntakeDetail";
import { useIntakeStore } from "./intakeStore";
import { intakeItem } from "./intakeTestFixtures";

const REPOS = "acme/app\nacme/lib";
// 原文案「你接入后」；用户 11-19 定「接入」统一改「接受」，只换了这个词。
const RISK = "公开仓库里任何人都能提 issue；你接受后，Agent 会在本机按你的权限执行命令。";

function withTrust(actorTrust: string): IntakeItem {
  return { ...intakeItem(), actorTrust } as IntakeItem;
}

function renderRepoAccess(value: Record<string, typeof REPO_ACCESS_PUBLIC>) {
  render(<IssueIntakeRepoAccess repos={REPOS} value={value} onChange={() => undefined} />);
}

describe("external risk notice", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });
  beforeEach(() => {
    useIntakeStore.setState(useIntakeStore.getInitialState(), true);
  });

  it("settings shows the notice once only when some repo is public", () => {
    renderRepoAccess({ "acme/lib": REPO_ACCESS_PUBLIC });
    expect(screen.getByTestId(EXTERNAL_RISK_REPO_TEST_ID).textContent).toBe(RISK);
    expect(screen.getAllByText(RISK)).toHaveLength(1);
  });

  it("settings hides the notice when every repo is private", () => {
    renderRepoAccess({});
    expect(screen.getByTestId("intake-repo-access")).toBeTruthy();
    expect(screen.queryByTestId(EXTERNAL_RISK_REPO_TEST_ID)).toBeNull();
  });

  it("intake detail warns next to accept for an external actor", () => {
    render(<IntakeDetail item={withTrust(ACTOR_TRUST_EXTERNAL)} onAccepted={() => undefined} />);
    const notice = screen.getByTestId(EXTERNAL_RISK_ACCEPT_TEST_ID);
    expect(notice.textContent).toBe(RISK);
    expect(notice.getAttribute("class")).toContain("text-warning");
  });

  it("intake detail shows no notice for a member or a missing trust", () => {
    const { unmount } = render(
      <IntakeDetail item={withTrust(ACTOR_TRUST_MEMBER)} onAccepted={() => undefined} />,
    );
    expect(screen.queryByTestId(EXTERNAL_RISK_ACCEPT_TEST_ID)).toBeNull();
    unmount();
    render(<IntakeDetail item={intakeItem()} onAccepted={() => undefined} />);
    expect(screen.queryByTestId(EXTERNAL_RISK_ACCEPT_TEST_ID)).toBeNull();
  });
});
