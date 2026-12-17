import { useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import { SIDEBAR_THREAD_FIRST_COUNT } from "./constants";

/** 分页记在「是为哪条当前对话展开的」上：切到别的对话后收回最近 N 条（设计稿 ①）。 */
interface Paging {
  count: number;
  forActive: string | null;
}

interface Hold {
  /** 开始点选时的当前对话。 */
  linger: string | null;
}

export interface SidebarListHold {
  visibleCount: number;
  /** 开始点选时的当前对话；已切走时它所在的那条点选期间继续留在底部。 */
  lingerId: string | null;
  setCount: (count: number) => void;
  rootRef: RefObject<HTMLDivElement | null>;
  onPointerDownCapture: (event: PointerEvent<HTMLDivElement>) => void;
}

/** 左栏里的每一列对话（项目根层、各子抽屉）根节点都带这个属性；在任一列里按下都算还在点选。 */
const LIST_SELECTOR = "[data-sidebar-thread-list]";

/**
 * 左栏连续点选期间不收起：在任一列对话里按下指针就算在点选，这时点开别的对话，已展开的条数和
 * 底部临时保留的那条都不动，免得列表在手底下跳；在列表外按下指针（滚动条等列表的祖先除外）或
 * 窗口失焦，才按当前对话收回最近 N 条。
 */
export function useSidebarListHold(active: string | null): SidebarListHold {
  const [paging, setPaging] = useState<Paging>({
    count: SIDEBAR_THREAD_FIRST_COUNT,
    forActive: active,
  });
  const [hold, setHold] = useState<Hold | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  // 列表内（含经 Portal 冒泡上来的菜单）按下的那次原生事件；document 上再收到它时不算离开。
  const insideEventRef = useRef<Event | null>(null);

  useEffect(() => {
    const release = () => {
      if (!hold) return;
      setHold(null);
      setPaging((prev) =>
        prev.forActive === active ? prev : { count: SIDEBAR_THREAD_FIRST_COUNT, forActive: active },
      );
    };
    const onPointerDown = (event: Event) => {
      const target = event.target;
      const inList = target instanceof Element && target.closest(LIST_SELECTOR) !== null;
      if (event === insideEventRef.current || inList) {
        if (!hold) setHold({ linger: active });
        return;
      }
      const root = rootRef.current;
      if (root && target instanceof Node && target.contains(root)) return;
      release();
    };
    // 冒泡阶段：React 根节点上的 onPointerDownCapture 先记下经 Portal 来的列表内事件。
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("blur", release);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("blur", release);
    };
  }, [hold, active]);

  return {
    visibleCount: paging.forActive === active || hold ? paging.count : SIDEBAR_THREAD_FIRST_COUNT,
    lingerId: hold && hold.linger !== active ? hold.linger : null,
    setCount: (count) => setPaging({ count, forActive: active }),
    rootRef,
    onPointerDownCapture: (event) => {
      insideEventRef.current = event.nativeEvent;
    },
  };
}
