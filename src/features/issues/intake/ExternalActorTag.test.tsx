/** 「外部人员」标签（Q308）：组件本身、待接入卡片、任务卡片（统一列表的待接入行与任务行）。 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { IntakeItem, IssueRecord } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { issueRecord } from "../issueTestFixtures";
import { intakeRow, issueRow } from "../list/groupRows";
import { IssueListRowItem } from "../list/IssueListRowItem";
import { RowSourceTags } from "../list/SourceTag";
import { ACTOR_TRUST_EXTERNAL, actorTrustOf } from "./actorTrust";
import { ExternalActorTag } from "./ExternalActorTag";
import { IntakeList } from "./IntakeList";
import { intakeItem } from "./intakeTestFixtures";

const LABEL = "外部人员";
const NOW = 1_800_000_000_000;

function externalItem(): IntakeItem {
  return { ...intakeItem(), actorTrust: ACTOR_TRUST_EXTERNAL } as IntakeItem;
}

function externalIssue(): IssueRecord {
  return { ...issueRecord({ id: "ext-issue" }), actorTrust: ACTOR_TRUST_EXTERNAL } as IssueRecord;
}

describe("ExternalActorTag", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("renders only for external actors; missing or unknown trust means member", () => {
    expect(actorTrustOf(intakeItem())).toBe("member");
    expect(actorTrustOf({ ...intakeItem(), actorTrust: "weird" } as unknown as IntakeItem)).toBe(
      "member",
    );
    const { container } = render(<ExternalActorTag subject={intakeItem()} />);
    expect(container.textContent).toBe("");
    render(<ExternalActorTag subject={externalItem()} />);
    expect(screen.getByText(LABEL).getAttribute("data-tone")).toBe("warning");
  });

  it("shows on the intake card", () => {
    render(<IntakeList items={[externalItem()]} selectedId={null} onSelect={() => undefined} />);
    expect(screen.getByTestId("intake-list").textContent).toContain(LABEL);
  });

  it("shows on intake rows and task rows of the unified list", () => {
    const { container } = render(
      <ul>
        <IssueListRowItem
          row={intakeRow(externalItem())}
          active={false}
          now={NOW}
          onOpen={vi.fn()}
        />
        <IssueListRowItem
          row={issueRow(externalIssue())}
          active={false}
          now={NOW}
          onOpen={vi.fn()}
        />
        <IssueListRowItem row={issueRow(issueRecord())} active={false} now={NOW} onOpen={vi.fn()} />
      </ul>,
    );
    expect(screen.getAllByText(LABEL)).toHaveLength(2);
    expect(container.textContent).toContain(LABEL);
  });

  it("shows next to the source tag that the issues page renders", () => {
    render(
      <ul>
        <IssueListRowItem
          row={intakeRow(externalItem())}
          active={false}
          now={NOW}
          onOpen={vi.fn()}
          renderSource={(row) => <RowSourceTags row={row} />}
        />
      </ul>,
    );
    expect(screen.getAllByText(LABEL)).toHaveLength(1);
  });
});
