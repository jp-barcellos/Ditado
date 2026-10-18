// Helper do Windows: um processo PowerShell que fica aberto e chama a API do Windows
// (user32) quando pedimos. Evita depender de módulos nativos compilados.
const path = require('node:path');
const { spawn } = require('node:child_process');

// Caminho completo: sem ele, o Windows procuraria um "powershell.exe" primeiro na pasta atual.
const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const SCRIPT = `
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DitadoKeys {
  [DllImport("user32.dll")]
  public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
}
"@
[Console]::Out.WriteLine('ready')
while (($line = [Console]::In.ReadLine()) -ne $null) {
  if ($line -eq 'mask') {
    # 0xE8 é uma tecla virtual sem uso. Um evento dela entre o Win pressionado e o
    # Win solto faz o Windows não abrir o menu Iniciar (mesma técnica do AutoHotkey).
    [DitadoKeys]::keybd_event(0xE8, 0, 0, [UIntPtr]::Zero)
    [DitadoKeys]::keybd_event(0xE8, 0, 2, [UIntPtr]::Zero)
  }
  elseif ($line -eq 'caps') {
    # Um toque em Caps Lock (0x14) para desfazer a troca de maiúsculas feita pelo atalho.
    [DitadoKeys]::keybd_event(0x14, 0x3A, 0, [UIntPtr]::Zero)
    [DitadoKeys]::keybd_event(0x14, 0x3A, 2, [UIntPtr]::Zero)
  }
  elseif ($line -eq 'fg') {
    # Identificador da janela em foco, para colar só se o usuário não trocou de janela.
    [Console]::Out.WriteLine('fg ' + [DitadoKeys]::GetForegroundWindow().ToInt64())
  }
}
`;

class WinHelper {
  start() {
    const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64');
    this.proc = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    this.pendingFg = [];
    let buffered = '';
    let markReady;
    this.ready = new Promise((resolve) => (markReady = resolve));
    this.proc.stdout.on('data', (d) => {
      buffered += d.toString();
      let nl;
      while ((nl = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, nl).trim();
        buffered = buffered.slice(nl + 1);
        if (line === 'ready') markReady();
        else if (line.startsWith('fg ')) this.pendingFg.shift()?.(line.slice(3));
      }
    });
    this.proc.on('exit', (code) => {
      console.warn(`helper do Windows encerrou (código ${code})`);
      this.pendingFg.splice(0).forEach((resolve) => resolve(null));
    });
  }

  alive() {
    return this.proc?.exitCode === null;
  }

  maskStartMenu() {
    if (this.alive()) this.proc.stdin.write('mask\n');
  }

  toggleCapsLock() {
    if (this.alive()) this.proc.stdin.write('caps\n');
  }

  // Resolve com o identificador da janela em foco, ou null se o helper não responder.
  foregroundWindow(timeoutMs = 500) {
    if (!this.alive()) return Promise.resolve(null);
    return new Promise((resolve) => {
      let done = false;
      const finish = (value) => {
        if (!done) {
          done = true;
          resolve(value);
        }
      };
      this.pendingFg.push(finish);
      this.proc.stdin.write('fg\n');
      setTimeout(() => finish(null), timeoutMs);
    });
  }

  stop() {
    this.proc?.stdin.end();
    this.proc?.kill();
  }
}

module.exports = { WinHelper };
