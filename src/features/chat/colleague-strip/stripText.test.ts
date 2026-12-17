// @vitest-environment jsdom
/** 同事提示条上的文字：单条的句子、合成一行的摘要、名字兜底、时间。 */
import type { TFunction } from "i18next";
import { beforeAll, describe, expect, it } from "vitest";
import { i18n, initI18n } from "../../../i18n";
import { COLLEAGUE_NOTIFY_EVENT as EVENT } from "../../collab/colleague-notify/notifyRules";
import { formatClockTime, formatMessageTime } from "../../notifications/formatShortTime";
import { STRIP_ROW, STRIP_TARGET } from "./stripConstants";
import type { ColleagueStripItem } from "./stripItems";
import { stripActorName, stripBriefText, stripLineText, stripTimeText } from "./stripText";

let t: TFunction<"chat">;

beforeAll(async () => {
  await initI18n("zh-CN");
  t = i18n.getFixedT("zh-CN", "chat") as TFunction<"chat">;
});

function stripItem(overrides: Partial<ColleagueStripItem> = {}): ColleagueStripItem {
  return {
    id: "n:n-1",
    kind: EVENT.SHARE_REPLIED,
    actor: { display: "张三" },
    title: "好的，下午给你",
    at: 0,
    target: { kind: STRIP_TARGET.IM, ref: "share-1" },
    notificationId: "n-1",
    stamp: "n-1#1",
    ...overrides,
  };
}

const TASK = stripItem({
  id: "n:n-2",
  kind: EVENT.TASK_RECEIVED,
  actor: { display: "王五" },
  title: "修复登录页报错",
  target: { kind: STRIP_TARGET.ISSUES, row: STRIP_ROW.OFFER, ref: "share-2" },
});
const INTAKE = stripItem({
  id: "intake:in-1",
  kind: EVENT.INTAKE_NEW,
  actor: { display: "赵六" },
  title: "更新安装包说明文档",
  target: { kind: STRIP_TARGET.ISSUES, row: STRIP_ROW.INTAKE, ref: "in-1" },
});

describe("单条的句子", () => {
  it("名字后面写什么事和标题", () => {
    expect(stripLineText(stripItem(), t)).toBe("回复了你的转发：好的，下午给你");
    expect(stripLineText(TASK, t)).toBe("派来 1 个任务：修复登录页报错");
    expect(stripLineText(INTAKE, t)).toBe("发来新的待接受请求：更新安装包说明文档");
    const submitted = stripItem({ kind: EVENT.SENT_TASK_SUBMITTED, title: "导出 PDF" });
    expect(stripLineText(submitted, t)).toBe("交回了任务，等待验收：导出 PDF");
  });

  it("没有标题时只写什么事，不留冒号", () => {
    const untitled = stripItem({ kind: EVENT.AGENT_REQUEST, title: "  " });
    expect(stripLineText(untitled, t)).toBe("请求你的 Agent 处理");
  });

  it("同事写的标题只当文字拼进去，不解析里面的标签和占位符", () => {
    const title = "<b>加急</b> {{name}} $t(colleagueStrip.view)";
    expect(stripLineText(stripItem({ title }), t)).toBe(`回复了你的转发：${title}`);
  });
});

describe("名字兜底", () => {
  it("有显示名用显示名；拿不到时新单写「外部人员」，其余写「同事」", () => {
    expect(stripActorName(stripItem(), t)).toBe("张三");
    expect(stripActorName(stripItem({ actor: { display: "" } }), t)).toBe("同事");
    expect(stripActorName({ ...INTAKE, actor: { display: "" } }, t)).toBe("外部人员");
  });
});

describe("合成一行的摘要", () => {
  it("按条目顺序逐条写「谁 做了什么」", () => {
    expect(stripBriefText([stripItem(), TASK], t)).toBe("张三 回复了转发，王五 派来 1 个任务");
  });

  it("最多写 3 条，后面还有就加省略号", () => {
    const three = [stripItem(), TASK, INTAKE];
    expect(stripBriefText(three, t)).toBe("张三 回复了转发，王五 派来 1 个任务，赵六 发来新请求");
    const more = stripItem({ kind: EVENT.SHARE_RECEIVED, actor: { display: "钱七" } });
    expect(stripBriefText([...three, more], t)).toBe(
      "张三 回复了转发，王五 派来 1 个任务，赵六 发来新请求…",
    );
  });

  it("拿不到名字的也用兜底称呼", () => {
    const nameless = stripItem({ kind: EVENT.SENT_TASK_DECLINED, actor: { display: "" } });
    expect(stripBriefText([nameless, INTAKE], t)).toBe("同事 拒绝了任务，赵六 发来新请求");
  });
});

describe("展开列表里的时间", () => {
  const now = new Date(2026, 10, 20, 15, 0);

  it("当天只写时:分", () => {
    const at = new Date(2026, 10, 20, 10, 24);
    expect(stripTimeText(at.getTime(), now)).toBe(formatClockTime(at));
    expect(stripTimeText(at.getTime(), now)).toContain("10:24");
  });

  it("不是当天按消息时间的写法", () => {
    const at = new Date(2026, 10, 18, 9, 5);
    expect(stripTimeText(at.getTime(), now)).toBe(formatMessageTime(at, { now }));
    expect(stripTimeText(at.getTime(), now)).not.toBe(formatClockTime(at));
  });

  it("拿不到时间不显示", () => {
    expect(stripTimeText(0, now)).toBe("");
  });
});
