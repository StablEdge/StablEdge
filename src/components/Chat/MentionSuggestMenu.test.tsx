// @vitest-environment jsdom
/**
 * `@` 同事下拉：状态提示文案（空 / 加载失败 / 结果截断）与部门副标题。
 * 文案直接取 zh-CN locale，确认 key 与中文都接上。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import zhCnChat from "../../i18n/locales/zh-CN/chat.json";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => (zhCnChat as Record<string, string>)[key] ?? key,
  }),
}));
vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: () => undefined,
}));

import { MentionSuggestMenu } from "./MentionSuggestMenu";
import type { ColleagueBrief } from "./colleagueMentions";

const ZHANG_RD: ColleagueBrief = {
  user_uuid: "u-1",
  company_user_uuid: "cu-1",
  username: "zhangsan",
  real_name: "张三",
  department_name: "研发部",
};
const ZHANG_SALES: ColleagueBrief = {
  user_uuid: "u-2",
  company_user_uuid: "cu-2",
  username: "zhangsan2",
  real_name: "张三",
  department_name: "销售部",
};
const NICK_ONLY: ColleagueBrief = {
  user_uuid: "u-3",
  company_user_uuid: "cu-3",
  username: "lisi",
  real_name: "",
  nickname: "小李",
};

function renderMenu(props: Partial<React.ComponentProps<typeof MentionSuggestMenu>> = {}) {
  return render(
    <div className="relative">
      <MentionSuggestMenu
        open
        colleagues={[]}
        notice={null}
        truncated={false}
        activeIdx={0}
        panelRef={{ current: null }}
        onActiveIdxChange={vi.fn()}
        onPick={vi.fn()}
        onClose={vi.fn()}
        {...props}
      />
    </div>,
  );
}

describe("MentionSuggestMenu", () => {
  it("请求成功但列表为空：显示「没有匹配的同事」", () => {
    renderMenu({ notice: "empty" });
    expect(screen.getByTestId("mention-notice")).toHaveTextContent("没有匹配的同事");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });

  it("请求异常：显示「同事列表加载失败」", () => {
    renderMenu({ notice: "loadFailed" });
    expect(screen.getByTestId("mention-notice")).toHaveTextContent("同事列表加载失败");
  });

  it("truncated 时列表末尾提示输入更多字", () => {
    renderMenu({ colleagues: [ZHANG_RD], truncated: true });
    const hint = screen.getByTestId("mention-truncated");
    expect(hint).toHaveTextContent("结果较多，请输入更多字缩小范围");
    const option = screen.getByRole("option");
    expect(option.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("未截断时不显示截断提示", () => {
    renderMenu({ colleagues: [ZHANG_RD] });
    expect(screen.queryByTestId("mention-truncated")).toBeNull();
  });

  it("同名同事用部门副标题区分；无 real_name 时显示 nickname", () => {
    renderMenu({ colleagues: [ZHANG_RD, ZHANG_SALES, NICK_ONLY] });
    const options = screen.getAllByRole("option");
    expect(options[0]).toHaveTextContent("张三");
    expect(options[0]).toHaveTextContent("研发部");
    expect(options[1]).toHaveTextContent("销售部");
    expect(options[2]).toHaveTextContent("小李");
    expect(options[2]).not.toHaveTextContent("@lisi");
  });

  it("统一选人规则：没有部门时不显示 @username 副标题", () => {
    renderMenu({ colleagues: [{ ...ZHANG_RD, department_name: undefined }] });
    expect(screen.getByRole("option")).toHaveTextContent(/^张三$/);
  });

  it("行带 data-menu-idx 与高亮态，悬停与点击回调原同事对象", () => {
    const onPick = vi.fn();
    const onActiveIdxChange = vi.fn();
    renderMenu({ colleagues: [ZHANG_RD, ZHANG_SALES], activeIdx: 1, onPick, onActiveIdxChange });
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.getAttribute("data-menu-idx"))).toEqual(["0", "1"]);
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    expect(options[0]).toHaveAttribute("aria-selected", "false");
    fireEvent.mouseEnter(options[0]);
    expect(onActiveIdxChange).toHaveBeenCalledWith(0);
    fireEvent.click(options[1]);
    expect(onPick).toHaveBeenCalledWith(ZHANG_SALES);
  });
});
