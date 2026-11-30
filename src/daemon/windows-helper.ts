import { spawn } from "node:child_process";

export interface WindowsPresenceSample {
  ok: boolean;
  locked: boolean;
  displayAwake: boolean | null;
  idleMs: number | null;
  connected: boolean;
  restricted?: boolean;
  reason?: string;
}

export interface WindowsNotifyRequest {
  title: string;
  body: string;
  studioUrl: string;
  timeoutMs?: number;
}

export interface WindowsNotifyResult {
  delivered: boolean;
  restricted?: boolean;
  reason?: string;
}

export interface WindowsDesktopHelper {
  sample(timeoutMs?: number): Promise<WindowsPresenceSample>;
  notify(req: WindowsNotifyRequest): Promise<WindowsNotifyResult>;
  openUrl(url: string, timeoutMs?: number): Promise<boolean>;
  dispose(): Promise<void>;
}

export interface WindowsHelperProcess {
  stdin: NodeJS.WritableStream | null;
  stdout: NodeJS.ReadableStream | null;
  stderr?: NodeJS.ReadableStream | null;
  killed?: boolean;
  exitCode?: number | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
}

export type WindowsHelperSpawnFn = (
  command: string,
  args: readonly string[],
  options: { windowsHide: boolean; stdio: ["pipe", "pipe", "pipe"] },
) => WindowsHelperProcess;

const DEFAULT_STARTUP_TIMEOUT_MS = 5_000;
const DEFAULT_SAMPLE_TIMEOUT_MS = 2_000;
const DEFAULT_NOTIFY_TIMEOUT_MS = 4_000;
const DEFAULT_OPEN_TIMEOUT_MS = 3_000;
const DEFAULT_DISPOSE_TIMEOUT_MS = 500;
const MAX_CONSECUTIVE_STARTUP_FAILURES = 2;

/**
 * Compute wrap-safe Win32 idle milliseconds across the 32-bit GetTickCount
 * rollover (49.7 days) using unsigned 32-bit modular arithmetic.
 */
export function computeWin32IdleMs(
  nowTickCount32: number,
  lastInputTick32: number,
): number | null {
  if (!Number.isFinite(nowTickCount32) || !Number.isFinite(lastInputTick32)) {
    return null;
  }
  return ((nowTickCount32 >>> 0) - (lastInputTick32 >>> 0)) >>> 0;
}

/**
 * Validate that a URL points strictly to the local loopback Studio server
 * on http://127.0.0.1 with no credentials or control characters.
 */
export function isAllowedLoopbackStudioUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== "string") {
    return false;
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || /[\0\r\n\t\s]/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1") {
      return false;
    }
    if (parsed.username !== "" || parsed.password !== "") {
      return false;
    }
    if (parsed.port !== "") {
      const portNum = Number(parsed.port);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65_535) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function buildWindowsHelperScript(): string {
  return [
    "& {",
    "$ErrorActionPreference = 'Stop'",
    "if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {",
    "  Write-Output '{\"ok\":false,\"restricted\":true,\"reason\":\"constrained-language-mode\"}'",
    "  exit 0",
    "}",
    "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)",
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    "$csharpSource = @'",
    "using System;",
    "using System.Diagnostics;",
    "using System.Drawing;",
    "using System.Runtime.InteropServices;",
    "using System.Text;",
    "using System.Threading;",
    "using System.Windows.Forms;",
    "",
    "public static class TokenMoveWinHelper {",
    "    private const int WTS_CURRENT_SESSION = -1;",
    "    private const int WTS_CONNECT_STATE = 8;",
    "    private const int WTS_SESSION_INFO_EX = 25;",
    "    private const int WTS_ACTIVE = 0;",
    "    private const int WTS_SESSIONSTATE_LOCK = 0;",
    "    private const int WTS_SESSIONSTATE_UNLOCK = 1;",
    "    private const int WM_POWERBROADCAST = 0x0218;",
    "    private const int PBT_POWERSETTINGCHANGE = 0x8013;",
    "    private const int DEVICE_NOTIFY_WINDOW_HANDLE = 0x00000000;",
    "    private static readonly Guid GUID_SESSION_DISPLAY_STATUS = new Guid(\"2B84C20E-AD23-4FF9-932D-85A442294D01\");",
    "",
    "    private static volatile int _displayState = 1;",
    "    private static volatile string _pendingStudioUrl = \"\";",
    "    private static HiddenTrayForm _form;",
    "    private static Thread _uiThread;",
    "    private static readonly ManualResetEventSlim _uiReady = new ManualResetEventSlim(false);",
    "",
    "    [StructLayout(LayoutKind.Sequential)]",
    "    private struct LASTINPUTINFO {",
    "        public uint cbSize;",
    "        public uint dwTime;",
    "    }",
    "",
    "    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]",
    "    private struct WTSINFOEX_LEVEL1 {",
    "        public int SessionId;",
    "        public int SessionState;",
    "        public int SessionFlags;",
    "        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 33)]",
    "        public string WinStationName;",
    "        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 21)]",
    "        public string UserName;",
    "        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 18)]",
    "        public string DomainName;",
    "        public long LogonTime;",
    "        public long ConnectTime;",
    "        public long DisconnectTime;",
    "        public long LastInputTime;",
    "        public long CurrentTime;",
    "        public uint IncomingBytes;",
    "        public uint OutgoingBytes;",
    "        public uint IncomingFrames;",
    "        public uint OutgoingFrames;",
    "        public uint IncomingCompressedBytes;",
    "        public uint OutgoingCompressedBytes;",
    "    }",
    "",
    "    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]",
    "    private struct WTSINFOEX {",
    "        public uint Level;",
    "        public WTSINFOEX_LEVEL1 Level1;",
    "    }",
    "",
    "    [DllImport(\"user32.dll\")]",
    "    private static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);",
    "",
    "    [DllImport(\"user32.dll\", SetLastError = true)]",
    "    private static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);",
    "",
    "    [DllImport(\"user32.dll\", SetLastError = true)]",
    "    private static extern bool CloseDesktop(IntPtr hDesktop);",
    "",
    "    [DllImport(\"wtsapi32.dll\", CharSet = CharSet.Unicode, SetLastError = true)]",
    "    private static extern bool WTSQuerySessionInformationW(",
    "        IntPtr hServer,",
    "        int sessionId,",
    "        int wtsInfoClass,",
    "        out IntPtr ppBuffer,",
    "        out int pBytesReturned",
    "    );",
    "",
    "    [DllImport(\"wtsapi32.dll\")]",
    "    private static extern void WTSFreeMemory(IntPtr pMemory);",
    "",
    "    [DllImport(\"user32.dll\", SetLastError = true)]",
    "    private static extern IntPtr RegisterPowerSettingNotification(IntPtr hRecipient, ref Guid powerSettingGuid, int flags);",
    "",
    "    [DllImport(\"user32.dll\", SetLastError = true)]",
    "    private static extern bool UnregisterPowerSettingNotification(IntPtr handle);",
    "",
    "    private sealed class HiddenTrayForm : Form {",
    "        private IntPtr _powerHandle = IntPtr.Zero;",
    "        private NotifyIcon _notifyIcon;",
    "",
    "        public HiddenTrayForm() {",
    "            this.ShowInTaskbar = false;",
    "            this.WindowState = FormWindowState.Minimized;",
    "            this.FormBorderStyle = FormBorderStyle.FixedToolWindow;",
    "            this.Opacity = 0;",
    "            this.Size = new Size(0, 0);",
    "            _notifyIcon = new NotifyIcon();",
    "            _notifyIcon.Icon = SystemIcons.Information;",
    "            _notifyIcon.Text = \"TokenMove\";",
    "            _notifyIcon.Visible = true;",
    "            _notifyIcon.BalloonTipClicked += delegate {",
    "                string url = _pendingStudioUrl;",
    "                if (IsAllowedLoopbackStudioUrl(url)) {",
    "                    LaunchUrl(url);",
    "                }",
    "            };",
    "        }",
    "",
    "        protected override void SetVisibleCore(bool value) {",
    "            if (!IsHandleCreated) {",
    "                CreateHandle();",
    "            }",
    "            base.SetVisibleCore(false);",
    "        }",
    "",
    "        protected override void OnHandleCreated(EventArgs e) {",
    "            base.OnHandleCreated(e);",
    "            Guid guid = GUID_SESSION_DISPLAY_STATUS;",
    "            _powerHandle = RegisterPowerSettingNotification(this.Handle, ref guid, DEVICE_NOTIFY_WINDOW_HANDLE);",
    "        }",
    "",
    "        protected override void OnHandleDestroyed(EventArgs e) {",
    "            if (_powerHandle != IntPtr.Zero) {",
    "                UnregisterPowerSettingNotification(_powerHandle);",
    "                _powerHandle = IntPtr.Zero;",
    "            }",
    "            base.OnHandleDestroyed(e);",
    "        }",
    "",
    "        protected override void WndProc(ref Message m) {",
    "            if (m.Msg == WM_POWERBROADCAST && m.WParam.ToInt64() == PBT_POWERSETTINGCHANGE && m.LParam != IntPtr.Zero) {",
    "                byte[] guidBytes = new byte[16];",
    "                Marshal.Copy(m.LParam, guidBytes, 0, 16);",
    "                Guid setting = new Guid(guidBytes);",
    "                if (setting == GUID_SESSION_DISPLAY_STATUS) {",
    "                    int dataLen = Marshal.ReadInt32(m.LParam, 16);",
    "                    if (dataLen >= 4) {",
    "                        _displayState = Marshal.ReadInt32(m.LParam, 20);",
    "                    }",
    "                }",
    "            }",
    "            base.WndProc(ref m);",
    "        }",
    "",
    "        public void ShowBalloon(string title, string body, string studioUrl) {",
    "            _pendingStudioUrl = studioUrl;",
    "            _notifyIcon.Visible = true;",
    "            _notifyIcon.BalloonTipTitle = title;",
    "            _notifyIcon.BalloonTipText = body;",
    "            _notifyIcon.ShowBalloonTip(8000);",
    "        }",
    "",
    "        public void Cleanup() {",
    "            try {",
    "                _notifyIcon.Visible = false;",
    "                _notifyIcon.Dispose();",
    "            } catch {}",
    "        }",
    "    }",
    "",
    "    public static void Initialize() {",
    "        if (_uiThread != null) { return; }",
    "        _uiThread = new Thread(delegate() {",
    "            try {",
    "                _form = new HiddenTrayForm();",
    "                var unused = _form.Handle;",
    "                _uiReady.Set();",
    "                Application.Run();",
    "            } catch {",
    "                _uiReady.Set();",
    "            }",
    "        });",
    "        _uiThread.IsBackground = true;",
    "        _uiThread.SetApartmentState(ApartmentState.STA);",
    "        _uiThread.Start();",
    "        _uiReady.Wait(3000);",
    "    }",
    "",
    "    public static bool IsAllowedLoopbackStudioUrl(string rawUrl) {",
    "        if (string.IsNullOrWhiteSpace(rawUrl)) { return false; }",
    "        Uri uri;",
    "        if (!Uri.TryCreate(rawUrl.Trim(), UriKind.Absolute, out uri)) { return false; }",
    "        return string.Equals(uri.Scheme, \"http\", StringComparison.OrdinalIgnoreCase)",
    "            && string.Equals(uri.Host, \"127.0.0.1\", StringComparison.Ordinal);",
    "    }",
    "",
    "    public static bool LaunchUrl(string url) {",
    "        if (!IsAllowedLoopbackStudioUrl(url)) { return false; }",
    "        try {",
    "            ProcessStartInfo psi = new ProcessStartInfo();",
    "            psi.FileName = url.Trim();",
    "            psi.UseShellExecute = true;",
    "            Process.Start(psi);",
    "            return true;",
    "        } catch {",
    "            return false;",
    "        }",
    "    }",
    "",
    "    public static bool Notify(string title, string body, string studioUrl) {",
    "        if (!IsAllowedLoopbackStudioUrl(studioUrl)) { return false; }",
    "        if (_form == null || _form.IsDisposed) { return false; }",
    "        try {",
    "            _form.BeginInvoke((MethodInvoker)delegate {",
    "                _form.ShowBalloon(title, body, studioUrl);",
    "            });",
    "            return true;",
    "        } catch {",
    "            return false;",
    "        }",
    "    }",
    "",
    "    public static void Shutdown() {",
    "        try {",
    "            if (_form != null && !_form.IsDisposed) {",
    "                _form.BeginInvoke((MethodInvoker)delegate {",
    "                    _form.Cleanup();",
    "                    _form.Close();",
    "                    Application.ExitThread();",
    "                });",
    "            }",
    "        } catch {}",
    "    }",
    "",
    "    private static bool IsInputDesktopAccessible() {",
    "        IntPtr desktop = OpenInputDesktop(0, false, 0x0001);",
    "        if (desktop != IntPtr.Zero) {",
    "            CloseDesktop(desktop);",
    "            return true;",
    "        }",
    "        return false;",
    "    }",
    "",
    "    public static string SampleJson(long id) {",
    "        bool connected = true;",
    "        bool locked = false;",
    "        bool ok = false;",
    "        long idleMs = 0;",
    "        bool hasIdle = false;",
    "",
    "        IntPtr buf = IntPtr.Zero;",
    "        int bytes = 0;",
    "        if (WTSQuerySessionInformationW(IntPtr.Zero, WTS_CURRENT_SESSION, WTS_SESSION_INFO_EX, out buf, out bytes) && buf != IntPtr.Zero) {",
    "            try {",
    "                if (bytes >= Marshal.SizeOf(typeof(WTSINFOEX))) {",
    "                    WTSINFOEX infoEx = (WTSINFOEX)Marshal.PtrToStructure(buf, typeof(WTSINFOEX));",
    "                    if (infoEx.Level == 1) {",
    "                        connected = (infoEx.Level1.SessionState == WTS_ACTIVE);",
    "                        if (infoEx.Level1.SessionFlags == WTS_SESSIONSTATE_LOCK) {",
    "                            locked = true;",
    "                        } else if (infoEx.Level1.SessionFlags == WTS_SESSIONSTATE_UNLOCK) {",
    "                            locked = false;",
    "                        } else {",
    "                            locked = !IsInputDesktopAccessible();",
    "                        }",
    "                        ok = true;",
    "                    }",
    "                }",
    "            } finally {",
    "                WTSFreeMemory(buf);",
    "            }",
    "        } else {",
    "            IntPtr stateBuf = IntPtr.Zero;",
    "            int stateBytes = 0;",
    "            if (WTSQuerySessionInformationW(IntPtr.Zero, WTS_CURRENT_SESSION, WTS_CONNECT_STATE, out stateBuf, out stateBytes) && stateBuf != IntPtr.Zero) {",
    "                try {",
    "                    int connectState = Marshal.ReadInt32(stateBuf);",
    "                    connected = (connectState == WTS_ACTIVE);",
    "                    locked = !IsInputDesktopAccessible();",
    "                    ok = true;",
    "                } finally {",
    "                    WTSFreeMemory(stateBuf);",
    "                }",
    "            }",
    "        }",
    "",
    "        LASTINPUTINFO lii = new LASTINPUTINFO();",
    "        lii.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));",
    "        if (GetLastInputInfo(ref lii)) {",
    "            uint nowTick = unchecked((uint)Environment.TickCount);",
    "            uint diff = unchecked(nowTick - lii.dwTime);",
    "            idleMs = (long)diff;",
    "            hasIdle = true;",
    "        }",
    "",
    "        bool displayAwake = (_displayState != 0);",
    "        if (!hasIdle) { ok = false; }",
    "        StringBuilder sb = new StringBuilder();",
    "        sb.Append(\"{\\\"id\\\":\").Append(id);",
    "        sb.Append(\",\\\"ok\\\":\").Append(ok ? \"true\" : \"false\");",
    "        sb.Append(\",\\\"locked\\\":\").Append(locked ? \"true\" : \"false\");",
    "        sb.Append(\",\\\"connected\\\":\").Append(connected ? \"true\" : \"false\");",
    "        sb.Append(\",\\\"displayAwake\\\":\").Append(displayAwake ? \"true\" : \"false\");",
    "        sb.Append(\",\\\"idleMs\\\":\").Append(hasIdle ? idleMs.ToString() : \"null\");",
    "        sb.Append(\"}\");",
    "        return sb.ToString();",
    "    }",
    "}",
    "'@",
    "try {",
    "  Add-Type -TypeDefinition $csharpSource -ReferencedAssemblies @('System.Windows.Forms', 'System.Drawing')",
    "} catch {",
    "  Write-Output '{\"ok\":false,\"restricted\":true,\"reason\":\"add-type-blocked\"}'",
    "  exit 0",
    "}",
    "[TokenMoveWinHelper]::Initialize()",
    "[Console]::Out.WriteLine('{\"id\":0,\"ok\":true,\"ready\":true}')",
    "[Console]::Out.Flush()",
    "while ($null -ne ($line = [Console]::In.ReadLine())) {",
    "  if ([string]::IsNullOrWhiteSpace($line)) { continue }",
    "  $req = $null",
    "  try {",
    "    $req = $line | ConvertFrom-Json",
    "  } catch {",
    "    continue",
    "  }",
    "  $id = [long]$req.id",
    "  $cmd = [string]$req.cmd",
    "  if ($cmd -eq 'ping') {",
    "    [Console]::Out.WriteLine(('{\"id\":' + $id + ',\"ok\":true}'))",
    "    [Console]::Out.Flush()",
    "    continue",
    "  }",
    "  if ($cmd -eq 'sample') {",
    "    [Console]::Out.WriteLine([TokenMoveWinHelper]::SampleJson($id))",
    "    [Console]::Out.Flush()",
    "    continue",
    "  }",
    "  if ($cmd -eq 'notify') {",
    "    $t = if ($null -ne $req.title) { [string]$req.title } else { 'TokenMove' }",
    "    $b = if ($null -ne $req.body) { [string]$req.body } else { '' }",
    "    $u = if ($null -ne $req.studioUrl) { [string]$req.studioUrl } else { '' }",
    "    $ok = [TokenMoveWinHelper]::Notify($t, $b, $u)",
    "    $okStr = if ($ok) { 'true' } else { 'false' }",
    "    [Console]::Out.WriteLine(('{\"id\":' + $id + ',\"delivered\":' + $okStr + '}'))",
    "    [Console]::Out.Flush()",
    "    continue",
    "  }",
    "  if ($cmd -eq 'open') {",
    "    $u = if ($null -ne $req.url) { [string]$req.url } else { '' }",
    "    $ok = [TokenMoveWinHelper]::LaunchUrl($u)",
    "    $okStr = if ($ok) { 'true' } else { 'false' }",
    "    [Console]::Out.WriteLine(('{\"id\":' + $id + ',\"ok\":' + $okStr + '}'))",
    "    [Console]::Out.Flush()",
    "    continue",
    "  }",
    "  if ($cmd -eq 'quit') {",
    "    [TokenMoveWinHelper]::Shutdown()",
    "    [Console]::Out.WriteLine(('{\"id\":' + $id + ',\"ok\":true}'))",
    "    [Console]::Out.Flush()",
    "    break",
    "  }",
    "}",
    "}",
    "",
  ].join("\n");
}

