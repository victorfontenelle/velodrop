import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

function runPowerShell(script, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded],
      { windowsHide: true, encoding: 'utf8', timeout: timeoutMs },
      (err, stdout, stderr) => {
        if (err) {
          return reject(new Error(stderr?.trim() || err.message));
        }
        resolve(String(stdout || '').trim());
      }
    );
  });
}

function psSingleQuote(str) {
  return `'${String(str).replace(/'/g, "''")}'`;
}

/**
 * Abre o Windows Explorer com o arquivo selecionado (ou abre a pasta diretamente),
 * forçando SW_SHOWNORMAL e suportando nomes com espaços, parênteses, vírgulas e Unicode.
 */
export async function openInExplorer(targetPath) {
  if (!targetPath) throw new Error('Caminho inválido.');
  const resolved = path.resolve(targetPath);

  let target = resolved;
  let isFile = false;

  if (!fs.existsSync(resolved)) {
    const parent = path.dirname(resolved);
    if (!fs.existsSync(parent)) {
      throw new Error('Arquivo ou pasta não encontrado no disco.');
    }
    target = parent;
    isFile = false;
  } else {
    isFile = fs.statSync(resolved).isFile();
  }

  const literal = psSingleQuote(target);

  if (isFile) {
    const script = `
$target = ${literal}
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class VeloShell {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr ILCreateFromPathW(string pszPath);
    [DllImport("shell32.dll")]
    public static extern int SHOpenFolderAndSelectItems(IntPtr pidlFolder, uint cidl, IntPtr apidl, uint dwFlags);
    [DllImport("shell32.dll")]
    public static extern void ILFree(IntPtr pidl);
    public static bool Reveal(string path) {
        IntPtr pidl = ILCreateFromPathW(path);
        if (pidl == IntPtr.Zero) return false;
        try {
            return SHOpenFolderAndSelectItems(pidl, 0, IntPtr.Zero, 0) == 0;
        } finally {
            ILFree(pidl);
        }
    }
}
"@
if (-not [VeloShell]::Reveal($target)) {
    Start-Process -FilePath 'explorer.exe' -ArgumentList ('/select,"' + $target + '"') -WindowStyle Normal
}
`;
    await runPowerShell(script);
    return { opened: target, selected: true };
  }

  const dirScript = `
$target = ${literal}
Start-Process -FilePath 'explorer.exe' -ArgumentList ('"' + $target + '"') -WindowStyle Normal
`;
  await runPowerShell(dirScript);
  return { opened: target, selected: false };
}

/**
 * Abre o arquivo no reprodutor padrão do Windows (ex.: VLC) forçando WindowStyle Normal (SW_SHOWNORMAL),
 * evitando que o player herde SW_HIDE quando o VeloDrop roda silenciosamente via VeloDrop.vbs.
 */
export async function openMediaFile(filePath) {
  if (!filePath) throw new Error('Arquivo inválido.');
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error('O arquivo não existe mais no disco.');
  }

  const script = `
$target = ${psSingleQuote(resolved)}
Start-Process -FilePath $target -WindowStyle Normal
`;
  await runPowerShell(script);
  return { opened: resolved };
}

/**
 * Abre o seletor nativo de pastas do Windows via PowerShell (.NET Windows Forms).
 */
export async function pickWindowsFolder(initialDir = '') {
  const safeInitial = psSingleQuote(initialDir || '');
  const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = 'Escolha a pasta onde o VeloDrop salvará seus downloads'
$dialog.UseDescriptionForTitle = $true
$dialog.ShowNewFolderButton = $true
$init = ${safeInitial}
if ($init -and (Test-Path -LiteralPath $init)) { $dialog.SelectedPath = $init }
$form = New-Object System.Windows.Forms.Form
$form.TopMost = $true
$form.StartPosition = 'CenterScreen'
$result = $dialog.ShowDialog($form)
$form.Dispose()
if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $dialog.SelectedPath
}
`;
  const selected = await runPowerShell(script, 120000);
  return selected || null;
}
