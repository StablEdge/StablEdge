// pc-control host: pause/stop flag check used by PcNative.Send. KEEP THIS FILE PURE ASCII.
// host.ps1 appends this file to the PcNative source in ONE Add-Type (PcNative.Send calls PcHalt), so this file
// carries no using directives (they would land after PcNative and fail to compile); names are fully qualified.
// The flag file is written by the worker (halt-file.mjs) and holds USER_PAUSED or USER_STOPPED; its path comes from
// the env var named in host-scroll.ps1 ($script:HALT_ENV), which sets PcHalt.HaltFile at startup.
public static class PcHalt {
  // INPUT.type (winuser.h)
  public const uint INPUT_MOUSE = 0;
  public const uint INPUT_KEYBOARD = 1;
  // KEYBDINPUT.dwFlags
  public const uint KEYEVENTF_KEYUP = 0x0002;
  // MOUSEINPUT.dwFlags
  public const uint MOUSEEVENTF_MOVE = 0x0001;
  public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  public const uint MOUSEEVENTF_LEFTUP = 0x0004;
  public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
  public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
  public const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
  public const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
  public const uint MOUSEEVENTF_XDOWN = 0x0080;
  public const uint MOUSEEVENTF_XUP = 0x0100;
  public const uint MOUSEEVENTF_WHEEL = 0x0800;
  public const uint MOUSEEVENTF_HWHEEL = 0x1000;
  public const uint MOUSE_UP_MASK = MOUSEEVENTF_LEFTUP | MOUSEEVENTF_RIGHTUP | MOUSEEVENTF_MIDDLEUP | MOUSEEVENTF_XUP;
  // anything that presses, moves or scrolls is real input and must be halted
  public const uint MOUSE_ACTIVE_MASK = MOUSEEVENTF_MOVE | MOUSEEVENTF_LEFTDOWN | MOUSEEVENTF_RIGHTDOWN | MOUSEEVENTF_MIDDLEDOWN |
                                        MOUSEEVENTF_XDOWN | MOUSEEVENTF_WHEEL | MOUSEEVENTF_HWHEEL;

  // flag contents; MUST match overlay-constants.mjs CODE_USER_PAUSED / CODE_USER_STOPPED
  public const string HALT_PAUSED = "USER_PAUSED";
  public const string HALT_STOPPED = "USER_STOPPED";
  public const string HALT_MESSAGE = ": halted by the user from the StablEdge control bar";
  // the worker replaces the flag atomically (tmp + rename), so a failed read is transient: retry briefly
  public const int HALT_READ_ATTEMPTS = 3;
  public const int HALT_READ_RETRY_MS = 5;

  public static string HaltFile = null;

  // Release events (key up, button up with no press/move/wheel bit) always pass, so a halt can never leave a key
  // or button stuck down. Bit masks, not equality: an up event combined with ABSOLUTE/VIRTUALDESK is still a release.
  public static bool IsRelease(uint type, uint keyFlags, uint mouseFlags) {
    if (type == INPUT_KEYBOARD) return (keyFlags & KEYEVENTF_KEYUP) != 0;
    if (type != INPUT_MOUSE) return false;
    return (mouseFlags & MOUSE_UP_MASK) != 0 && (mouseFlags & MOUSE_ACTIVE_MASK) == 0;
  }

  // Fail closed: once the flag file exists, input is refused unless it is read as USER_PAUSED or disappears
  // (the worker cleared it). A flag that exists but stays unreadable after the retries counts as USER_STOPPED.
  public static void CheckHalt() {
    string f = HaltFile;
    if (string.IsNullOrEmpty(f) || !System.IO.File.Exists(f)) return;
    string code = null;
    for (int attempt = 0; attempt < HALT_READ_ATTEMPTS && code == null; attempt++) {
      if (attempt > 0) {
        System.Threading.Thread.Sleep(HALT_READ_RETRY_MS);
        if (!System.IO.File.Exists(f)) return;
      }
      try { code = System.IO.File.ReadAllText(f).Trim(); } catch (System.Exception) { code = null; }
    }
    if (code != HALT_PAUSED) code = HALT_STOPPED;
    throw new System.Exception(code + HALT_MESSAGE);
  }
}
