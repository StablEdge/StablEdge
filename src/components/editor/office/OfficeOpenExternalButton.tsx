import { useCallback, useEffect, useMemo, useState } from "react";
import type { OfficeExternalApp } from "../../../generated/commands";
import excelIcon from "../../../assets/office-icons/excel.svg";
import powerpointIcon from "../../../assets/office-icons/powerpoint.svg";
import wordIcon from "../../../assets/office-icons/word.svg";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { OpenExternalAppButton } from "../../../shared/ui/OpenExternalAppButton";
import { OPEN_EXTERNAL_APP_ICON_PX } from "../../../shared/ui/openExternalAppButtonConstants";

interface OfficeOpenExternalButtonProps {
  path: string;
  label: string;
  size?: "sm" | "md";
}

function officeIconForPath(path: string): string {
  const lowered = path.toLowerCase();
  if (lowered.endsWith(".pptx")) return powerpointIcon;
  if (lowered.endsWith(".xlsx")) return excelIcon;
  return wordIcon;
}

export function OfficeOpenExternalButton({
  path,
  label,
  size = "sm",
}: OfficeOpenExternalButtonProps) {
  const [externalApp, setExternalApp] = useState<OfficeExternalApp | null>(null);
  const iconSrc = useMemo(() => officeIconForPath(path), [path]);
  const iconPx = OPEN_EXTERNAL_APP_ICON_PX[size];
  const title = externalApp?.label ? `${label} - ${externalApp.label}` : label;

  useEffect(() => {
    let cancelled = false;
    void invokeCmd(CMD.OFFICE_PREFERRED_EXTERNAL_APP, {})
      .then((app) => {
        if (!cancelled) setExternalApp(app);
      })
      .catch((e) => {
        logger.error(`Office 外部应用探测失败: ${String(e)}`);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const openExternal = useCallback(() => {
    void invokeCmd(CMD.OFFICE_OPEN_EXTERNAL, { path }).catch((e) => {
      logger.error(`系统打开 Office 文件失败 (${path}): ${String(e)}`);
    });
  }, [path]);

  return (
    <OpenExternalAppButton title={title} onClick={openExternal} size={size}>
      <img src={iconSrc} alt="" className="shrink-0" style={{ width: iconPx, height: iconPx }} />
    </OpenExternalAppButton>
  );
}
