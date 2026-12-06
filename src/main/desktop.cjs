// Remote control of the Windows desktop: find and activate a window, take a picture of a screen
// region, move/click the mouse, scroll and press keys. Runs one PowerShell process (Windows'
// own Win32 functions via Add-Type) and talks to it line by line in JSON.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class FK {
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern IntPtr SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool f);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, int dx, int dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);

  public static void Dpi() {
    try { if (SetProcessDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero) return; } catch { }
    SetProcessDPIAware();
  }

  // "hwnd|process|title|minimized" for every visible top-level window whose title or process contains the text
  public static string[] Find(string text) {
    var found = new List<string>();
    string t = text.ToLowerInvariant();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(512);
      GetWindowText(h, sb, 512);
      string title = sb.ToString();
      if (title.Length == 0) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      string proc = "";
      try { proc = Process.GetProcessById((int)pid).ProcessName; } catch { }
      if (title.ToLowerInvariant().Contains(t) || proc.ToLowerInvariant().Contains(t))
        found.Add(h.ToInt64() + "|" + proc + "|" + title + "|" + (IsIconic(h) ? 1 : 0));
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }

  public static long Foreground() { return GetForegroundWindow().ToInt64(); }

  public static bool Activate(long hwnd, bool maximize) {
    IntPtr h = new IntPtr(hwnd);
    if (!IsWindow(h)) return false;
    if (IsIconic(h)) ShowWindow(h, 9);
    if (maximize && !IsZoomed(h)) ShowWindow(h, 3);
    IntPtr fg = GetForegroundWindow();
    uint pid;
    uint ft = GetWindowThreadProcessId(fg, out pid);
    uint ct = GetCurrentThreadId();
    keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero); // ALT: Windows then allows the switch
    AttachThreadInput(ct, ft, true);
    BringWindowToTop(h);
    SetForegroundWindow(h);
    AttachThreadInput(ct, ft, false);
    return GetForegroundWindow() == h;
  }

  public static void Minimize(long hwnd) { ShowWindow(new IntPtr(hwnd), 6); }

  public static int[] Rect(long hwnd) {
    IntPtr h = new IntPtr(hwnd);
    RECT r;
    if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0) GetWindowRect(h, out r);
    return new int[] { r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top };
  }

  public static string Capture(int x, int y, int w, int h) {
    using (var bmp = new Bitmap(w, h, PixelFormat.Format24bppRgb)) {
      using (var g = Graphics.FromImage(bmp)) g.CopyFromScreen(x, y, 0, 0, new Size(w, h));
      using (var ms = new MemoryStream()) { bmp.Save(ms, ImageFormat.Png); return Convert.ToBase64String(ms.ToArray()); }
    }
  }

  public static void Click(int x, int y, bool right, bool dbl) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(60);
    uint down = right ? 0x0008u : 0x0002u, up = right ? 0x0010u : 0x0004u;
    for (int i = 0; i < (dbl ? 2 : 1); i++) {
      mouse_event(down, 0, 0, 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(40);
      mouse_event(up, 0, 0, 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(80);
    }
  }

  public static void Wheel(int x, int y, int notches) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(60);
    int step = notches > 0 ? 1 : -1;
    for (int i = 0; i < Math.Abs(notches); i++) {
      mouse_event(0x0800, 0, 0, 120 * step, UIntPtr.Zero);
      System.Threading.Thread.Sleep(35);
    }
  }

  // vks: modifier keys first, the main key last
  public static void Keys(int[] vks, bool[] extended) {
    for (int i = 0; i < vks.Length; i++) keybd_event((byte)vks[i], 0, extended[i] ? 1u : 0u, UIntPtr.Zero);
    System.Threading.Thread.Sleep(40);
    for (int i = vks.Length - 1; i >= 0; i--) keybd_event((byte)vks[i], 0, (extended[i] ? 1u : 0u) | 2u, UIntPtr.Zero);
  }
}
'@
[FK]::Dpi()
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$in = [Console]::In
while ($true) {
  $line = $in.ReadLine()
  if ($line -eq $null) { break }
  $id = 0
  try {
    $c = $line | ConvertFrom-Json
    $id = $c.id
    $a = $c.args
    $r = $null
    switch ($c.cmd) {
      'find' { $r = @([FK]::Find([string]$a.text)) }
      'foreground' { $r = [FK]::Foreground() }
      'activate' { $r = [FK]::Activate([long]$a.hwnd, [bool]$a.maximize) }
      'minimize' { [FK]::Minimize([long]$a.hwnd); $r = $true }
      'rect' { $r = @([FK]::Rect([long]$a.hwnd)) }
      'capture' { $r = [FK]::Capture([int]$a.x, [int]$a.y, [int]$a.w, [int]$a.h) }
      'click' { [FK]::Click([int]$a.x, [int]$a.y, [bool]$a.right, [bool]$a.double); $r = $true }
      'wheel' { [FK]::Wheel([int]$a.x, [int]$a.y, [int]$a.notches); $r = $true }
      'keys' { [FK]::Keys([int[]]$a.vks, [bool[]]$a.extended); $r = $true }
      'launch' { Start-Process ([string]$a.target); $r = $true }
      'ping' { $r = 'pong' }
      default { throw "unbekannter Befehl $($c.cmd)" }
    }
    $out = @{ id = $id; ok = $true; result = $r } | ConvertTo-Json -Compress -Depth 4
  } catch {
    $out = @{ id = $id; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
  }
  [Console]::Out.WriteLine($out)
  [Console]::Out.Flush()
}
`;

// Virtual key codes; "extended" keys need a flag so that e.g. End is not read as the number pad's 1.
const VK = {
  ctrl: 0x11, shift: 0x10, alt: 0x12, enter: 0x0d, escape: 0x1b, esc: 0x1b, tab: 0x09, backspace: 0x08, delete: 0x2e,
  end: 0x23, home: 0x24, pageup: 0x21, pagedown: 0x22, left: 0x25, up: 0x26, right: 0x27, down: 0x28,
};
const EXTENDED = new Set([0x2e, 0x23, 0x24, 0x21, 0x22, 0x25, 0x26, 0x27, 0x28]);

/** "ctrl+v" -> { vks: [0x11, 0x56], extended: [false, false] } */
function parseKeys(combo) {
  const vks = String(combo).toLowerCase().split('+').map((k) => {
    k = k.trim();
    if (VK[k] !== undefined) return VK[k];
    if (/^[a-z0-9]$/.test(k)) return k.toUpperCase().charCodeAt(0);
    throw new Error(`Unbekannte Taste: ${k}`);
  });
  return { vks, extended: vks.map((v) => EXTENDED.has(v)) };
}

class Desktop {
  constructor(workDir) {
    this.workDir = workDir;
    this.proc = null;
    this.seq = 0;
    this.pending = new Map();
    this.buf = '';
  }

  start() {
    if (this.proc) return;
    if (process.platform !== 'win32') throw new Error('Die Fernsteuerung von WhatsApp Desktop geht nur unter Windows.');
    // PowerShell cannot read files inside the app archive, so the script is written next to the data.
    const file = path.join(this.workDir, 'fernsteuerung.ps1');
    fs.mkdirSync(this.workDir, { recursive: true });
    fs.writeFileSync(file, `﻿${SCRIPT}`, 'utf8');
    const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true });
    this.proc = proc;
    this.buf = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => this.onData(d));
    let errText = '';
    proc.stderr.on('data', (d) => { errText = `${errText}${d}`.slice(-2000); });
    const ended = (why) => {
      if (this.proc !== proc) return; // an older process; a new one is already running
      this.proc = null;
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(`Fernsteuerung beendet${why ? `: ${why}` : ''}`)); }
      this.pending.clear();
    };
    proc.on('exit', () => ended(errText.trim()));
    // e.g. PowerShell is missing or blocked: report it instead of crashing the app
    proc.on('error', (err) => ended(err.message));
    proc.stdin.on('error', () => {}); // the process went away while we were writing
  }

  onData(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line.startsWith('{')) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      const p = this.pending.get(msg.id);
      if (!p) continue;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.result); else p.reject(new Error(msg.error));
    }
  }

  call(cmd, args = {}, timeoutMs = 30000) {
    this.start();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Fernsteuerung antwortet nicht (${cmd})`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      if (!this.proc) { clearTimeout(timer); this.pending.delete(id); reject(new Error('Fernsteuerung konnte nicht gestartet werden.')); return; }
      this.proc.stdin.write(`${JSON.stringify({ id, cmd, args })}\n`);
    });
  }

  /** Windows whose title or process name contains `text`. */
  async find(text) {
    const rows = (await this.call('find', { text })) || [];
    return [].concat(rows).map((r) => {
      const [hwnd, proc, ...rest] = String(r).split('|');
      const minimized = rest.pop() === '1';
      return { hwnd: Number(hwnd), process: proc, title: rest.join('|'), minimized };
    });
  }

  foreground() { return this.call('foreground'); }
  activate(hwnd, maximize = false) { return this.call('activate', { hwnd, maximize }); }
  minimize(hwnd) { return this.call('minimize', { hwnd }); }
  async rect(hwnd) { const [x, y, w, h] = await this.call('rect', { hwnd }); return { x, y, w, h }; }
  async capture({ x, y, w, h }) { return Buffer.from(await this.call('capture', { x, y, w, h }), 'base64'); }
  click(x, y, { right = false, double = false } = {}) { return this.call('click', { x: Math.round(x), y: Math.round(y), right, double }); }
  /** notches > 0 scrolls up, < 0 down */
  wheel(x, y, notches) { return this.call('wheel', { x: Math.round(x), y: Math.round(y), notches: Math.round(notches) }); }
  keys(combo) { return this.call('keys', parseKeys(combo)); }
  launch(target) { return this.call('launch', { target }); }

  stop() {
    const proc = this.proc;
    this.proc = null;
    if (proc) { try { proc.stdin.end(); proc.kill(); } catch { /* already gone */ } }
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Fernsteuerung beendet')); }
    this.pending.clear();
  }
}

module.exports = { Desktop, parseKeys, SCRIPT };
