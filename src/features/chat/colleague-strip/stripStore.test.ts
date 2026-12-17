/** 同事提示条的会话内状态：待接受列表的基线、在提示条里看过的新单、点 × 记下的到达标记。 */
import { beforeEach, describe, expect, it } from "vitest";
import { intakeItem, intakeListing } from "../../issues/intake/intakeTestFixtures";
import { useColleagueStripStore } from "./stripStore";

const store = () => useColleagueStripStore.getState();

beforeEach(() => {
  useColleagueStripStore.setState(useColleagueStripStore.getInitialState(), true);
});

describe("待接受列表的基线", () => {
  it("还没读到列表时不记", () => {
    store().observeIntake(null);
    expect(store().intakeBaseline).toBeNull();
  });

  it("第一次读到时记下已有的待处理单，之后列表再变也不改", () => {
    store().observeIntake(
      intakeListing([
        intakeItem({ id: "in-1" }),
        intakeItem({ id: "in-2" }),
        intakeItem({ id: "in-done", state: "accepted" }),
      ]),
    );
    expect([...(store().intakeBaseline ?? [])]).toEqual(["in-1", "in-2"]);

    store().observeIntake(intakeListing([intakeItem({ id: "in-1" }), intakeItem({ id: "in-3" })]));
    expect([...(store().intakeBaseline ?? [])]).toEqual(["in-1", "in-2"]);
  });

  it("第一次读到的是空列表也算有了基线，之后来的都是新单", () => {
    store().observeIntake(intakeListing([]));
    expect(store().intakeBaseline).not.toBeNull();
    expect(store().intakeBaseline?.size).toBe(0);
  });
});

describe("在提示条里看过的新单", () => {
  it("累加并去重；没有新的不换引用（不触发多余的重算）", () => {
    store().markIntakeRead(["in-1"]);
    store().markIntakeRead(["in-1", "in-2"]);
    const read = store().intakeRead;
    expect([...read]).toEqual(["in-1", "in-2"]);

    store().markIntakeRead(["in-2"]);
    store().markIntakeRead([]);
    expect(store().intakeRead).toBe(read);
  });
});

describe("点 × 记下的到达标记", () => {
  it("没点过是 null；每次点 × 整批换成当时的标记", () => {
    expect(store().dismissed).toBeNull();
    store().dismiss(["n-a#2", "intake:in-1"]);
    expect([...(store().dismissed ?? [])]).toEqual(["n-a#2", "intake:in-1"]);
    store().dismiss(["n-b#1"]);
    expect([...(store().dismissed ?? [])]).toEqual(["n-b#1"]);
  });
});
