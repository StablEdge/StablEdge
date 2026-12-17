import { useModelStore } from "../../stores/modelStore";

export interface TeamModelOption {
  key: string;
  label: string;
}

/** 角色可选的模型：就是模型目录里的模型；角色上存的是 `key`。 */
export function useTeamModelOptions(): TeamModelOption[] {
  const models = useModelStore((state) => state.models);
  return models.map((model) => ({ key: model.key, label: model.displayName || model.label }));
}

/** 角色模型的展示名；`null` 表示跟随子代理槽位，目录里找不到时直接显示 key。 */
export function useModelLabel(key: string | null): string | null {
  const label = useModelStore((state) => {
    if (!key) return null;
    const model = state.models.find((item) => item.key === key);
    return model ? model.displayName || model.label : null;
  });
  return key ? (label ?? key) : null;
}
