use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub data_dir: PathBuf,
    pub bundled_bin_dir: PathBuf,
    pub user_bin_dir: PathBuf,
}

impl AppPaths {
    pub fn new(data_dir: PathBuf, bundled_bin_dir: PathBuf) -> Self {
        let user_bin_dir = data_dir.join("bin");
        let _ = fs::create_dir_all(&data_dir);
        let _ = fs::create_dir_all(&user_bin_dir);
        Self {
            data_dir,
            bundled_bin_dir,
            user_bin_dir,
        }
    }

    pub fn settings_path(&self) -> PathBuf {
        self.data_dir.join("settings.json")
    }

    pub fn history_path(&self) -> PathBuf {
        self.data_dir.join("history.json")
    }

    pub fn cookies_path(&self) -> PathBuf {
        self.data_dir.join("cookies.txt")
    }

    pub fn ytdlp_path(&self) -> PathBuf {
        let updated = self.user_bin_dir.join("yt-dlp.exe");
        if updated.exists() {
            return updated;
        }
        self.bundled_bin_dir.join("yt-dlp.exe")
    }

    pub fn ytdlp_update_target(&self) -> PathBuf {
        self.user_bin_dir.join("yt-dlp.exe")
    }

    pub fn ffmpeg_dir(&self) -> PathBuf {
        if self.user_bin_dir.join("ffmpeg.exe").exists() {
            return self.user_bin_dir.clone();
        }
        self.bundled_bin_dir.clone()
    }

    pub fn ffmpeg_path(&self) -> PathBuf {
        self.ffmpeg_dir().join("ffmpeg.exe")
    }

    pub fn ffprobe_path(&self) -> PathBuf {
        self.ffmpeg_dir().join("ffprobe.exe")
    }

    /// Retorna (nome_para_ytdlp, nome_exibicao, caminho) para o runtime JS embutido (QuickJS ou Deno)
    pub fn js_runtime(&self) -> Option<(&'static str, &'static str, PathBuf)> {
        let qjs = self.bundled_bin_dir.join("qjs.exe");
        if qjs.exists() {
            return Some(("quickjs", "QuickJS-NG (Rust)", qjs));
        }
        let deno = self.bundled_bin_dir.join("deno.exe");
        if deno.exists() {
            return Some(("deno", "Deno", deno));
        }
        None
    }

    pub fn has_cookies_file(&self) -> bool {
        let p = self.cookies_path();
        fs::metadata(p).map(|m| m.len() > 20).unwrap_or(false)
    }

    pub fn cookies_info(&self) -> CookiesInfo {
        let p = self.cookies_path();
        let meta = match fs::metadata(&p) {
            Ok(m) if m.len() > 20 => m,
            _ => {
                return CookiesInfo {
                    exists: false,
                    size: 0,
                    updated_at: None,
                    domains: vec![],
                };
            }
        };

        let mut domains = BTreeSet::new();
        if let Ok(content) = fs::read_to_string(&p) {
            for line in content.lines() {
                let line = line.trim();
                if line.is_empty() || line.starts_with('#') {
                    continue;
                }
                let parts: Vec<&str> = line.split('\t').collect();
                if parts.len() >= 7 {
                    let d = parts[0].trim_start_matches('.').to_lowercase();
                    if d.contains("youtube") || d.contains("google") {
                        domains.insert("YouTube".to_string());
                    }
                    if d.contains("instagram") {
                        domains.insert("Instagram".to_string());
                    }
                    if d.contains("tiktok") {
                        domains.insert("TikTok".to_string());
                    }
                    if d.contains("twitter") || d.contains("x.com") {
                        domains.insert("X/Twitter".to_string());
                    }
                }
            }
        }

        let updated_at = meta
            .modified()
            .ok()
            .map(|t| DateTime::<Utc>::from(t).to_rfc3339());

        CookiesInfo {
            exists: true,
            size: meta.len(),
            updated_at,
            domains: domains.into_iter().collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default = "default_download_dir")]
    pub download_dir: String,
    #[serde(default = "default_mode")]
    pub default_mode: String,
    #[serde(default = "default_resolution")]
    pub default_resolution: String,
    #[serde(default = "default_audio_format")]
    pub audio_format: String,
    #[serde(default = "default_audio_quality")]
    pub audio_quality: String,
    #[serde(default = "default_true")]
    pub compatibility_mp4: bool,
    #[serde(default = "default_true")]
    pub remove_watermark: bool,
    #[serde(default = "default_true")]
    pub embed_thumbnail: bool,
    #[serde(default = "default_true")]
    pub embed_metadata: bool,
    #[serde(default)]
    pub embed_subtitles: bool,
    #[serde(default = "default_sub_langs")]
    pub subtitle_langs: String,
    #[serde(default = "default_cookie_source")]
    pub cookie_source: String,
    #[serde(default = "default_concurrent_downloads")]
    pub concurrent_downloads: usize,
    #[serde(default = "default_concurrent_fragments")]
    pub concurrent_fragments: usize,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
}

