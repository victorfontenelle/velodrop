use crate::config::{AppPaths, Settings};
use crate::errors::{classify_error, ClassifiedError};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::time::Duration;
use tokio::process::Command;
use url::Url;

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformMeta {
    pub id: String,
    pub name: String,
    pub color: String,
    pub supports_watermark_removal: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolutionOption {
    pub resolution: String,
    pub short_side: Option<u32>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub tag: String,
    pub label: String,
    pub fps: Option<u32>,
    pub ext: String,
    pub vcodec: String,
    pub is_h264: bool,
    pub estimated_bytes: Option<u64>,
    pub has_direct_audio: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistEntry {
    pub index: usize,
    pub id: String,
    pub title: String,
    pub url: String,
    pub duration: Option<f64>,
    pub thumbnail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaAnalysis {
    pub url: String,
    pub platform: PlatformMeta,
    pub is_playlist: bool,
    pub is_carousel: bool,
    pub has_playlist_param: bool,
    pub id: Option<String>,
    pub title: String,
    pub uploader: String,
    pub thumbnail: Option<String>,
    pub duration: Option<f64>,
    pub view_count: Option<u64>,
    pub like_count: Option<u64>,
    pub upload_date: Option<String>,
    pub description: String,
    pub entry_count: usize,
    pub entries: Vec<PlaylistEntry>,
    pub orientation: String,
    pub watermark_free_available: bool,
    pub resolutions: Vec<ResolutionOption>,
    pub audio_estimate_bytes: Option<u64>,
    pub subtitles_available: bool,
    pub has_portuguese_subs: bool,
    pub has_english_subs: bool,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct StrategyOpts {
    pub skip_cookies: bool,
    pub youtube_fallback_client: bool,
    pub fallback_format: bool,
    pub skip_postprocess_extras: bool,
}

pub fn normalize_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Cole um link válido para começar.".into());
    }
    let candidate = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else if trimmed.contains('.') && !trimmed.contains(' ') {
        format!("https://{trimmed}")
    } else {
        return Err("O texto informado não parece ser uma URL válida.".into());
    };

    let parsed = Url::parse(&candidate)
        .map_err(|_| "URL inválida. Verifique se o link foi copiado por completo.".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Apenas links HTTP e HTTPS são suportados.".into());
    }
    Ok(parsed.to_string())
}

pub fn detect_platform(url_str: &str) -> PlatformMeta {
    let host = Url::parse(url_str)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.trim_start_matches("www.").to_lowercase()))
        .unwrap_or_default();

    let (id, name, color, wm) =
        if host == "youtu.be" || host.ends_with("youtube.com") || host.ends_with("youtube-nocookie.com") {
            ("youtube", "YouTube", "#ef4444", false)
        } else if host.ends_with("instagram.com") || host == "instagr.am" || host.ends_with("ddinstagram.com") {
            ("instagram", "Instagram", "#ec4899", false)
        } else if host.ends_with("tiktok.com") || host == "vm.tiktok.com" || host == "vt.tiktok.com" {
            ("tiktok", "TikTok", "#06b6d4", true)
        } else if host == "x.com" || host.ends_with(".x.com") || host.ends_with("twitter.com") {
            ("twitter", "X / Twitter", "#38bdf8", false)
        } else if host.ends_with("reddit.com") || host == "redd.it" {
            ("reddit", "Reddit", "#f97316", false)
        } else if host.ends_with("twitch.tv") {
            ("twitch", "Twitch", "#a855f7", false)
        } else if host.ends_with("facebook.com") || host == "fb.watch" {
            ("facebook", "Facebook", "#3b82f6", false)
        } else if host.ends_with("pinterest.com") || host == "pin.it" {
            ("pinterest", "Pinterest", "#e11d48", false)
        } else if host.ends_with("vimeo.com") {
            ("vimeo", "Vimeo", "#0ea5e9", false)
        } else if host.ends_with("soundcloud.com") {
            ("soundcloud", "SoundCloud", "#ff5500", false)
        } else {
            ("other", "Web", "#6366f1", false)
        };

    PlatformMeta {
        id: id.into(),
        name: name.into(),
        color: color.into(),
        supports_watermark_removal: wm,
    }
}