function defaultSpawnWindowsHelper(
  command: string,
  args: readonly string[],
  options: { windowsHide: boolean; stdio: ["pipe", "pipe", "pipe"] },
): WindowsHelperProcess {
  return spawn(command, [...args], {
    windowsHide: options.windowsHide,
    stdio: options.stdio,
  }) as unknown as WindowsHelperProcess;
}

interface PendingRequest {
  resolve: (obj: Record<string, unknown>) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface PowerShellWindowsHelperOptions {
  spawnImpl?: WindowsHelperSpawnFn;
  startupTimeoutMs?: number;
  disposeTimeoutMs?: number;
}

export class PowerShellWindowsHelper implements WindowsDesktopHelper {
  private readonly spawnImpl: WindowsHelperSpawnFn;
  private readonly startupTimeoutMs: number;
  private readonly disposeTimeoutMs: number;

  private child: WindowsHelperProcess | null = null;
  private startPromise: Promise<boolean> | null = null;
  private restricted = false;
  private restrictedReason = "";
  private startupFailures = 0;
  private disposed = false;
  private nextId = 1;
  private stdoutBuffer = "";
  private readonly pending = new Map<number, PendingRequest>();
  private readyResolver: ((result: { ok: boolean; restricted?: boolean; reason?: string }) => void) | null = null;

