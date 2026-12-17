/**
 * 对话访问范围在界面上的两样共用件：两种范围的外观（面板选项和按钮小图标都从这一份取），以及
 * 「本对话现在生效的是哪个值」。
 */
import { FolderLock, Lock, Monitor } from "../../shared/ui/icons";
import { useConfigStore } from "../../stores/configStore";
import {
  threadAccessScopeOverride,
  useThreadAccessScopeStore,
  type ThreadAccessScopeValue,
} from "../../stores/threadAccessScopeStore";
import { ACCESS_SCOPE } from "./constants";

/**
 * 两种范围各自的图标、图标色与文案键（`chat` 命名空间）。
 *
 * `Icon` 用在面板选项（14px），`ChipIcon` 用在按钮上（12px）：带锁文件夹在 12px、系统缩放 100% 下
 * 锁会糊成一团，所以按钮上受限模式只用一把锁。
 */
export const ACCESS_SCOPE_LOOK = {
  [ACCESS_SCOPE.RESTRICTED]: {
    Icon: FolderLock,
    ChipIcon: Lock,
    tone: "text-success",
    label: "picker.scope.restricted",
    desc: "picker.scope.restrictedDesc",
  },
  [ACCESS_SCOPE.FULL]: {
    Icon: Monitor,
    ChipIcon: Monitor,
    tone: "text-warning",
    label: "picker.scope.full",
    desc: "picker.scope.fullDesc",
  },
} as const;

/**
 * 本对话生效的访问范围：单独设的值优先，否则跟随全局。全局值是用户配置的 `accessScope`，
 * 不在访问范围镜像里。`threadKey` 是对话 id，草稿用草稿键。
 *
 * 用户配置在启动早期还没读到（`config` 为 null），这时按受限显示：和宿主读不到时的判定一致，
 * 不能在读到之前先显示成更宽的全局模式。
 */
export function useThreadAccessScope(threadKey: string): {
  scope: ThreadAccessScopeValue;
  globalScope: ThreadAccessScopeValue;
  explicit: boolean;
} {
  const globalScope = useConfigStore(
    (state) => state.config?.accessScope ?? ACCESS_SCOPE.RESTRICTED,
  );
  const override = useThreadAccessScopeStore((state) =>
    threadAccessScopeOverride(state, threadKey),
  );
  return { scope: override ?? globalScope, globalScope, explicit: override !== null };
}
