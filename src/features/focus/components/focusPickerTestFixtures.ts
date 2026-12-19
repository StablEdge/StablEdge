/** `FocusPickerModal.test.tsx` 用的宿主目标列表：一块显示器、三扇窗（两扇同属一个终端进程）。 */
export const TARGETS = {
  displays: [{ index: 0, x: 0, y: 0, width: 1920, height: 1080, scale_factor: 1, primary: true }],
  windows: [
    {
      hwnd: 11,
      title: "Editor",
      process_name: "Code.exe",
      pid: 7,
      width: 800,
      height: 600,
      minimized: false,
    },
    {
      hwnd: 12,
      title: "OwnTerminal",
      process_name: "WindowsTerminal.exe",
      pid: 42,
      width: 800,
      height: 600,
      minimized: false,
    },
    {
      hwnd: 13,
      title: "SiblingTerminal",
      process_name: "WindowsTerminal.exe",
      pid: 42,
      width: 800,
      height: 600,
      minimized: false,
    },
  ],
};
