import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { MOTION_PREF_ALWAYS, MOTION_PREF_SYSTEM } from "../../shared/theme/motionPreference";
import { MOTION_FORCED_ATTR, REDUCED_MOTION_QUERY } from "../../shared/ui/motion/constants";
import { useThemeStore } from "../../stores/themeStore";
import { MotionOffNotice } from "./MotionOffNotice";
import { useMotionOffNoticeOwner } from "./motionOffNoticeStore";

const NOTICE = "motion-off-notice";
const ENABLE = "始终开启动效";
const CLOSE = "close";

const dismissButton = (onClick: () => void) => (
  <button type="button" onClick={onClick}>
    {CLOSE}
  </button>
);

/** 可在运行中翻转的系统「减少动态效果」。 */
function stubSystem(initial: boolean): { set: (next: boolean) => void } {
  let reduce = initial;
  const listeners = new Set<() => void>();
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        get matches() {
          return query === REDUCED_MOTION_QUERY && reduce;
        },
        media: query,
        addEventListener: (_type: string, cb: () => void) => listeners.add(cb),
        removeEventListener: (_type: string, cb: () => void) => listeners.delete(cb),
      }) as unknown as MediaQueryList,
  );
  return {
    set(next) {
      reduce = next;
      act(() => {
        for (const cb of listeners) cb();
      });
    },
  };
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useThemeStore.setState({ motionPreference: MOTION_PREF_SYSTEM, motionOffNoticeDismissed: false });
  useMotionOffNoticeOwner.setState({ owner: null });
});

afterEach(() => {
  vi.restoreAllMocks();
  useThemeStore.setState({ motionPreference: MOTION_PREF_SYSTEM, motionOffNoticeDismissed: false });
});

describe("系统关了动画的一次性提示", () => {
  it("跟随系统且系统关了动画时显示说明和「始终开启动效」", () => {
    stubSystem(true);
    render(<MotionOffNotice dismissButton={dismissButton} />);
    const notice = screen.getByTestId(NOTICE);
    expect(notice).toHaveTextContent("系统已关闭动画效果");
    expect(notice).toHaveAttribute("role", "status");
    expect(screen.getByRole("button", { name: ENABLE })).toBeInTheDocument();
  });

  it("点「始终开启动效」：写入设置、根节点挂属性、记下不再提示，提示消失", () => {
    stubSystem(true);
    render(<MotionOffNotice dismissButton={dismissButton} />);
    fireEvent.click(screen.getByRole("button", { name: ENABLE }));
    const state = useThemeStore.getState();
    expect(state.motionPreference).toBe(MOTION_PREF_ALWAYS);
    expect(state.motionOffNoticeDismissed).toBe(true);
    expect(document.documentElement.hasAttribute(MOTION_FORCED_ATTR)).toBe(true);
    expect(screen.queryByTestId(NOTICE)).toBeNull();
  });

  it("点关闭：设置不变，记下不再提示，提示消失", () => {
    stubSystem(true);
    render(<MotionOffNotice dismissButton={dismissButton} />);
    fireEvent.click(screen.getByRole("button", { name: CLOSE }));
    const state = useThemeStore.getState();
    expect(state.motionPreference).toBe(MOTION_PREF_SYSTEM);
    expect(state.motionOffNoticeDismissed).toBe(true);
    expect(screen.queryByTestId(NOTICE)).toBeNull();
  });

  it("关过一次（持久化）以后不再弹", () => {
    stubSystem(true);
    useThemeStore.setState({ motionOffNoticeDismissed: true });
    render(<MotionOffNotice dismissButton={dismissButton} />);
    expect(screen.queryByTestId(NOTICE)).toBeNull();
  });

  it("已选始终开启时不显示", () => {
    stubSystem(true);
    useThemeStore.setState({ motionPreference: MOTION_PREF_ALWAYS });
    render(<MotionOffNotice dismissButton={dismissButton} />);
    expect(screen.queryByTestId(NOTICE)).toBeNull();
  });

  it("跟着系统设置实时出现和消失", () => {
    const system = stubSystem(false);
    render(<MotionOffNotice dismissButton={dismissButton} />);
    expect(screen.queryByTestId(NOTICE)).toBeNull();
    system.set(true);
    expect(screen.getByTestId(NOTICE)).toBeInTheDocument();
    system.set(false);
    expect(screen.queryByTestId(NOTICE)).toBeNull();
  });

  it("分栏挂了多份时只出一条，占位的那份卸载后由另一份接上", () => {
    stubSystem(true);
    const first = render(<MotionOffNotice dismissButton={dismissButton} />);
    render(<MotionOffNotice dismissButton={dismissButton} />);
    expect(screen.getAllByTestId(NOTICE)).toHaveLength(1);
    first.unmount();
    expect(screen.getAllByTestId(NOTICE)).toHaveLength(1);
  });
});
