/**
 * 每个 HTML 文件已加的注释标记（编号圆点）。只在本次会话的内存里，不落盘：
 * 标记的真相在输入框 chip / 已发消息里，这里只负责预览上的编号与计数。
 *
 * 退出注释模式只清圆点、不重置编号：输入框里可能还留着上一轮的 chip，编号要一直递增才不会撞号。
 * 内存里的编号重启后归零，所以保存时由调用方结合输入框里已有的 chip 定号（`addPin` 的 id）。
 */
import { create } from "zustand";
import type { BoxRect } from "./geometry";

export interface HtmlAnnotationPin {
  id: number;
  /** 注释写进了哪个对话的输入框：chip 从那里删掉时圆点跟着去掉。 */
  threadId: string;
  selector: string;
  comment: string;
  hasShot: boolean;
  /** 框选注释的区域（页面坐标）：编号画在框的左上角，不按选择器定位。 */
  region?: BoxRect;
}

interface HtmlAnnotationState {
  pins: Record<string, HtmlAnnotationPin[]>;
  /** 每个文件下一个编号，本次会话内只增不减。 */
  nextId: Record<string, number>;
  addPin: (file: string, pin: HtmlAnnotationPin) => HtmlAnnotationPin;
  peekNextId: (file: string) => number;
  clearPins: (file: string) => void;
  /** 去掉这些编号的圆点（对应的 chip 已从输入框删掉或已发送）。 */
  removePins: (file: string, ids: ReadonlySet<number>) => void;
}

const FIRST_ID = 1;
const EMPTY: readonly HtmlAnnotationPin[] = [];

export const useHtmlAnnotationStore = create<HtmlAnnotationState>((set, get) => ({
  pins: {},
  nextId: {},
  peekNextId: (file) => get().nextId[file] ?? FIRST_ID,
  addPin: (file, pin) => {
    set((state) => ({
      pins: { ...state.pins, [file]: [...(state.pins[file] ?? []), pin] },
      nextId: { ...state.nextId, [file]: Math.max(get().peekNextId(file), pin.id + 1) },
    }));
    return pin;
  },
  removePins: (file, ids) => {
    const current = get().pins[file];
    if (!current?.some((pin) => ids.has(pin.id))) return;
    set((state) => ({
      pins: { ...state.pins, [file]: current.filter((pin) => !ids.has(pin.id)) },
    }));
  },
  clearPins: (file) =>
    set((state) => {
      const pins = { ...state.pins };
      delete pins[file];
      return { pins };
    }),
}));

export function usePinsOf(file: string): readonly HtmlAnnotationPin[] {
  return useHtmlAnnotationStore((state) => state.pins[file] ?? EMPTY);
}
