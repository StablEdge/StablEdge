import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { PowerPackRef } from "../../../../entities/chat";
import { ChatChip } from "../../chips/ChatChip";
import { openPowerPackChip } from "../../chips/chatChipOpeners";
import { usePowerPackStore, usePowerPacks } from "../powerPackStore";
import { PACK_I18N } from "../constants";
import { PACK_CHIP_KIND, fillPackChip, packChipClass, packMemberSummary } from "./packChip";

export interface PackPillProps {
  reference: PowerPackRef;
}

/**
 * 已发气泡里的功力包：与输入框包裹画同一套 DOM（`fillPackChip`），按「当前」清单画（发送后包被删了
 * 就变虚线框）。悬停提示列成员；双击跳能力页 › 功力包。成员是发送那一刻展开的，之后改包不影响已发消息。
 */
export function PackPill({ reference }: PackPillProps) {
  const { t } = useTranslation("skills");
  const packs = usePowerPacks();
  const loaded = usePowerPackStore((state) => state.loadedAt !== null);
  const pack = packs.find((item) => item.packId === reference.id);
  const bodyRef = useRef<HTMLSpanElement>(null);
  const { id, name } = reference;

  useLayoutEffect(() => {
    if (bodyRef.current) fillPackChip(bodyRef.current, { id, name }, pack);
  }, [id, name, pack]);

  const title = pack ? packMemberSummary(pack) : loaded ? t(`${PACK_I18N}chip.missing`) : undefined;
  return (
    <ChatChip
      kind={PACK_CHIP_KIND}
      className={packChipClass(pack, loaded)}
      title={title}
      onOpen={() => openPowerPackChip(pack ? reference.id : "")}
    >
      <span ref={bodyRef} className="contents" />
    </ChatChip>
  );
}
