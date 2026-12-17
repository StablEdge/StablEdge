/** CI/CD 运行状态 → 图标（徽标、弹层、运行详情共用；色调见 `cicdLogic.STATE_TONE`）。 */
import {
  CheckCircle2,
  CircleSlash,
  Clock,
  Loader2,
  PlayCircle,
  XCircle,
  type LucideIcon,
} from "../../shared/ui/icons";
import type { CicdRunState } from "../../generated/commands";

export const STATE_ICON: Readonly<Record<CicdRunState, LucideIcon>> = {
  queued: Clock,
  running: Loader2,
  manual: PlayCircle,
  success: CheckCircle2,
  failed: XCircle,
  canceled: CircleSlash,
  skipped: CircleSlash,
};

/** 图标的附加 class：运行中转圈。 */
export function stateIconClass(state: CicdRunState): string {
  return state === "running" ? "animate-spin" : "";
}
