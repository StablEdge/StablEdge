import type { ComponentProps } from "react";
import { PlanCard } from "../../../components/Chat/chatCards";
import { planAnchorId } from "../../../entities/chat/planAnchor";

/**
 * 带定位锚点的方案卡：外层挂 `data-conversation-find-segment="plan:<plan_id>"`，
 * 系统通知「有事项待确认」点击后按它滚到这张卡（见 `useRevealHighlight`）。
 */
export function AnchoredPlanCard(props: ComponentProps<typeof PlanCard>) {
  return (
    <div data-conversation-find-segment={planAnchorId(props.plan.plan_id)}>
      <PlanCard {...props} />
    </div>
  );
}
