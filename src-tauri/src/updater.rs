use crate::config::AppPaths;
use futures_util::StreamExt;
use serde::Serialize;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const GITHUB_LATEST_API: &str =
    "https://api.github.com/repos/yt-dlp/yt-dlp-nightly-builds/releases/latest";
const YTDLP_DOWNLOAD_URL: &str =
    "https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/yt-dlp.exe";

static UPDATE_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolStatus {
    pub installed: bool,
    pub version: Option<String>,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ffprobe_installed: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JsRuntimeStatus {
    pub name: String,
    pub version: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    pub ready: bool,
    pub ytdlp: ToolStatus,
    pub ffmpeg: ToolStatus,
    pub js_runtime: JsRuntimeStatus,
    pub updating: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current: Option<String>,
    pub latest: Option<String>,
    pub has_update: bool,
    pub published_at: Option<String>,
    pub release_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub stage: String,
    pub progress: u8,
    pub message: String,
}

async fn exec_first_line(bin: &Path, args: &[&str]) -> Option<String> {
    if !bin.exists() {
        return None;
    }
    let mut cmd = Command::new(bin);
    cmd.args(args);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = tokio::time::timeout(Duration::from_secs(10), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    stdout
        .lines()
        .next()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub async fn get_engine_status(paths: &AppPaths) -> EngineStatus {
    let ytdlp_path = paths.ytdlp_path();
    let ffmpeg_path = paths.ffmpeg_path();
    let ffprobe_path = paths.ffprobe_path();

    let (ytdlp_ver, ffmpeg_banner) = tokio::join!(
        exec_first_line(&ytdlp_path, &["--version"]),
        exec_first_line(&ffmpeg_path, &["-version"])
    );

    let ffmpeg_ver = ffmpeg_banner.as_ref().map(|banner| {
        if let Some(idx) = banner.find("ffmpeg version ") {
            let rest = &banner[idx + "ffmpeg version ".len()..];
            rest.split_whitespace().next().unwrap_or(banner).to_string()
        } else {
            banner.clone()
        }
    });

    let js_runtime = match paths.js_runtime() {
        Some((_id, label, p)) => JsRuntimeStatus {
            name: label.to_string(),
            version: "Embutido (1,8 MB)".to_string(),
            path: p.to_string_lossy().to_string(),
        },
        None => JsRuntimeStatus {
            name: "Nativo".to_string(),
            version: "Não detectado".to_string(),
            path: String::new(),
        },
    };

    EngineStatus {
        ready: ytdlp_ver.is_some() && ffmpeg_banner.is_some(),
        ytdlp: ToolStatus {
            installed: ytdlp_ver.is_some(),
            version: ytdlp_ver,
            path: ytdlp_path.to_string_lossy().to_string(),
            ffprobe_installed: None,
        },
        ffmpeg: ToolStatus {
            installed: ffmpeg_banner.is_some(),
            version: ffmpeg_ver,
            path: ffmpeg_path.to_string_lossy().to_string(),
            ffprobe_installed: Some(ffprobe_path.exists()),
        },
        js_runtime,
        updating: UPDATE_IN_PROGRESS.load(Ordering::Relaxed),
    }
}

pub async fn check_ytdlp_update(paths: &AppPaths) -> UpdateCheckResult {
    let current = exec_first_line(&paths.ytdlp_path(), &["--version"]).await;
    let client = match reqwest::Client::builder()
        .user_agent("VeloDrop/1.0")
        .timeout(Duration::from_secs(12))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return UpdateCheckResult {
                current,
                latest: None,
                has_update: false,
                published_at: None,
                release_url: None,
                error: Some(format!("Erro ao inicializar cliente HTTP: {e}")),
            };
        }
    };

    let res = match client
        .get(GITHUB_LATEST_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            return UpdateCheckResult {
                current,
                latest: None,
                has_update: false,
                published_at: None,
                release_url: None,
                error: Some(format!("GitHub retornou HTTP {}", r.status())),
            };
        }
        Err(e) => {
            return UpdateCheckResult {
                current,
                latest: None,
                has_update: false,
                published_at: None,
                release_url: None,
                error: Some(format!("Não foi possível verificar atualizações: {e}")),
            };
        }
    };

    let json: serde_json::Value = match res.json().await {
        Ok(j) => j,
        Err(e) => {
            return UpdateCheckResult {
                current,
                latest: None,
                has_update: false,
                published_at: None,
                release_url: None,
                error: Some(format!("Resposta inválida do GitHub: {e}")),
            };
        }
    };

    let latest = json
        .get("tag_name")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let has_update = match (&current, &latest) {
        (Some(c), Some(l)) => c != l,
        _ => false,
    };

    UpdateCheckResult {
        current,
        latest,
        has_update,
        published_at: json
            .get("published_at")
            .and_then(|v| v.as_str())
            .map(String::from),
        release_url: json
            .get("html_url")
            .and_then(|v| v.as_str())
            .map(String::from),
        error: None,
    }
}

