// pc-control overlay: hover tooltip for control-bar buttons. KEEP THIS FILE PURE ASCII.
// The bar is a layered NativeWindow (no WinForms controls), so this is a plain Win32 tracking tooltip:
// shown next to the cursor while a button is hovered, never activated, excluded from capture like the bar.
using System;
using System.Runtime.InteropServices;

namespace PcOverlay {
  public class Tip {
    const string TOOLTIPS_CLASS = "tooltips_class32";
    const int WS_POPUP = unchecked((int)0x80000000);
    const int TTS_NOPREFIX = 0x02, TTS_ALWAYSTIP = 0x01;
    const int TTF_TRACK = 0x0020, TTF_ABSOLUTE = 0x0080;
    const int WM_USER = 0x0400;
    const int TTM_ADDTOOLW = WM_USER + 50, TTM_TRACKACTIVATE = WM_USER + 17, TTM_TRACKPOSITION = WM_USER + 18;
    const int TTM_UPDATETIPTEXTW = WM_USER + 57, TTM_SETMAXTIPWIDTH = WM_USER + 24;
    const int MAX_TIP_WIDTH_PX = 480;
    const int OFFSET_X_PX = 14, OFFSET_Y_PX = 22;   // below-right of the cursor, clear of the arrow

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct TOOLINFO {
      public int Size; public int Flags; public IntPtr Hwnd; public IntPtr Id;
      public int L, T, R, B; public IntPtr Inst; public string Text; public IntPtr Param; public IntPtr Reserved;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr CreateWindowEx(int ex, string cls, string name, int style, int x, int y, int w, int h,
                                        IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, ref TOOLINFO l);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, IntPtr l);

    readonly IntPtr owner;
    IntPtr hwnd = IntPtr.Zero;
    string current;

    public Tip(IntPtr ownerHwnd) { owner = ownerHwnd; }

    TOOLINFO Info(string text) {
      var ti = new TOOLINFO();
      ti.Size = Marshal.SizeOf(typeof(TOOLINFO)); ti.Flags = TTF_TRACK | TTF_ABSOLUTE; ti.Hwnd = owner; ti.Text = text;
      return ti;
    }

    void Ensure() {
      if (hwnd != IntPtr.Zero) return;
      hwnd = CreateWindowEx(Native.WS_EX_TOPMOST | Native.WS_EX_TOOLWINDOW | Native.WS_EX_NOACTIVATE, TOOLTIPS_CLASS, null,
                            WS_POPUP | TTS_NOPREFIX | TTS_ALWAYSTIP, 0, 0, 0, 0, owner, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
      if (hwnd == IntPtr.Zero) return;
      Native.Exclude(hwnd);
      var ti = Info("");
      SendMessage(hwnd, TTM_ADDTOOLW, IntPtr.Zero, ref ti);
      SendMessage(hwnd, TTM_SETMAXTIPWIDTH, IntPtr.Zero, new IntPtr(MAX_TIP_WIDTH_PX));
    }

    // text null/empty hides the tip
    public void Show(string text) {
      if (string.IsNullOrEmpty(text)) { Hide(); return; }
      Ensure();
      if (hwnd == IntPtr.Zero) return;
      var ti = Info(text);
      if (text != current) { SendMessage(hwnd, TTM_UPDATETIPTEXTW, IntPtr.Zero, ref ti); current = text; }
      Native.POINT c; Native.GetCursorPos(out c);
      int packed = ((c.Y + OFFSET_Y_PX) << 16) | ((c.X + OFFSET_X_PX) & 0xFFFF);
      SendMessage(hwnd, TTM_TRACKPOSITION, IntPtr.Zero, new IntPtr(packed));
      SendMessage(hwnd, TTM_TRACKACTIVATE, new IntPtr(1), ref ti);
    }

    public void Hide() {
      if (hwnd == IntPtr.Zero || current == null) return;
      var ti = Info(current);
      SendMessage(hwnd, TTM_TRACKACTIVATE, IntPtr.Zero, ref ti);
      current = null;
    }

    public void Dispose() { if (hwnd != IntPtr.Zero) DestroyWindow(hwnd); hwnd = IntPtr.Zero; }
  }
}