pub fn build_common_args(paths: &AppPaths, settings: &Settings, opts: &StrategyOpts) -> Vec<String> {
    let mut args = vec![
        "--ffmpeg-location".into(),
        paths.ffmpeg_dir().to_string_lossy().to_string(),
        "--remote-components".into(),
        "ejs:github".into(),
        "--no-warnings".into(),
        "--no-color".into(),
        "--encoding".into(),
        "utf-8".into(),
        "--retries".into(),
        "8".into(),
        "--fragment-retries".into(),
        "8".into(),
        "--file-access-retries".into(),
        "5".into(),
        "--retry-sleep".into(),
        "2".into(),
    ];

    if let Some((rt_name, _label, rt_path)) = paths.js_runtime() {
        args.push("--js-runtimes".into());
        args.push(format!("{rt_name}:{}", rt_path.to_string_lossy()));
    }

    if !opts.skip_cookies {
        match settings.cookie_source.as_str() {
            "file" if paths.has_cookies_file() => {
                args.push("--cookies".into());
                args.push(paths.cookies_path().to_string_lossy().to_string());
            }
            b @ ("firefox" | "edge" | "chrome" | "brave" | "opera") => {
                args.push("--cookies-from-browser".into());
                args.push(b.into());
            }
            _ => {}
        }
    }

    if opts.youtube_fallback_client {
        args.push("--extractor-args".into());
        args.push("youtube:player_client=android_vr,web".into());
    }

    args
}