pub async fn update_ytdlp<F>(paths: &AppPaths, on_progress: F) -> Result<String, String>
where
    F: Fn(UpdateProgress),
{
    if UPDATE_IN_PROGRESS.swap(true, Ordering::SeqCst) {
        return Err("Já existe uma atualização do motor em andamento.".into());
    }

    let result = do_update_ytdlp(paths, on_progress).await;
    UPDATE_IN_PROGRESS.store(false, Ordering::SeqCst);
    result
}

async fn do_update_ytdlp<F>(paths: &AppPaths, on_progress: F) -> Result<String, String>
where
    F: Fn(UpdateProgress),
{
    fs::create_dir_all(&paths.user_bin_dir).map_err(|e| e.to_string())?;
    let target = paths.ytdlp_update_target();
    let tmp = target.with_extension("exe.new");

    on_progress(UpdateProgress {
        stage: "connecting".into(),
        progress: 5,
        message: "Conectando ao GitHub oficial do yt-dlp...".into(),
    });

    let client = reqwest::Client::builder()
        .user_agent("VeloDrop/1.0")
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .get(YTDLP_DOWNLOAD_URL)
        .send()
        .await
        .map_err(|e| format!("Falha ao conectar ao GitHub: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Falha ao baixar yt-dlp.exe (HTTP {}).", resp.status()));
    }

    let total = resp.content_length().unwrap_or(0);
    let mut downloaded: u64 = 0;
    let mut last_pct: u8 = 5;

    let mut file = tokio::fs::File::create(&tmp)
        .await
        .map_err(|e| format!("Falha ao criar arquivo temporário: {e}"))?;

    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| format!("Erro durante download: {e}"))?;
        file.write_all(&bytes)
            .await
            .map_err(|e| format!("Erro ao gravar no disco: {e}"))?;
        downloaded += bytes.len() as u64;
        if total > 0 {
            let pct = (10 + ((downloaded as f64 / total as f64) * 82.0) as u8).min(92);
            if pct >= last_pct.saturating_add(4) || pct == 92 {
                last_pct = pct;
                on_progress(UpdateProgress {
                    stage: "downloading".into(),
                    progress: pct,
                    message: format!(
                        "Baixando yt-dlp ({:.1} / {:.1} MB)...",
                        downloaded as f64 / 1_048_576.0,
                        total as f64 / 1_048_576.0
                    ),
                });
            }
        }
    }
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);

    on_progress(UpdateProgress {
        stage: "verifying".into(),
        progress: 95,
        message: "Verificando novo binário...".into(),
    });

    let new_ver = match exec_first_line(&tmp, &["--version"]).await {
        Some(v) => v,
        None => {
            let _ = fs::remove_file(&tmp);
            return Err("O arquivo baixado não respondeu corretamente.".into());
        }
    };

    if target.exists() {
        let bak = target.with_extension("exe.bak");
        let _ = fs::remove_file(&bak);
        if let Err(e) = fs::rename(&target, &bak) {
            let _ = fs::remove_file(&tmp);
            return Err(format!(
                "Não foi possível substituir yt-dlp.exe (talvez haja download em execução): {e}"
            ));
        }
        if let Err(e) = fs::rename(&tmp, &target) {
            let _ = fs::rename(&bak, &target);
            let _ = fs::remove_file(&tmp);
            return Err(format!("Falha ao aplicar atualização: {e}"));
        }
        let _ = fs::remove_file(&bak);
    } else {
        fs::rename(&tmp, &target).map_err(|e| format!("Falha ao salvar yt-dlp.exe: {e}"))?;
    }

    on_progress(UpdateProgress {
        stage: "done".into(),
        progress: 100,
        message: format!("Motor atualizado para yt-dlp {new_ver}!"),
    });

    Ok(new_ver)
}
