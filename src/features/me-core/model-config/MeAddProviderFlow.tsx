import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { logger } from "../../../platform/log";
import type { MeProvider, MeTestResult } from "../meCoreTypes";
import { mePresetApi } from "./mePresetApi";
import type { MeLocalService, MePreset } from "./mePresetTypes";
import { MeModal } from "./MeModal";
import { MePresetDrawer } from "./MePresetDrawer";
import { MePresetPicker } from "./MePresetPicker";

/**
 * 「添加模型服务商」两屏：先选服务商（v3 图 1），再填这一家（图 2、图 3）。
 * 打开时问一次本机服务检测；检测失败不影响选择，只是不标「本机运行中」。
 */
export function MeAddProviderFlow({
  presets,
  providers,
  onClose,
  onSaved,
}: {
  presets: MePreset[];
  providers: MeProvider[];
  onClose: () => void;
  onSaved: (result: MeTestResult | null, warning?: string) => void;
}) {
  const { t } = useTranslation("settings");
  const [picked, setPicked] = useState<MePreset | null>(null);
  const [localServices, setLocalServices] = useState<MeLocalService[]>([]);
  const takenIds = useMemo(() => new Set(providers.map((item) => item.id)), [providers]);
  const addedPresets = useMemo(
    () => new Set(providers.map((item) => item.preset).filter((id): id is string => Boolean(id))),
    [providers],
  );

  useEffect(() => {
    let alive = true;
    mePresetApi()
      .listLocalServices()
      .then((items) => {
        if (alive) setLocalServices(items);
      })
      .catch((error: unknown) => logger.warn("[me-core] local service probe failed", { error }));
    return () => {
      alive = false;
    };
  }, []);

  if (picked) {
    return (
      <MePresetDrawer
        key={picked.id}
        preset={picked}
        takenIds={takenIds}
        onClose={onClose}
        onSaved={onSaved}
      />
    );
  }
  return (
    <MeModal title={t("meCore.cfg.pick.title")} onClose={onClose} testId="me-preset-picker">
      <MePresetPicker
        presets={presets}
        localServices={localServices}
        addedPresets={addedPresets}
        onPick={setPicked}
      />
    </MeModal>
  );
}
