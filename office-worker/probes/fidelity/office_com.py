"""安全的 Word / WPS COM 会话：只用自己新起的实例，记录 PID，只开关自己的文档。

规则（用户可能同时开着自己的 Word / WPS）：
- 启动前后对比进程表，新出现且命令行带 /Automation 或 -Embedding 的进程才算自己的；
- 拿到的实例若在打开前 Documents.Count > 0，或找不到自己的新进程，视为接到了用户实例：
  不改 Visible、不 Quit、不打开任何文档，直接报错退出；
- 收尾只对自己打开的文档 Close(不保存)，只 Quit 自己的实例，残留进程只按记下的 PID 结束。
"""

import os
import subprocess
import time

import pythoncom
import win32com.client

APPS = {
    "wps": ("KWPS.Application", "wps.exe"),
    "word": ("Word.Application", "WINWORD.EXE"),
}
AUTOMATION_FLAGS = ("/automation", "-embedding")
START_SETTLE_S = 2.0
WD_DO_NOT_SAVE = 0
WD_ALERTS_NONE = 0
WD_OPEN_FORMAT_AUTO = 0
MSO_AUTOMATION_SECURITY_FORCE_DISABLE = 3
DUMMY_PASSWORD = "fidelity-no-password"


def _processes(exe: str) -> dict[int, tuple[str, int]]:
    wmi = win32com.client.GetObject("winmgmts:")
    rows = wmi.ExecQuery(f"SELECT ProcessId, ParentProcessId, CommandLine FROM Win32_Process WHERE Name='{exe}'")
    return {int(p.ProcessId): (p.CommandLine or "", int(p.ParentProcessId)) for p in rows}


def _own_new_pids(before: dict, after: dict) -> list[int]:
    """新出现的自动化进程，加上它们新起的子进程（WPS 会再派生一个 /wps /from_prome 子进程）。"""
    fresh = {pid: v for pid, v in after.items() if pid not in before}
    own = {pid for pid, (cmd, _) in fresh.items() if any(f in cmd.lower() for f in AUTOMATION_FLAGS)}
    grew = True
    while grew:
        grew = False
        for pid, (_, parent) in fresh.items():
            if pid not in own and parent in own:
                own.add(pid)
                grew = True
    return sorted(own)


WORD_CLSID = "{000209FF-0000-0000-C000-000000000046}"


def word_installed() -> bool:
    """WPS 会把 Word.Application 的 LocalServer32 改指向 wps.exe；只有指向 WINWORD.EXE 才是真 Word。"""
    import winreg

    for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
        try:
            key = winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, rf"CLSID\{WORD_CLSID}\LocalServer32", 0, winreg.KEY_READ | view)
            if "winword" in str(winreg.QueryValue(key, None)).lower():
                return True
        except OSError:
            continue
    return False


class AttachedToUserInstance(RuntimeError):
    pass


class OfficeSession:
    def __init__(self, app: str):
        self.name = app
        progid, self.exe = APPS[app]
        if app == "word" and not word_installed():
            raise AttachedToUserInstance("word: Word.Application 的 COM 服务指向 WPS（本机未装 Microsoft Word）")
        pythoncom.CoInitialize()
        before = _processes(self.exe)
        self.app = win32com.client.DispatchEx(progid)
        time.sleep(START_SETTLE_S)
        after = _processes(self.exe)
        self.own_pids = _own_new_pids(before, after)
        self.docs = []
        count = self.app.Documents.Count
        if not self.own_pids or count > 0:
            self.app = None
            raise AttachedToUserInstance(f"{app}: COM 接到了已有实例（新进程 {self.own_pids}，已开文档 {count}），放弃")
        self.build = str(getattr(self.app, "Build", "") or self.app.Version)
        self.app.Visible = False
        for attr, value in (("DisplayAlerts", WD_ALERTS_NONE), ("AutomationSecurity", MSO_AUTOMATION_SECURITY_FORCE_DISABLE)):
            try:
                setattr(self.app, attr, value)  # 只作用于本实例；禁宏、不弹提示
            except Exception as exc:  # noqa: BLE001 — WPS 个别版本不支持该属性
                print(f"[{app}] skip {attr}: {exc}", flush=True)
        print(f"[{app}] own pids: {self.own_pids}", flush=True)

    def open(self, path: str):
        """只读、不入最近文件、不可见；给一个占位密码，带密码的文档直接失败而不是弹窗。"""
        path = os.path.abspath(path)
        pw = DUMMY_PASSWORD
        try:
            # FileName, ConfirmConversions, ReadOnly, AddToRecentFiles, PasswordDocument, PasswordTemplate,
            # Revert, WritePasswordDocument, WritePasswordTemplate, Format, Encoding, Visible
            doc = self.app.Documents.Open(path, False, True, False, pw, pw, False, pw, pw, WD_OPEN_FORMAT_AUTO, None, False)
        except TypeError:
            doc = self.app.Documents.Open(path, False, True, False)
        self.docs.append(doc)
        return doc

    def close(self, doc) -> None:
        try:
            doc.Close(WD_DO_NOT_SAVE)
        finally:
            if doc in self.docs:
                self.docs.remove(doc)

    def shutdown(self) -> None:
        for doc in list(self.docs):
            try:
                self.close(doc)
            except Exception as exc:  # noqa: BLE001
                print(f"[{self.name}] close failed: {exc}")
        if self.app is not None:
            try:
                self.app.Quit(WD_DO_NOT_SAVE)
            except Exception as exc:  # noqa: BLE001
                print(f"[{self.name}] quit failed: {exc}")
            self.app = None
        time.sleep(START_SETTLE_S)
        alive = _processes(self.exe)
        for pid in self.own_pids:
            if pid in alive:
                print(f"[{self.name}] taskkill own pid {pid}")
                subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], check=False)