async fn run_ytdlp_json(paths: &AppPaths, args: &[String]) -> Result<Value, String> {
    let ytdlp = paths.ytdlp_path();
    if !ytdlp.exists() {
        return Err("Motor yt-dlp.exe não encontrado na pasta de recursos.".into());
    }

    let mut cmd = Command::new(&ytdlp);
    cmd.args(args).env("PYTHONUTF8", "1");
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = tokio::time::timeout(Duration::from_secs(48), cmd.output())
        .await
        .map_err(|_| "Tempo limite esgotado ao analisar o link (48s).".to_string())?
        .map_err(|e| format!("Falha ao executar yt-dlp: {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();

    if output.status.success() && !stdout.trim().is_empty() {
        serde_json::from_str::<Value>(&stdout)
            .map_err(|e| format!("Resposta inválida do analisador: {e}"))
    } else {
        Err(format!("{stderr}\n{stdout}"))
    }
}

fn resolution_bucket(short_side: u32) -> Option<u32> {
    if short_side == 0 {
        return None;
    }
    Some(if short_side >= 2000 {
        2160
    } else if short_side >= 1350 {
        1440
    } else if short_side >= 980 {
        1080
    } else if short_side >= 650 {
        720
    } else if short_side >= 430 {
        480
    } else if short_side >= 310 {
        360
    } else {
        240
    })
}

fn resolution_label(bucket: u32) -> (&'static str, String) {
    match bucket {
        2160 => ("4K", "2160p Ultra HD".into()),
        1440 => ("2K", "1440p Quad HD".into()),
        1080 => ("FHD", "1080p Full HD".into()),
        720 => ("HD", "720p HD".into()),
        480 => ("SD", "480p Padrão".into()),
        360 => ("LEVE", "360p Leve".into()),
        _ => ("ECO", format!("{bucket}p Compacto")),
    }
}

fn is_watermarked_format(f: &Value) -> bool {
    let fid = f.get("format_id").and_then(Value::as_str).unwrap_or("");
    let fnote = f.get("format_note").and_then(Value::as_str).unwrap_or("");
    let fmt = f.get("format").and_then(Value::as_str).unwrap_or("");
    let sig = format!("{fid} {fnote} {fmt}").to_lowercase();
    sig.contains("watermark") || sig.contains("download_addr")
}

fn pick_best_thumbnail(info: &Value) -> Option<String> {
    if let Some(t) = info.get("thumbnail").and_then(Value::as_str) {
        if !t.is_empty() {
            return Some(t.to_string());
        }
    }
    if let Some(arr) = info.get("thumbnails").and_then(Value::as_array) {
        let mut best: Option<(u64, String)> = None;
        for item in arr {
            if let Some(u) = item.get("url").and_then(Value::as_str) {
                let w = item.get("width").and_then(Value::as_u64).unwrap_or(0);
                if best.as_ref().map(|(bw, _)| w >= *bw).unwrap_or(true) {
                    best = Some((w, u.to_string()));
                }
            }
        }
        return best.map(|(_, u)| u);
    }
    None
}

struct FormatSummary {
    orientation: String,
    watermark_free_available: bool,
    resolutions: Vec<ResolutionOption>,
    audio_estimate_bytes: Option<u64>,
    subtitles_available: bool,
    has_portuguese_subs: bool,
    has_english_subs: bool,
}

fn summarize_formats(info: &Value, platform_id: &str) -> FormatSummary {
    let raw_formats = info
        .get("formats")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let duration = info.get("duration").and_then(Value::as_f64).unwrap_or(0.0);

    // Melhor áudio para somar estimativa de tamanho aos fluxos DASH
    let mut best_audio_score = -1.0_f64;
    let mut best_audio_bytes: u64 = 0;
    for f in &raw_formats {
        let acodec = f.get("acodec").and_then(Value::as_str).unwrap_or("none");
        let vcodec = f.get("vcodec").and_then(Value::as_str).unwrap_or("none");
        if acodec != "none" && vcodec == "none" {
            let br = f
                .get("abr")
                .or_else(|| f.get("tbr"))
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            if br > best_audio_score {
                best_audio_score = br;
                best_audio_bytes = f
                    .get("filesize")
                    .or_else(|| f.get("filesize_approx"))
                    .and_then(Value::as_u64)
                    .unwrap_or_else(|| {
                        if br > 0.0 && duration > 0.0 {
                            ((br * 1000.0 * duration) / 8.0) as u64
                        } else {
                            0
                        }
                    });
            }
        }
    }

    let video_formats: Vec<&Value> = raw_formats
        .iter()
        .filter(|f| {
            let vcodec = f.get("vcodec").and_then(Value::as_str).unwrap_or("none");
            let ext = f.get("ext").and_then(Value::as_str).unwrap_or("");
            let w = f.get("width").and_then(Value::as_u64).unwrap_or(0);
            let h = f.get("height").and_then(Value::as_u64).unwrap_or(0);
            vcodec != "none" && (w > 0 || h > 0) && ext != "mhtml"
        })
        .collect();

    let clean_tiktok: Vec<&Value> = if platform_id == "tiktok" {
        video_formats
            .iter()
            .copied()
            .filter(|f| !is_watermarked_format(f))
            .collect()
    } else {
        video_formats.clone()
    };

    let watermark_free_available = platform_id == "tiktok" && !clean_tiktok.is_empty();
    let candidates = if watermark_free_available {
        &clean_tiktok
    } else {
        &video_formats
    };

    let mut vertical_count = 0usize;
    let mut landscape_count = 0usize;
    for f in candidates {
        let w = f.get("width").and_then(Value::as_u64).unwrap_or(0);
        let h = f.get("height").and_then(Value::as_u64).unwrap_or(0);
        if w > 0 && h > 0 {
            if h > w {
                vertical_count += 1;
            } else {
                landscape_count += 1;
            }
        }
    }

    let info_w = info.get("width").and_then(Value::as_u64).unwrap_or(0);
    let info_h = info.get("height").and_then(Value::as_u64).unwrap_or(0);
    let orientation = if vertical_count > landscape_count || (vertical_count == 0 && info_h > info_w) {
        "vertical".to_string()
    } else {
        "landscape".to_string()
    };

    let mut buckets: BTreeMap<u32, (f64, ResolutionOption)> = BTreeMap::new();

    for f in candidates {
        let w = f.get("width").and_then(Value::as_u64).unwrap_or(0) as u32;
        let h = f.get("height").and_then(Value::as_u64).unwrap_or(0) as u32;
        let short_side = if w > 0 && h > 0 { w.min(h) } else { h.max(w) };
        let Some(bucket) = resolution_bucket(short_side) else {
            continue;
        };

        let acodec = f.get("acodec").and_then(Value::as_str).unwrap_or("none");
        let has_audio = acodec != "none";
        let vbr = f
            .get("vbr")
            .or_else(|| f.get("tbr"))
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        let video_bytes = f
            .get("filesize")
            .or_else(|| f.get("filesize_approx"))
            .and_then(Value::as_u64)
            .unwrap_or_else(|| {
                if vbr > 0.0 && duration > 0.0 {
                    ((vbr * 1000.0 * duration) / 8.0) as u64
                } else {
                    0
                }
            });
        let est_bytes = if video_bytes > 0 {
            Some(video_bytes + if has_audio { 0 } else { best_audio_bytes })
        } else {
            None
        };

        let vcodec_full = f.get("vcodec").and_then(Value::as_str).unwrap_or("auto");
        let vcodec_lower = vcodec_full.to_lowercase();
        let is_h264 = vcodec_lower.starts_with("avc") || vcodec_lower.contains("h264");
        let fps = f.get("fps").and_then(Value::as_f64).map(|x| x.round() as u32);
        let ext = f.get("ext").and_then(Value::as_str).unwrap_or("mp4");

        let score = (if fps.unwrap_or(0) >= 50 { 20.0 } else { 0.0 })
            + (if is_h264 && bucket <= 1080 { 15.0 } else { 0.0 })
            + (if ext == "mp4" { 8.0 } else { 0.0 })
            + (vbr / 1000.0);

        let should_replace = buckets
            .get(&bucket)
            .map(|(old_score, _)| score > *old_score)
            .unwrap_or(true);

        if should_replace {
            let (tag, label) = resolution_label(bucket);
            buckets.insert(
                bucket,
                (
                    score,
                    ResolutionOption {
                        resolution: bucket.to_string(),
                        short_side: Some(short_side),
                        width: (w > 0).then_some(w),
                        height: (h > 0).then_some(h),
                        tag: tag.into(),
                        label,
                        fps: fps.filter(|&v| v > 0),
                        ext: ext.into(),
                        vcodec: vcodec_full.split('.').next().unwrap_or("auto").into(),
                        is_h264,
                        estimated_bytes: est_bytes,
                        has_direct_audio: has_audio,
                    },
                ),
            );
        }
    }

    let mut resolutions: Vec<ResolutionOption> = buckets
        .into_iter()
        .rev()
        .map(|(_, (_, opt))| opt)
        .collect();

    if resolutions.is_empty() {
        resolutions.push(ResolutionOption {
            resolution: "best".into(),
            short_side: None,
            width: (info_w > 0).then_some(info_w as u32),
            height: (info_h > 0).then_some(info_h as u32),
            tag: "MAX".into(),
            label: "Melhor disponível".into(),
            fps: None,
            ext: "mp4".into(),
            vcodec: "auto".into(),
            is_h264: true,
            estimated_bytes: None,
            has_direct_audio: true,
        });
    }

    let mut sub_keys: Vec<String> = Vec::new();
    if let Some(obj) = info.get("subtitles").and_then(Value::as_object) {
        sub_keys.extend(obj.keys().cloned());
    }
    if let Some(obj) = info.get("automatic_captions").and_then(Value::as_object) {
        sub_keys.extend(obj.keys().cloned());
    }
    let has_portuguese_subs = sub_keys.iter().any(|k| k.to_lowercase().starts_with("pt"));
    let has_english_subs = sub_keys.iter().any(|k| k.to_lowercase().starts_with("en"));

    let audio_estimate_bytes = if best_audio_bytes > 0 {
        Some(best_audio_bytes)
    } else if duration > 0.0 {
        Some(((256_000.0 * duration) / 8.0) as u64)
    } else {
        None
    };

    FormatSummary {
        orientation,
        watermark_free_available,
        resolutions,
        audio_estimate_bytes,
        subtitles_available: !sub_keys.is_empty(),
        has_portuguese_subs,
        has_english_subs,
    }
}

pub async fn analyze_media(
    paths: &AppPaths,
    settings: &Settings,
    raw_url: &str,
    include_playlist_opt: bool,
) -> Result<MediaAnalysis, ClassifiedError> {
    let url = normalize_url(raw_url).map_err(|msg| classify_error(&msg, "other"))?;
    let platform = detect_platform(&url);
    let parsed = Url::parse(&url).unwrap();

    let is_explicit_playlist = platform.id == "youtube" && parsed.path().starts_with("/playlist");
    let has_playlist_param = platform.id == "youtube"
        && !is_explicit_playlist
        && parsed.query_pairs().any(|(k, _)| k == "list");
    let include_playlist = include_playlist_opt || is_explicit_playlist;

    let build_args = |opts: &StrategyOpts| {
        let mut args = build_common_args(paths, settings, opts);
        args.push("--dump-single-json".into());
        if include_playlist {
            args.push("--flat-playlist".into());
        } else if has_playlist_param {
            args.push("--no-playlist".into());
        }
        args.push(url.clone());
        args
    };

    let mut warning: Option<String> = None;
    let info = match run_ytdlp_json(paths, &build_args(&StrategyOpts::default())).await {
        Ok(v) => v,
        Err(first_err) => {
            let c1 = classify_error(&first_err, &platform.id);
            if c1.can_retry_without_browser_cookies && settings.cookie_source != "none" {
                let retry_opts = StrategyOpts {
                    skip_cookies: true,
                    ..Default::default()
                };
                match run_ytdlp_json(paths, &build_args(&retry_opts)).await {
                    Ok(v) => {
                        warning = Some("Os cookies do navegador estavam bloqueados pelo Windows; a análise foi feita sem login. Para links privados/Instagram, use cookies.txt ou Firefox em Configurações.".into());
                        v
                    }
                    Err(e2) => return Err(classify_error(&e2, &platform.id)),
                }
            } else if c1.can_retry_with_fallback_client && platform.id == "youtube" {
                let retry_opts = StrategyOpts {
                    youtube_fallback_client: true,
                    ..Default::default()
                };
                match run_ytdlp_json(paths, &build_args(&retry_opts)).await {
                    Ok(v) => {
                        warning = Some("Análise concluída via rota alternativa do YouTube.".into());
                        v
                    }
                    Err(e2) => return Err(classify_error(&e2, &platform.id)),
                }
            } else {
                return Err(c1);
            }
        }
    };

    let is_playlist_type = info.get("_type").and_then(Value::as_str) == Some("playlist");
    if is_playlist_type {
        if let Some(entries_val) = info.get("entries").and_then(Value::as_array) {
            let valid: Vec<&Value> = entries_val.iter().filter(|e| !e.is_null()).collect();
            let is_carousel = platform.id == "instagram" && valid.len() <= 15;
            let first = valid.first().copied();

            let summary = if let Some(fe) = first.filter(|f| f.get("formats").is_some()) {
                summarize_formats(fe, &platform.id)
            } else {
                FormatSummary {
                    orientation: "landscape".into(),
                    watermark_free_available: platform.id == "tiktok",
                    resolutions: vec![
                        ResolutionOption {
                            resolution: "2160".into(),
                            short_side: Some(2160),
                            width: None,
                            height: None,
                            tag: "4K".into(),
                            label: "2160p Ultra HD".into(),
                            fps: None,
                            ext: "mp4".into(),
                            vcodec: "auto".into(),
                            is_h264: false,
                            estimated_bytes: None,
                            has_direct_audio: false,
                        },
                        ResolutionOption {
                            resolution: "1080".into(),
                            short_side: Some(1080),
                            width: None,
                            height: None,
                            tag: "FHD".into(),
                            label: "1080p Full HD".into(),
                            fps: None,
                            ext: "mp4".into(),
                            vcodec: "auto".into(),
                            is_h264: true,
                            estimated_bytes: None,
                            has_direct_audio: false,
                        },
                        ResolutionOption {
                            resolution: "720".into(),
                            short_side: Some(720),
                            width: None,
                            height: None,
                            tag: "HD".into(),
                            label: "720p HD".into(),
                            fps: None,
                            ext: "mp4".into(),
                            vcodec: "auto".into(),
                            is_h264: true,
                            estimated_bytes: None,
                            has_direct_audio: true,
                        },
                        ResolutionOption {
                            resolution: "480".into(),
                            short_side: Some(480),
                            width: None,
                            height: None,
                            tag: "SD".into(),
                            label: "480p Padrão".into(),
                            fps: None,
                            ext: "mp4".into(),
                            vcodec: "auto".into(),
                            is_h264: true,
                            estimated_bytes: None,
                            has_direct_audio: true,
                        },
                    ],
                    audio_estimate_bytes: None,
                    subtitles_available: false,
                    has_portuguese_subs: false,
                    has_english_subs: false,
                }
            };

            let total_dur: f64 = valid
                .iter()
                .filter_map(|e| e.get("duration").and_then(Value::as_f64))
                .sum();

            let entries: Vec<PlaylistEntry> = valid
                .iter()
                .take(50)
                .enumerate()
                .map(|(i, e)| PlaylistEntry {
                    index: i + 1,
                    id: e
                        .get("id")
                        .and_then(Value::as_str)
                        .map(String::from)
                        .unwrap_or_else(|| (i + 1).to_string()),
                    title: e
                        .get("title")
                        .and_then(Value::as_str)
                        .map(String::from)
                        .unwrap_or_else(|| format!("Vídeo {}", i + 1)),
                    url: e
                        .get("webpage_url")
                        .or_else(|| e.get("url"))
                        .and_then(Value::as_str)
                        .map(String::from)
                        .unwrap_or_else(|| url.clone()),
                    duration: e.get("duration").and_then(Value::as_f64),
                    thumbnail: pick_best_thumbnail(e),
                })
                .collect();

            let title = info
                .get("title")
                .and_then(Value::as_str)
                .or_else(|| first.and_then(|f| f.get("title")).and_then(Value::as_str))
                .unwrap_or(if is_carousel {
                    "Carrossel do Instagram"
                } else {
                    "Playlist"
                })
                .to_string();

            let uploader = info
                .get("uploader")
                .or_else(|| info.get("channel"))
                .and_then(Value::as_str)
                .or_else(|| first.and_then(|f| f.get("uploader")).and_then(Value::as_str))
                .unwrap_or(&platform.name)
                .to_string();

            let thumbnail = pick_best_thumbnail(&info).or_else(|| first.and_then(pick_best_thumbnail));

            return Ok(MediaAnalysis {
                url,
                platform,
                is_playlist: true,
                is_carousel,
                has_playlist_param,
                id: info.get("id").and_then(Value::as_str).map(String::from),
                title,
                uploader,
                thumbnail,
                duration: (total_dur > 0.0).then_some(total_dur),
                view_count: None,
                like_count: None,
                upload_date: None,
                description: String::new(),
                entry_count: valid.len(),
                entries,
                orientation: summary.orientation,
                watermark_free_available: summary.watermark_free_available,
                resolutions: summary.resolutions,
                audio_estimate_bytes: summary.audio_estimate_bytes,
                subtitles_available: summary.subtitles_available,
                has_portuguese_subs: summary.has_portuguese_subs,
                has_english_subs: summary.has_english_subs,
                warning,
            });
        }
    }

    let summary = summarize_formats(&info, &platform.id);
    let title = info
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("Vídeo sem título")
        .to_string();
    let uploader = info
        .get("uploader")
        .or_else(|| info.get("channel"))
        .or_else(|| info.get("creator"))
        .and_then(Value::as_str)
        .unwrap_or(&platform.name)
        .to_string();
    let desc: String = info
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .take(260)
        .collect();

    Ok(MediaAnalysis {
        url: info
            .get("webpage_url")
            .and_then(Value::as_str)
            .map(String::from)
            .unwrap_or(url),
        platform,
        is_playlist: false,
        is_carousel: false,
        has_playlist_param,
        id: info.get("id").and_then(Value::as_str).map(String::from),
        title,
        uploader,
        thumbnail: pick_best_thumbnail(&info),
        duration: info.get("duration").and_then(Value::as_f64).filter(|&d| d > 0.0),
        view_count: info.get("view_count").and_then(Value::as_u64),
        like_count: info.get("like_count").and_then(Value::as_u64),
        upload_date: info.get("upload_date").and_then(Value::as_str).map(String::from),
        description: desc,
        entry_count: 1,
        entries: vec![],
        orientation: summary.orientation,
        watermark_free_available: summary.watermark_free_available,
        resolutions: summary.resolutions,
        audio_estimate_bytes: summary.audio_estimate_bytes,
        subtitles_available: summary.subtitles_available,
        has_portuguese_subs: summary.has_portuguese_subs,
        has_english_subs: summary.has_english_subs,
        warning,
    })
}

fn normalize_timecode(val: &str) -> Option<String> {
    let s = val.trim();
    if s.is_empty() {
        return None;
    }
    if s.chars().all(|c| c.is_ascii_digit() || c == ':' || c == '.') {
        Some(s.to_string())
    } else {
        None
    }
}

pub struct DownloadJobSpec {
    pub url: String,
    pub platform_id: String,
    pub mode: String,
    pub resolution: String,
    pub orientation: String,
    pub audio_format: String,
    pub audio_quality: String,
    pub gif_format: String,
    pub compatibility_mp4: bool,
    pub remove_watermark: bool,
    pub embed_thumbnail: bool,
    pub embed_metadata: bool,
    pub embed_subtitles: bool,
    pub is_playlist: bool,
    pub trim_start: String,
    pub trim_end: String,
    pub output_dir: String,
}

pub fn build_download_args(
    paths: &AppPaths,
    settings: &Settings,
    job: &DownloadJobSpec,
    strategy: &StrategyOpts,
) -> Result<Vec<String>, String> {
    let out_dir = PathBuf::from(&job.output_dir);
    fs::create_dir_all(&out_dir).map_err(|e| format!("Não foi possível criar pasta de destino: {e}"))?;

    let mut args = build_common_args(paths, settings, strategy);

    args.extend([
        "--newline".into(),
        "--progress".into(),
        "--progress-template".into(),
        "download:VELO_PROG|%(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress.fragment_index)s|%(progress.fragment_count)s|%(info.playlist_index)s|%(info.n_entries)s".into(),
        "--progress-template".into(),
        "postprocess:VELO_POST|%(progress.status)s|%(progress.postprocessor)s".into(),
        "--print".into(),
        "after_move:VELO_FILE|%(filepath)s".into(),
        "--windows-filenames".into(),
        "--trim-filenames".into(),
        "140".into(),
        "--concurrent-fragments".into(),
        settings.concurrent_fragments.clamp(1, 8).to_string(),
    ]);

    if job.is_playlist {
        args.push("--yes-playlist".into());
        let tmpl = out_dir
            .join("%(playlist_title,title).80B")
            .join("%(playlist_index)02d - %(title).110B [%(id)s].%(ext)s");
        args.push("-o".into());
        args.push(tmpl.to_string_lossy().to_string());
    } else if job.mode == "gif" {
        args.push("--no-playlist".into());
        let tmpl = out_dir.join("%(title).100B [%(id)s].gifsrc.%(ext)s");
        args.push("-o".into());
        args.push(tmpl.to_string_lossy().to_string());
    } else {
        args.push("--no-playlist".into());
        let suffix = if job.mode == "audio" || job.resolution == "best" || job.resolution.is_empty() {
            String::new()
        } else {
            format!(" ({}p)", job.resolution)
        };
        let tmpl = out_dir.join(format!("%(title).110B{suffix} [%(id)s].%(ext)s"));
        args.push("-o".into());
        args.push(tmpl.to_string_lossy().to_string());
    }

    let start_tc = normalize_timecode(&job.trim_start);
    let end_tc = normalize_timecode(&job.trim_end);
    if start_tc.is_some() || end_tc.is_some() {
        let s = start_tc.unwrap_or_else(|| "00:00:00".into());
        let e = end_tc.unwrap_or_else(|| "inf".into());
        args.push("--download-sections".into());
        args.push(format!("*{s}-{e}"));
        args.push("--force-keyframes-at-cuts".into());
    }

    let embed_thumb = !strategy.skip_postprocess_extras && job.embed_thumbnail;

    if job.mode == "audio" {
        let afmt = if job.audio_format.is_empty() {
            "mp3"
        } else {
            job.audio_format.as_str()
        };
        let aqual = if job.audio_quality.is_empty() {
            "320"
        } else {
            job.audio_quality.as_str()
        };

        args.extend([
            "-f".into(),
            "bestaudio/best".into(),
            "-x".into(),
            "--audio-format".into(),
            afmt.into(),
            "--audio-quality".into(),
            if afmt == "mp3" || afmt == "m4a" {
                format!("{aqual}K")
            } else {
                "0".into()
            },
        ]);

        if job.embed_metadata {
            args.push("--embed-metadata".into());
        }
        if embed_thumb && afmt != "wav" {
            args.extend([
                "--embed-thumbnail".into(),
                "--convert-thumbnails".into(),
                "jpg".into(),
            ]);
        }
    } else if job.mode == "gif" {
        let is_tiktok = job.platform_id == "tiktok";
        let wm_filter = if is_tiktok && job.remove_watermark {
            "[format_id!*=watermark][format_note!*=watermarked]"
        } else {
            ""
        };
        if job.gif_format == "sticker_audio" {
            // Para Figurinha com Áudio precisamos de vídeo (<=720p) + áudio original limpo
            let expr = format!(
                "bv*{wm_filter}[height<=720]+ba/b{wm_filter}[height<=720]/bv*{wm_filter}+ba/b{wm_filter}/bv*+ba/b"
            );
            args.extend([
                "-f".into(),
                expr,
                "-S".into(),
                "res:720,ext:mp4:m4a".into(),
                "--merge-output-format".into(),
                "mp4".into(),
            ]);
        } else {
            // Para GIF/WebP sem som não precisamos de áudio nem 4K: baixar até 720p é super rápido
            let expr = format!(
                "bv*{wm_filter}[height<=720]/b{wm_filter}[height<=720]/bv*{wm_filter}/b{wm_filter}/bv*/b"
            );
            args.extend(["-f".into(), expr, "-S".into(), "res:720,ext:mp4".into()]);
        }
    } else {
        let res_num = job.resolution.parse::<u32>().ok().filter(|&n| n > 0);
        let is_tiktok = job.platform_id == "tiktok";
        let is_vertical = job.orientation == "vertical";

        if strategy.fallback_format {
            args.push("-f".into());
            if is_tiktok && job.remove_watermark {
                args.push("bv*[format_id!*=watermark]+ba/b[format_id!*=watermark]/bv*+ba/b".into());
            } else {
                args.push("bv*+ba/b".into());
            }
            args.extend(["--merge-output-format".into(), "mp4".into()]);
        } else {
            let dim_prop = if is_vertical { "width" } else { "height" };
            let wm_filter = if is_tiktok && job.remove_watermark {
                "[format_id!*=watermark][format_note!*=watermarked]"
            } else {
                ""
            };

            if let Some(r) = res_num {
                let expr = format!(
                    "bv*{wm_filter}[{dim_prop}<={r}]+ba/b{wm_filter}[{dim_prop}<={r}]/bv*{wm_filter}+ba/b{wm_filter}/bv*+ba/b"
                );
                args.extend(["-f".into(), expr, "-S".into()]);
                if job.compatibility_mp4 {
                    args.push(format!("res:{r},vcodec:h264,acodec:aac,ext:mp4:m4a"));
                } else {
                    args.push(format!("res:{r},fps,ext:mp4:m4a"));
                }
            } else {
                let expr = if wm_filter.is_empty() {
                    "bv*+ba/b".to_string()
                } else {
                    format!("bv*{wm_filter}+ba/b{wm_filter}/bv*+ba/b")
                };
                args.extend(["-f".into(), expr, "-S".into()]);
                if job.compatibility_mp4 {
                    args.push("vcodec:h264,acodec:aac,ext:mp4:m4a".into());
                } else {
                    args.push("res,fps,ext:mp4:m4a".into());
                }
            }

            args.extend(["--merge-output-format".into(), "mp4".into()]);
            if job.compatibility_mp4 {
                args.extend(["--remux-video".into(), "mp4".into()]);
            }
        }

        // Em vídeos MP4 evitamos --embed-thumbnail para não criar faixa extra MJPEG
        if job.embed_metadata {
            args.push("--embed-metadata".into());
        }

        if !strategy.skip_postprocess_extras && job.embed_subtitles {
            args.extend([
                "--write-subs".into(),
                "--write-auto-subs".into(),
                "--embed-subs".into(),
                "--sub-langs".into(),
                if settings.subtitle_langs.trim().is_empty() {
                    "pt,pt-BR,en".into()
                } else {
                    settings.subtitle_langs.clone()
                },
            ]);
        }
    }

    args.push(job.url.clone());
    Ok(args)
}
