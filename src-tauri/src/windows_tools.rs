use base64::Engine;
use std::path::{Path, PathBuf};
use tokio::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn encode_ps_utf16(script: &str) -> String {
    let utf16: Vec<u8> = script
        .encode_utf16()
        .flat_map(|c| c.to_le_bytes())
        .collect();
    base64::engine::general_purpose::STANDARD.encode(utf16)
}

fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

async fn run_ps(script: &str) -> Result<(), String> {
    let encoded = encode_ps_utf16(script);
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-EncodedCommand",
        &encoded,
    ]);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = cmd
        .output()
        .await
        .map_err(|e| format!("Falha ao executar ação do Windows: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if !err.is_empty() {
            return Err(err);
        }
    }
    Ok(())
}

/// Seletor nativo de pastas do Windows 11 via rfd (IFileDialog nativo em Rust — zero PowerShell).
pub async fn pick_folder(initial_dir: &str) -> Option<String> {
    let mut dialog = rfd::AsyncFileDialog::new()
        .set_title("Escolha a pasta onde o VeloDrop salvará seus downloads");
    let init = PathBuf::from(initial_dir);
    if init.exists() {
        dialog = dialog.set_directory(&init);
    }
    dialog
        .pick_folder()
        .await
        .map(|handle| handle.path().to_string_lossy().to_string())
}

/// Abre o Windows Explorer com o arquivo selecionado (ou a pasta diretamente).
pub async fn open_in_explorer(target_path: &str) -> Result<(String, bool), String> {
    if target_path.trim().is_empty() {
        return Err("Caminho inválido.".into());
    }
    let path = Path::new(target_path);
    let (target, is_file) = if path.exists() {
        (path.to_path_buf(), path.is_file())
    } else if let Some(parent) = path.parent().filter(|p| p.exists()) {
        (parent.to_path_buf(), false)
    } else {
        return Err("Arquivo ou pasta não encontrado no disco.".into());
    };

    let target_str = target.to_string_lossy().to_string();
    let literal = ps_quote(&target_str);

    if is_file {
        let script = format!(
            r#"
$target = {literal}
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class VeloShellRs {{
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr ILCreateFromPathW(string pszPath);
    [DllImport("shell32.dll")]
    public static extern int SHOpenFolderAndSelectItems(IntPtr pidlFolder, uint cidl, IntPtr apidl, uint dwFlags);
    [DllImport("shell32.dll")]
    public static extern void ILFree(IntPtr pidl);
    public static bool Reveal(string path) {{
        IntPtr pidl = ILCreateFromPathW(path);
        if (pidl == IntPtr.Zero) return false;
        try {{
            return SHOpenFolderAndSelectItems(pidl, 0, IntPtr.Zero, 0) == 0;
        }} finally {{
            ILFree(pidl);
        }}
    }}
}}
"@
if (-not [VeloShellRs]::Reveal($target)) {{
    Start-Process -FilePath 'explorer.exe' -ArgumentList ('/select,"' + $target + '"') -WindowStyle Normal
}}
"#
        );
        run_ps(&script).await?;
        return Ok((target_str, true));
    }

    let dir_script = format!(
        r#"
$target = {literal}
Start-Process -FilePath 'explorer.exe' -ArgumentList ('"' + $target + '"') -WindowStyle Normal
"#
    );
    run_ps(&dir_script).await?;
    Ok((target_str, false))
}

/// Abre arquivo no reprodutor padrão do Windows (VLC, etc.) forçando janela visível normal.
pub async fn open_media_file(file_path: &str) -> Result<String, String> {
    let path = Path::new(file_path);
    if !path.exists() {
        return Err("O arquivo não existe mais no disco.".into());
    }
    let target_str = path.to_string_lossy().to_string();
    let script = format!(
        r#"
$target = {}
Start-Process -FilePath $target -WindowStyle Normal
"#,
        ps_quote(&target_str)
    );
    run_ps(&script).await?;
    Ok(target_str)
}
