import { RingSpinner } from "../../../shared/ui/RingSpinner";

const NAV_BUSY_SPINNER_SIZE = 20;

/** 加载层的位置（视口坐标）：取点击时已展开的导航外框。 */
export interface NavBusyRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export function navBusyRect(nav: HTMLElement): NavBusyRect {
  const { top, left, width, height } = nav.getBoundingClientRect();
  return { top, left, width, height };
}

/**
 * 跳到较早的问题时要补页、挂载，对话会卡一阵：盖在导航上的磨砂加载层，跳转落定才撤。
 * 期间导航带 `.is-busy` 保持展开，鼠标移开也不收起；加载层同时挡住重复点击。
 * 与预览卡一样用 fixed 定位、作为 nav 的兄弟节点：放进 nav 会跟着它的滚动内容走。
 */
export function QuestionNavBusy({ rect, label }: { rect: NavBusyRect; label: string }) {
  return (
    <div
      className="sd-questionNav-busy"
      role="status"
      aria-live="polite"
      data-testid="question-nav-busy"
      style={rect}
    >
      <RingSpinner size={NAV_BUSY_SPINNER_SIZE} label={label} />
    </div>
  );
}