  constructor(options: PowerShellWindowsHelperOptions = {}) {
    this.spawnImpl = options.spawnImpl ?? defaultSpawnWindowsHelper;
    this.startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
    this.disposeTimeoutMs = options.disposeTimeoutMs ?? DEFAULT_DISPOSE_TIMEOUT_MS;
  }

  isRestricted(): boolean {
    return this.restricted;
  }

  getRestrictedReason(): string {
    return this.restrictedReason;
  }

  private latchRestricted(reason: string): void {
    this.restricted = true;
    this.restrictedReason = reason;
  }

  private failAllPending(reason: string): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.resolve({ id, ok: false, delivered: false, reason });
    }
    this.pending.clear();
  }

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return;
    }
    const obj = parsed as Record<string, unknown>;

    if (obj.restricted === true) {
      const reason =
        typeof obj.reason === "string" && obj.reason.length > 0
          ? obj.reason
          : "windows-helper-restricted";
      this.latchRestricted(reason);
      if (this.readyResolver) {
        const resolveReady = this.readyResolver;
        this.readyResolver = null;
        resolveReady({ ok: false, restricted: true, reason });
      }
      return;
    }

    if (obj.ready === true) {
      if (this.readyResolver) {
        const resolveReady = this.readyResolver;
        this.readyResolver = null;
        resolveReady({ ok: obj.ok === true });
      }
      return;
    }

    if (typeof obj.id === "number") {
      const entry = this.pending.get(obj.id);
      if (entry) {
        this.pending.delete(obj.id);
        clearTimeout(entry.timer);
        entry.resolve(obj);
      }
    }
  }

  private async ensureStarted(): Promise<boolean> {
    if (this.disposed || this.restricted) {
      return false;
    }
    if (this.child !== null && this.startPromise === null) {
      return true;
    }
    if (this.startPromise !== null) {
      return this.startPromise;
    }

    this.startPromise = (async () => {
      let proc: WindowsHelperProcess;
      try {
        proc = this.spawnImpl(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            "-",
          ],
          {
            windowsHide: true,
            stdio: ["pipe", "pipe", "pipe"],
          },
        );
      } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code === "ENOENT" || code === "EACCES") {
          this.latchRestricted(code);
        } else {
          this.startupFailures += 1;
          if (this.startupFailures >= MAX_CONSECUTIVE_STARTUP_FAILURES) {
            this.latchRestricted("startup-failed");
          }
        }
        return false;
      }

      if (!proc.stdin || !proc.stdout) {
        this.latchRestricted("missing-stdio-pipes");
        try {
          proc.kill();
        } catch {
          // Best-effort cleanup.
        }
        return false;
      }

      this.child = proc;
      this.stdoutBuffer = "";

      const readyPromise = new Promise<{
        ok: boolean;
        restricted?: boolean;
        reason?: string;
      }>((resolve) => {
        this.readyResolver = resolve;
      });

      const startupTimer = setTimeout(() => {
        if (this.readyResolver) {
          const resolveReady = this.readyResolver;
          this.readyResolver = null;
          resolveReady({ ok: false, reason: "startup-timeout" });
        }
      }, this.startupTimeoutMs);

      proc.stdout.on("data", (chunk: unknown) => {
        this.stdoutBuffer += Buffer.isBuffer(chunk)
          ? chunk.toString("utf8")
          : String(chunk);
        let newlineIdx = this.stdoutBuffer.indexOf("\n");
        while (newlineIdx >= 0) {
          const line = this.stdoutBuffer.slice(0, newlineIdx);
          this.stdoutBuffer = this.stdoutBuffer.slice(newlineIdx + 1);
          this.handleStdoutLine(line);
          newlineIdx = this.stdoutBuffer.indexOf("\n");
        }
      });

      proc.stderr?.on("data", () => {
        // Drain stderr so the child pipe never stalls.
      });

      proc.once("error", (error: unknown) => {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code === "ENOENT" || code === "EACCES") {
          this.latchRestricted(code);
        }
        if (this.readyResolver) {
          const resolveReady = this.readyResolver;
          this.readyResolver = null;
          resolveReady({
            ok: false,
            ...(code ? { reason: code } : {}),
          });
        }
        if (this.child === proc) {
          this.child = null;
        }
        this.failAllPending(code ?? "helper-error");
      });

      proc.once("exit", () => {
        if (this.readyResolver) {
          const resolveReady = this.readyResolver;
          this.readyResolver = null;
          resolveReady({ ok: false, reason: "helper-exited" });
        }
        if (this.child === proc) {
          this.child = null;
        }
        this.failAllPending("helper-exited");
      });

      try {
        proc.stdin.write(`${buildWindowsHelperScript()}\n`);
      } catch {
        clearTimeout(startupTimer);
        if (this.readyResolver) {
          this.readyResolver = null;
        }
        this.child = null;
        this.startupFailures += 1;
        if (this.startupFailures >= MAX_CONSECUTIVE_STARTUP_FAILURES) {
          this.latchRestricted("stdin-write-failed");
        }
        try {
          proc.kill();
        } catch {
          // Best-effort cleanup.
        }
        return false;
      }

      const ready = await readyPromise;
      clearTimeout(startupTimer);

      if (ready.ok && !this.disposed && !this.restricted) {
        this.startupFailures = 0;
        return true;
      }

      if (!this.restricted) {
        this.startupFailures += 1;
        if (this.startupFailures >= MAX_CONSECUTIVE_STARTUP_FAILURES) {
          this.latchRestricted(ready.reason ?? "startup-failed");
        }
      }

      if (this.child === proc) {
        this.child = null;
      }
      try {
        proc.kill();
      } catch {
        // Best-effort cleanup.
      }
      return false;
    })();

    try {
      return await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  private async sendCommand(
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown> | null> {
    const started = await this.ensureStarted();
    if (!started || !this.child || !this.child.stdin || this.disposed) {
      return null;
    }

    const id = this.nextId++;
    const proc = this.child;

    return new Promise<Record<string, unknown> | null>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ id, ok: false, delivered: false, reason: "request-timeout" });
      }, timeoutMs);

      this.pending.set(id, { resolve, timer });

      try {
        proc.stdin!.write(`${JSON.stringify({ id, ...payload })}\n`);
      } catch {
        this.pending.delete(id);
        clearTimeout(timer);
        resolve({ id, ok: false, delivered: false, reason: "stdin-write-failed" });
      }
    });
  }

  async sample(
    timeoutMs = DEFAULT_SAMPLE_TIMEOUT_MS,
  ): Promise<WindowsPresenceSample> {
    if (this.restricted) {
      return {
        ok: false,
        locked: false,
        displayAwake: null,
        idleMs: null,
        connected: false,
        restricted: true,
        reason: this.restrictedReason || "windows-helper-restricted",
      };
    }

    const res = await this.sendCommand({ cmd: "sample" }, timeoutMs);
    if (this.restricted) {
      return {
        ok: false,
        locked: false,
        displayAwake: null,
        idleMs: null,
        connected: false,
        restricted: true,
        reason: this.restrictedReason || "windows-helper-restricted",
      };
    }
    if (!res || res.ok !== true) {
      return {
        ok: false,
        locked: false,
        displayAwake: null,
        idleMs: null,
        connected: false,
        reason:
          res && typeof res.reason === "string"
            ? res.reason
            : "windows-sample-failed",
      };
    }

    const locked = res.locked === true;
    const connected = res.connected !== false;
    const displayAwake =
      typeof res.displayAwake === "boolean" ? res.displayAwake : null;
    const idleMs =
      typeof res.idleMs === "number" && Number.isFinite(res.idleMs) && res.idleMs >= 0
        ? res.idleMs
        : null;

    return {
      ok: idleMs !== null,
      locked,
      displayAwake,
      idleMs,
      connected,
    };
  }

  async notify(req: WindowsNotifyRequest): Promise<WindowsNotifyResult> {
    if (!isAllowedLoopbackStudioUrl(req.studioUrl)) {
      return { delivered: false, reason: "invalid-studio-url" };
    }
    if (this.restricted) {
      return {
        delivered: false,
        restricted: true,
        reason: this.restrictedReason || "windows-helper-restricted",
      };
    }

    const timeoutMs = req.timeoutMs ?? DEFAULT_NOTIFY_TIMEOUT_MS;
    const res = await this.sendCommand(
      {
        cmd: "notify",
        title: req.title,
        body: req.body,
        studioUrl: req.studioUrl,
      },
      timeoutMs,
    );
    if (this.restricted) {
      return {
        delivered: false,
        restricted: true,
        reason: this.restrictedReason || "windows-helper-restricted",
      };
    }
    if (!res || res.delivered !== true) {
      return {
        delivered: false,
        reason:
          res && typeof res.reason === "string"
            ? res.reason
            : "windows-notify-failed",
      };
    }
    return { delivered: true };
  }

  async openUrl(
    url: string,
    timeoutMs = DEFAULT_OPEN_TIMEOUT_MS,
  ): Promise<boolean> {
    if (!isAllowedLoopbackStudioUrl(url) || this.restricted) {
      return false;
    }
    const res = await this.sendCommand({ cmd: "open", url }, timeoutMs);
    return res !== null && res.ok === true;
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.failAllPending("helper-disposed");

    if (this.readyResolver) {
      const resolveReady = this.readyResolver;
      this.readyResolver = null;
      resolveReady({ ok: false, reason: "helper-disposed" });
    }

    const proc = this.child;
    this.child = null;
    if (!proc) {
      return;
    }

    await new Promise<void>((resolve) => {
      let finished = false;
      const done = () => {
        if (finished) {
          return;
        }
        finished = true;
        clearTimeout(timer);
        resolve();
      };

      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // Best-effort termination.
        }
        done();
      }, this.disposeTimeoutMs);

      proc.once("exit", done);
      proc.once("close", done);

      try {
        proc.stdin?.write(`${JSON.stringify({ id: 0, cmd: "quit" })}\n`);
        proc.stdin?.end();
      } catch {
        try {
          proc.kill();
        } catch {
          // Best-effort termination.
        }
        done();
      }
    });
  }
}
