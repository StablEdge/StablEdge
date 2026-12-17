import { beforeAll, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { initI18n } from "../../../i18n";
import { IntakeDetail } from "./IntakeDetail";
import { IntakeList } from "./IntakeList";
import { intakeItem } from "./intakeTestFixtures";

const COLLEAGUE_UUID = "0f9a6c1e-3a2b-4c5d-8e7f-001122334455";
const NAMED = intakeItem({ source: "colleague", actor: COLLEAGUE_UUID, actorDisplay: "Alice" });
const UNNAMED = intakeItem({ source: "colleague", actor: COLLEAGUE_UUID, actorDisplay: null });
/** 发起人那一行与列表行尾的发起人（来源标签「同事转发」也含「同事」，所以连前后缀一起断言）。 */
const DETAIL_ACTOR = (actor: string) => `发起人：${actor}`;
const LIST_ACTOR = (actor: string) => `${actor} · `;
const COLLEAGUE_LABEL = "同事";
const NOTE_LABEL = "附言";

function renderDetail(item = NAMED) {
  render(<IntakeDetail item={item} onAccepted={() => undefined} />);
  return screen.getByTestId("intake-detail");
}

function renderList(item = NAMED) {
  render(<IntakeList items={[item]} selectedId={null} onSelect={() => undefined} />);
  return screen.getByTestId("intake-list");
}

describe("intake actor label and note", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("shows the actor display name in the detail and the list", () => {
    expect(renderDetail().textContent).toContain(DETAIL_ACTOR("Alice"));
    expect(renderList().textContent).toContain(LIST_ACTOR("Alice"));
    expect(document.body.textContent).not.toContain(COLLEAGUE_UUID);
  });

  it("falls back to the colleague label without leaking the raw actor id", () => {
    const detail = renderDetail(UNNAMED).textContent ?? "";
    expect(detail).toContain(DETAIL_ACTOR(COLLEAGUE_LABEL));
    const list = renderList(UNNAMED).textContent ?? "";
    expect(list).toContain(LIST_ACTOR(COLLEAGUE_LABEL));
    expect(document.body.textContent).not.toContain(COLLEAGUE_UUID);
  });

  it("shows the note section in the detail only when there is a note", () => {
    const withNote = intakeItem({ ...NAMED, id: "in-note", note: "麻烦今天看一下" });
    renderDetail(withNote);
    const note = screen.getByTestId("intake-note");
    expect(note.textContent).toContain(NOTE_LABEL);
    expect(note.textContent).toContain("麻烦今天看一下");
  });

  it("renders no note section for an empty note and never shows the note in the list", () => {
    renderDetail(intakeItem({ ...NAMED, note: "   " }));
    expect(screen.queryByTestId("intake-note")).toBeNull();
    const list = renderList(intakeItem({ ...NAMED, id: "in-note", note: "麻烦今天看一下" }));
    expect(list.textContent).not.toContain("麻烦今天看一下");
  });
});