fn default_download_dir() -> String {
    dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .unwrap_or_else(|| PathBuf::from("C:\\Downloads"))
        .join("VeloDrop")
        .to_string_lossy()
        .to_string()
}
fn default_mode() -> String {
    "video".into()
}
fn default_resolution() -> String {
    "1080".into()
}
fn default_audio_format() -> String {
    "mp3".into()
}
fn default_audio_quality() -> String {
    "320".into()
}
fn default_true() -> bool {
    true
}
fn default_sub_langs() -> String {
    "pt,pt-BR,en".into()
}
fn default_cookie_source() -> String {
    "none".into()
}
fn default_concurrent_downloads() -> usize {
    2
}
fn default_concurrent_fragments() -> usize {
    4
}
fn default_theme() -> String {
    "dark".into()
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            download_dir: default_download_dir(),
            default_mode: default_mode(),
            default_resolution: default_resolution(),
            audio_format: default_audio_format(),
            audio_quality: default_audio_quality(),
            compatibility_mp4: true,
            remove_watermark: true,
            embed_thumbnail: true,
            embed_metadata: true,
            embed_subtitles: false,
            subtitle_langs: default_sub_langs(),
            cookie_source: default_cookie_source(),
            concurrent_downloads: 2,
            concurrent_fragments: 4,
            theme: default_theme(),
            auto_check_updates: true,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PartialSettings {
    pub download_dir: Option<String>,
    pub default_mode: Option<String>,
    pub default_resolution: Option<String>,
    pub audio_format: Option<String>,
    pub audio_quality: Option<String>,
    pub compatibility_mp4: Option<bool>,
    pub remove_watermark: Option<bool>,
    pub embed_thumbnail: Option<bool>,
    pub embed_metadata: Option<bool>,
    pub embed_subtitles: Option<bool>,
    pub subtitle_langs: Option<String>,
    pub cookie_source: Option<String>,
    pub concurrent_downloads: Option<usize>,
    pub concurrent_fragments: Option<usize>,
    pub theme: Option<String>,
    pub auto_check_updates: Option<bool>,
}

impl Settings {
    pub fn apply_patch(&mut self, patch: PartialSettings) {
        if let Some(v) = patch.download_dir {
            if !v.trim().is_empty() {
                self.download_dir = v;
            }
        }
        if let Some(v) = patch.default_mode {
            self.default_mode = v;
        }
        if let Some(v) = patch.default_resolution {
            self.default_resolution = v;
        }
        if let Some(v) = patch.audio_format {
            if matches!(v.as_str(), "mp3" | "m4a" | "wav" | "flac") {
                self.audio_format = v;
            }
        }
        if let Some(v) = patch.audio_quality {
            if matches!(v.as_str(), "320" | "256" | "192" | "128") {
                self.audio_quality = v;
            }
        }
        if let Some(v) = patch.compatibility_mp4 {
            self.compatibility_mp4 = v;
        }
        if let Some(v) = patch.remove_watermark {
            self.remove_watermark = v;
        }
        if let Some(v) = patch.embed_thumbnail {
            self.embed_thumbnail = v;
        }
        if let Some(v) = patch.embed_metadata {
            self.embed_metadata = v;
        }
        if let Some(v) = patch.embed_subtitles {
            self.embed_subtitles = v;
        }
        if let Some(v) = patch.subtitle_langs {
            self.subtitle_langs = v;
        }
        if let Some(v) = patch.cookie_source {
            if matches!(
                v.as_str(),
                "none" | "file" | "firefox" | "edge" | "chrome" | "brave" | "opera"
            ) {
                self.cookie_source = v;
            }
        }
        if let Some(v) = patch.concurrent_downloads {
            self.concurrent_downloads = v.clamp(1, 4);
        }
        if let Some(v) = patch.concurrent_fragments {
            self.concurrent_fragments = v.clamp(1, 8);
        }
        if let Some(v) = patch.theme {
            self.theme = if v == "light" { "light".into() } else { "dark".into() };
        }
        if let Some(v) = patch.auto_check_updates {
            self.auto_check_updates = v;
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CookiesInfo {
    pub exists: bool,
    pub size: u64,
    pub updated_at: Option<String>,
    pub domains: Vec<String>,
}

pub fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Falha ao criar diretório: {e}"))?;
    }
    let tmp = path.with_extension("json.tmp");
    let data = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    fs::write(&tmp, data).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn load_settings(paths: &AppPaths) -> Settings {
    let p = paths.settings_path();
    if let Ok(text) = fs::read_to_string(&p) {
        if let Ok(mut parsed) = serde_json::from_str::<Settings>(&text) {
            if parsed.download_dir.trim().is_empty() {
                parsed.download_dir = default_download_dir();
            }
            return parsed;
        }
    }
    let def = Settings::default();
    let _ = write_json_atomic(&p, &def);
    def
}

pub fn save_settings(paths: &AppPaths, settings: &Settings) -> Result<(), String> {
    write_json_atomic(&paths.settings_path(), settings)
}
