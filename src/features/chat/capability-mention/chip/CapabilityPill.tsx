import { useEffect, useLayoutEffect, useRef } from "react";
import type { CapabilityRef } from "../../../../entities/chat";
import { ChatChip } from "../../chips/ChatChip";
import { openCapabilityRef } from "../../chips/chatChipOpeners";
import { useActivationThreadKey } from "../../../plugin-workspace/usePluginActivation";
import { CapabilityChipCard } from "./CapabilityChipCard";
import {
  CAPABILITY_CHIP_KIND,
  capabilityChipClass,
  fillCapabilityChip,
} from "../ref/capabilityChip";
import { CAP_ORB_RING_BUBBLE_CLASS } from "./capabilityChipStyles";
import {
  ensureCapabilitySnapshot,
  ensureCapabilityTools,
  useCapabilityLookup,
} from "../catalog/capabilitySnapshotStore";
import { capabilityStatusOf } from "./capabilityStatus";
import { CAPABILITY_KIND, CAPABILITY_REASON } from "../ref/constants";

export interface CapabilityPillProps {
  reference: CapabilityRef;
}

/**
 * 已发气泡里的能力引用：与输入框包裹画同一套 DOM（`fillCapabilityChip`），按「当前」状态画
 * （发送后被卸载 / 断开的照样变虚线框或挂角标）。单击选中并弹悬停卡，双击跳能力页。
 * 插件卡的「接入方式」按当前显示的对话看（气泡只在当前对话里画）。
 */
export function CapabilityPill({ reference }: CapabilityPillProps) {
  const lookup = useCapabilityLookup();
  const threadKey = useActivationThreadKey();
  const status = capabilityStatusOf(reference, lookup, null);
  const bodyRef = useRef<HTMLSpanElement>(null);
  const serverId =
    reference.kind === CAPABILITY_KIND.MCP_TOOL ? status.server?.serverId : undefined;

  useEffect(() => {
    void ensureCapabilitySnapshot();
  }, []);
  useEffect(() => {
    if (serverId) void ensureCapabilityTools(serverId);
  }, [serverId]);
  // 气泡每次渲染都会重新解析 marker，按字段而不是对象身份重画，免得插件图标反复闪。
  const { kind, title, target } = reference;
  useLayoutEffect(() => {
    if (!bodyRef.current) return;
    fillCapabilityChip(
      bodyRef.current,
      { kind, title, target },
      { level: status.level, icon: status.icon },
      CAP_ORB_RING_BUBBLE_CLASS,
    );
  }, [kind, title, target, status.level, status.icon]);

  const missing = status.reason === CAPABILITY_REASON.REMOVED;
  return (
    <ChatChip
      kind={CAPABILITY_CHIP_KIND[reference.kind]}
      className={capabilityChipClass(reference, status.level)}
      ariaLabel={reference.kind === CAPABILITY_KIND.PLUGIN ? reference.title : undefined}
      onOpen={() => openCapabilityRef(reference, missing)}
      renderCard={(actions) => (
        <CapabilityChipCard
          reference={reference}
          status={status}
          lookup={lookup}
          actions={actions}
          threadKey={threadKey}
        />
      )}
    >
      <span ref={bodyRef} className="contents" />
    </ChatChip>
  );
}
