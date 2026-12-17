export function surfaceManifest(): Record<string, unknown> {
  return {
    contributions: {
      workspaces: [{ id: "main", title: "Notes" }],
      topbar_items: [{ id: "status", label: "Sync" }],
      pages: [{ id: "home", title: "Board", workspace: "main" }],
      profile_items: [{ id: "status", label: "Online", menu: [] }],
      windows: [
        // launch=panel：保留面板，否则 mini 会成为 main 的主窗口、侧栏不再列出 Notes。
        {
          id: "mini",
          title: "Mini",
          workspace: "main",
          chrome: "none",
          transparent: true,
          launch: "panel",
        },
        { id: "full", workspace: "main" },
        { id: 3, title: "invalid" },
      ],
      editors: [{ id: "md", title: "Markdown", workspace: "main", extensions: ["md", 1] }],
    },
    requested_permissions: [
      { permission: "ui.window", worker: "host", optional: false },
      { permission: "ui.window.always_on_top", worker: "host", optional: true },
      { permission: "ui.window.position", worker: "host", optional: true },
      { permission: "ui.window.position", worker: "host", optional: true },
      { permission: "storage.kv", worker: "host", optional: false },
    ],
  };
}
