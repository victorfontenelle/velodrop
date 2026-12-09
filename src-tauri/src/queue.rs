use crate::config::{load_settings, write_json_atomic, AppPaths, Settings};
use crate::engine::{
    build_download_args, detect_platform, normalize_url, DownloadJobSpec, PlatformMeta,
    StrategyOpts, CREATE_NO_WINDOW,
};
use crate::errors::{classify_error, ClassifiedError};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::broadcast;
use uuid::Uuid;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone)]
pub struct SseEventMsg {
    pub event: String,
    pub data: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadJob {
    pub id: String,
    pub url: String,
    pub platform: PlatformMeta,
    pub title: String,
    pub uploader: String,
    pub thumbnail: Option<String>,
    pub duration: Option<f64>,
    pub mode: String,
    pub resolution: String,
    pub orientation: String,
    pub audio_format: String,
    pub audio_quality: String,
    #[serde(default = "default_gif_format")]
    pub gif_format: String,
    #[serde(default = "default_gif_fps")]
    pub gif_fps: u32,
    #[serde(default = "default_gif_width")]
    pub gif_width: u32,
    pub compatibility_mp4: bool,
    pub remove_watermark: bool,
    pub embed_thumbnail: bool,
    pub embed_metadata: bool,
    pub embed_subtitles: bool,
    pub is_playlist: bool,
    pub trim_start: String,
    pub trim_end: String,
    pub output_dir: String,

    pub status: String,
    pub stage: String,
    pub progress: f64,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub speed: f64,
    pub eta: Option<u64>,
    pub playlist_index: Option<u64>,
    pub playlist_total: Option<u64>,
    pub file_path: Option<String>,
    pub file_size: Option<u64>,
    pub error: Option<ClassifiedError>,
    pub attempt: u8,
    pub created_at: u64,
    pub completed_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    pub id: String,
    pub url: String,
    pub platform: PlatformMeta,
    pub title: String,
    pub uploader: String,
    pub thumbnail: Option<String>,
    pub duration: Option<f64>,
    pub mode: String,
    pub resolution: String,
    pub audio_format: String,
    pub audio_quality: String,
    #[serde(default)]
    pub gif_format: Option<String>,
    pub file_path: Option<String>,
    pub file_name: String,
    pub file_size: Option<u64>,
    pub output_dir: String,
    pub completed_at: u64,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueRequest {
    pub url: Option<String>,
    pub urls: Option<Vec<String>>,
    pub platform: Option<PlatformMeta>,
    pub title: Option<String>,
    pub uploader: Option<String>,
    pub thumbnail: Option<String>,
    pub duration: Option<f64>,
    pub mode: Option<String>,
    pub resolution: Option<String>,
    pub orientation: Option<String>,
    pub audio_format: Option<String>,
    pub audio_quality: Option<String>,
    pub gif_format: Option<String>,
    pub gif_fps: Option<u32>,
    pub gif_width: Option<u32>,
    pub compatibility_mp4: Option<bool>,
    pub remove_watermark: Option<bool>,
    pub embed_thumbnail: Option<bool>,
    pub embed_metadata: Option<bool>,
    pub embed_subtitles: Option<bool>,
    pub is_playlist: Option<bool>,
    pub trim_start: Option<String>,
    pub trim_end: Option<String>,
    pub output_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueSnapshot {
    pub jobs: Vec<DownloadJob>,
    pub history: Vec<HistoryItem>,
}

struct QueueInner {
    jobs: HashMap<String, DownloadJob>,
    active_pids: HashMap<String, u32>,
    running_ids: HashMap<String, ()>,
    history: Vec<HistoryItem>,
}

pub struct DownloadQueue {
    paths: AppPaths,
    inner: Mutex<QueueInner>,
    tx: broadcast::Sender<SseEventMsg>,
}

impl DownloadQueue {
    pub fn new(paths: AppPaths) -> Arc<Self> {
        let history = load_history(&paths);
        let (tx, _) = broadcast::channel(256);
        Arc::new(Self {
            paths,
            inner: Mutex::new(QueueInner {
                jobs: HashMap::new(),
                active_pids: HashMap::new(),
                running_ids: HashMap::new(),
                history,
            }),
            tx,
        })
    }

    pub fn subscribe(&self) -> broadcast::Receiver<SseEventMsg> {
        self.tx.subscribe()
    }

    pub fn broadcast<T: Serialize>(&self, event: &str, payload: &T) {
        if let Ok(data) = serde_json::to_string(payload) {
            let _ = self.tx.send(SseEventMsg {
                event: event.to_string(),
                data,
            });
        }
    }

    pub fn snapshot(&self) -> QueueSnapshot {
        let guard = self.inner.lock().unwrap();
        let mut jobs: Vec<DownloadJob> = guard.jobs.values().cloned().collect();
        jobs.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        QueueSnapshot {
            jobs,
            history: guard.history.clone(),
        }
    }

    pub fn enqueue(self: &Arc<Self>, req: EnqueueRequest) -> Result<DownloadJob, String> {
        let settings = load_settings(&self.paths);
        let raw_url = req.url.as_deref().unwrap_or("");
        let url = normalize_url(raw_url)?;
        let platform = req.platform.unwrap_or_else(|| detect_platform(&url));
        let id = Uuid::new_v4().to_string()[..12].to_string();

        let job = DownloadJob {
            id: id.clone(),
            url: url.clone(),
            title: req.title.filter(|s| !s.is_empty()).unwrap_or_else(|| url.clone()),
            uploader: req
                .uploader
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| platform.name.clone()),
            platform,
            thumbnail: req.thumbnail,
            duration: req.duration,
            mode: match req.mode.as_deref() {
                Some("audio") => "audio".into(),
                Some("gif") => "gif".into(),
                _ => "video".into(),
            },
            resolution: req
                .resolution
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| settings.default_resolution.clone()),
            orientation: req
                .orientation
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "landscape".into()),
            audio_format: req
                .audio_format
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| settings.audio_format.clone()),
            audio_quality: req
                .audio_quality
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| settings.audio_quality.clone()),
            gif_format: match req.gif_format.as_deref() {
                Some("webp") => "webp".into(),
                Some("sticker_audio") => "sticker_audio".into(),
                _ => "gif".into(),
            },
            gif_fps: req.gif_fps.unwrap_or(15).clamp(6, 24),
            gif_width: req.gif_width.unwrap_or(480).clamp(240, 720),
            compatibility_mp4: req.compatibility_mp4.unwrap_or(settings.compatibility_mp4),
            remove_watermark: req.remove_watermark.unwrap_or(settings.remove_watermark),
            embed_thumbnail: req.embed_thumbnail.unwrap_or(settings.embed_thumbnail),
            embed_metadata: req.embed_metadata.unwrap_or(settings.embed_metadata),
            embed_subtitles: req.embed_subtitles.unwrap_or(settings.embed_subtitles),
            is_playlist: req.is_playlist.unwrap_or(false),
            trim_start: req.trim_start.unwrap_or_default(),
            trim_end: req.trim_end.unwrap_or_default(),
            output_dir: req
                .output_dir
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| settings.download_dir.clone()),

            status: "queued".into(),
            stage: "Na fila...".into(),
            progress: 0.0,
            downloaded_bytes: 0,
            total_bytes: 0,
            speed: 0.0,
            eta: None,
            playlist_index: None,
            playlist_total: None,
            file_path: None,
            file_size: None,
            error: None,
            attempt: 1,
            created_at: now_ms(),
            completed_at: None,
        };

        {
            let mut guard = self.inner.lock().unwrap();
            guard.jobs.insert(id, job.clone());
        }

        self.broadcast("job:update", &job);
        self.process_next();
        Ok(job)
    }

    pub fn cancel(self: &Arc<Self>, job_id: &str) -> bool {
        let (updated_job, pid_opt) = {
            let mut guard = self.inner.lock().unwrap();
            let Some(job) = guard.jobs.get_mut(job_id) else {
                return false;
            };
            job.status = "cancelled".into();
            job.stage = "Cancelado pelo usuário".into();
            job.speed = 0.0;
            job.eta = None;
            let cloned = job.clone();
            let pid = guard.active_pids.remove(job_id);
            guard.running_ids.remove(job_id);
            (cloned, pid)
        };

        if let Some(pid) = pid_opt {
            kill_process_tree(pid);
        }

        self.broadcast("job:update", &updated_job);
        self.process_next();
        true
    }

    pub fn cancel_all(self: &Arc<Self>) {
        let pids: Vec<u32> = {
            let mut guard = self.inner.lock().unwrap();
            let p: Vec<u32> = guard.active_pids.values().copied().collect();
            guard.active_pids.clear();
            guard.running_ids.clear();
            p
        };
        for pid in pids {
            kill_process_tree(pid);
        }
    }

    pub fn retry(self: &Arc<Self>, job_id: &str) -> Option<DownloadJob> {
        let existing_job = {
            let mut guard = self.inner.lock().unwrap();
            if let Some(job) = guard.jobs.get_mut(job_id) {
                job.status = "queued".into();
                job.stage = "Recolocado na fila...".into();
                job.progress = 0.0;
                job.downloaded_bytes = 0;
                job.speed = 0.0;
                job.eta = None;
                job.error = None;
                job.attempt = 1;
                job.completed_at = None;
                Some(job.clone())
            } else {
                None
            }
        };

        if let Some(job) = existing_job {
            self.broadcast("job:update", &job);
            self.process_next();
            return Some(job);
        }

        let hist_opt = {
            let guard = self.inner.lock().unwrap();
            guard.history.iter().find(|h| h.id == job_id).cloned()
        };

        if let Some(h) = hist_opt {
            return self
                .enqueue(EnqueueRequest {
                    url: Some(h.url),
                    platform: Some(h.platform),
                    title: Some(h.title),
                    uploader: Some(h.uploader),
                    thumbnail: h.thumbnail,
                    duration: h.duration,
                    mode: Some(h.mode),
                    resolution: Some(h.resolution),
                    audio_format: Some(h.audio_format),
                    audio_quality: Some(h.audio_quality),
                    output_dir: Some(h.output_dir),
                    ..Default::default()
                })
                .ok();
        }
        None
    }

    pub fn remove_job(self: &Arc<Self>, job_id: &str) -> bool {
        let _ = self.cancel(job_id);
        let removed = {
            let mut guard = self.inner.lock().unwrap();
            guard.jobs.remove(job_id).is_some()
        };
        if removed {
            self.broadcast("job:remove", &json!({ "id": job_id }));
        }
        removed
    }

    pub fn clear_finished(&self) {
        {
            let mut guard = self.inner.lock().unwrap();
            guard
                .jobs
                .retain(|_, j| !matches!(j.status.as_str(), "completed" | "error" | "cancelled"));
        }
        self.broadcast("queue:sync", &self.snapshot());
    }

    pub fn remove_history_item(&self, id: &str) {
        let hist = {
            let mut guard = self.inner.lock().unwrap();
            guard.history.retain(|h| h.id != id);
            save_history(&self.paths, &guard.history);
            guard.history.clone()
        };
        self.broadcast("history:update", &hist);
    }

    pub fn clear_history(&self) {
        let hist = {
            let mut guard = self.inner.lock().unwrap();
            guard.history.clear();
            save_history(&self.paths, &guard.history);
            guard.history.clone()
        };
        self.broadcast("history:update", &hist);
    }

    pub fn recorded_file_paths(&self) -> Vec<String> {
        let guard = self.inner.lock().unwrap();
        let mut out = Vec::new();
        for j in guard.jobs.values() {
            if let Some(p) = &j.file_path {
                out.push(p.clone());
            }
        }
        for h in &guard.history {
            if let Some(p) = &h.file_path {
                out.push(p.clone());
            }
        }
        out
    }

    fn process_next(self: &Arc<Self>) {
        let settings = load_settings(&self.paths);
        let max_concurrent = settings.concurrent_downloads.clamp(1, 4);

        let to_start: Vec<String> = {
            let mut guard = self.inner.lock().unwrap();
            let mut list = Vec::new();
            while guard.running_ids.len() < max_concurrent {
                let next_id = guard
                    .jobs
                    .values()
                    .filter(|j| j.status == "queued")
                    .min_by_key(|j| j.created_at)
                    .map(|j| j.id.clone());

                let Some(id) = next_id else {
                    break;
                };
                if let Some(j) = guard.jobs.get_mut(&id) {
                    j.status = "downloading".into();
                    j.stage = "Iniciando conexão...".into();
                }
                guard.running_ids.insert(id.clone(), ());
                list.push(id);
            }
            list
        };

        for id in to_start {
            let queue = Arc::clone(self);
            tokio::spawn(async move {
                queue.run_job_loop(id).await;
            });
        }
    }

    async fn run_job_loop(self: &Arc<Self>, job_id: String) {
        let mut strategy = StrategyOpts::default();

        loop {
            let settings = load_settings(&self.paths);
            let job_snapshot = {
                let mut guard = self.inner.lock().unwrap();
                let Some(job) = guard.jobs.get_mut(&job_id) else {
                    guard.running_ids.remove(&job_id);
                    return;
                };
                if job.status == "cancelled" {
                    guard.running_ids.remove(&job_id);
                    return;
                }
                job.status = "downloading".into();
                job.error = None;
                if job.attempt == 1 {
                    job.stage = "Iniciando conexão...".into();
                }
                job.clone()
            };

            self.broadcast("job:update", &job_snapshot);

            let exec_res = self.execute_ytdlp(&job_snapshot, &settings, &strategy).await;

            // Se cancelado enquanto rodava, encerramos sem sobrescrever status
            let is_cancelled = {
                let guard = self.inner.lock().unwrap();
                guard
                    .jobs
                    .get(&job_id)
                    .map(|j| j.status == "cancelled")
                    .unwrap_or(true)
            };
            if is_cancelled {
                let mut guard = self.inner.lock().unwrap();
                guard.running_ids.remove(&job_id);
                guard.active_pids.remove(&job_id);
                drop(guard);
                self.process_next();
                return;
            }

            match exec_res {
                Ok(mut final_path_opt) => {
                    // Se o modo for GIF (WhatsApp) ou Figurinha Animada (.WEBP),
                    // converte o trecho baixado com FFmpeg 2-pass palettegen/paletteuse (ou libwebp)
                    if job_snapshot.mode == "gif" {
                        if let Some(ref src_fp) = final_path_opt {
                            match self
                                .convert_to_whatsapp_gif(&job_id, &job_snapshot, src_fp)
                                .await
                            {
                                Ok(gif_path) => {
                                    final_path_opt = Some(gif_path);
                                }
                                Err(err_msg) => {
                                    let _ = fs::remove_file(src_fp);
                                    let classified = classify_error(&err_msg, &job_snapshot.platform.id);
                                    let failed = {
                                        let mut guard = self.inner.lock().unwrap();
                                        guard.running_ids.remove(&job_id);
                                        guard.active_pids.remove(&job_id);
                                        if let Some(job) = guard.jobs.get_mut(&job_id) {
                                            job.status = "error".into();
                                            job.speed = 0.0;
                                            job.eta = None;
                                            job.stage = classified.title.clone();
                                            job.error = Some(classified);
                                            Some(job.clone())
                                        } else {
                                            None
                                        }
                                    };
                                    if let Some(j) = failed {
                                        self.broadcast("job:update", &j);
                                    }
                                    self.process_next();
                                    return;
                                }
                            }
                        }

                        let cancelled_during_gif = {
                            let guard = self.inner.lock().unwrap();
                            guard
                                .jobs
                                .get(&job_id)
                                .map(|j| j.status == "cancelled")
                                .unwrap_or(true)
                        };
                        if cancelled_during_gif {
                            let mut guard = self.inner.lock().unwrap();
                            guard.running_ids.remove(&job_id);
                            guard.active_pids.remove(&job_id);
                            drop(guard);
                            self.process_next();
                            return;
                        }
                    }

                    // Garantia de compatibilidade real (WhatsApp / iPhone / Windows):
                    // Se "Compatibilidade MP4" estiver ativo, verifica os codecs reais com ffprobe.
                    // Se o vídeo veio em VP9/AV1/HEVC/10-bit ou áudio Opus/HE-AAC, converte automaticamente
                    // para H.264 (yuv420p) + AAC LC + faststart. Se já for H.264 + AAC LC, pula em <30ms.
                    if job_snapshot.mode == "video" && job_snapshot.compatibility_mp4 {
                        if let Some(ref fp) = final_path_opt {
                            if let Some(converted_path) =
                                self.ensure_whatsapp_compatible_mp4(&job_id, fp).await
                            {
                                final_path_opt = Some(converted_path);
                            }
                        }

                        // Checa se usuário cancelou durante a conversão
                        let cancelled_during_conv = {
                            let guard = self.inner.lock().unwrap();
                            guard
                                .jobs
                                .get(&job_id)
                                .map(|j| j.status == "cancelled")
                                .unwrap_or(true)
                        };
                        if cancelled_during_conv {
                            let mut guard = self.inner.lock().unwrap();
                            guard.running_ids.remove(&job_id);
                            guard.active_pids.remove(&job_id);
                            drop(guard);
                            self.process_next();
                            return;
                        }
                    }

                    let (completed_job, new_history) = {
                        let mut guard = self.inner.lock().unwrap();
                        guard.running_ids.remove(&job_id);
                        guard.active_pids.remove(&job_id);
                        let Some(job) = guard.jobs.get_mut(&job_id) else {
                            return;
                        };
                        job.status = "completed".into();
                        job.progress = 100.0;
                        job.speed = 0.0;
                        job.eta = Some(0);
                        job.stage = "Concluído".into();
                        job.completed_at = Some(now_ms());

                        if let Some(ref fp) = final_path_opt {
                            job.file_path = Some(fp.clone());
                            if let Ok(meta) = fs::metadata(fp) {
                                job.file_size = Some(meta.len());
                            }
                        } else {
                            job.file_path = Some(job.output_dir.clone());
                        }

                        let done = job.clone();
                        let file_name = done
                            .file_path
                            .as_deref()
                            .and_then(|p| Path::new(p).file_name())
                            .map(|n| n.to_string_lossy().to_string())
                            .unwrap_or_else(|| done.title.clone());

                        let entry = HistoryItem {
                            id: done.id.clone(),
                            url: done.url.clone(),
                            platform: done.platform.clone(),
                            title: done.title.clone(),
                            uploader: done.uploader.clone(),
                            thumbnail: done.thumbnail.clone(),
                            duration: done.duration,
                            mode: done.mode.clone(),
                            resolution: done.resolution.clone(),
                            audio_format: done.audio_format.clone(),
                            audio_quality: done.audio_quality.clone(),
                            gif_format: (done.mode == "gif").then(|| done.gif_format.clone()),
                            file_path: done.file_path.clone(),
                            file_name,
                            file_size: done.file_size,
                            output_dir: done.output_dir.clone(),
                            completed_at: done.completed_at.unwrap_or_else(now_ms),
                        };

                        guard.history.retain(|h| h.id != entry.id);
                        guard.history.insert(0, entry);
                        guard.history.truncate(200);
                        save_history(&self.paths, &guard.history);
                        (done, guard.history.clone())
                    };

                    self.broadcast("job:update", &completed_job);
                    self.broadcast("history:update", &new_history);
                    self.process_next();
                    return;
                }
                Err(raw_output) => {
                    let classified = classify_error(&raw_output, &job_snapshot.platform.id);

                    let mut next_retry_label: Option<&'static str> = None;
                    if job_snapshot.attempt < 3 {
                        if classified.can_retry_without_browser_cookies && !strategy.skip_cookies {
                            strategy.skip_cookies = true;
                            next_retry_label =
                                Some("Cookies bloqueados pelo Windows — tentando sem cookies...");
                        } else if classified.can_retry_with_fallback_format
                            && !strategy.fallback_format
                        {
                            strategy.fallback_format = true;
                            next_retry_label =
                                Some("Formato exato indisponível — ajustando para melhor formato compatível...");
                        } else if classified.can_retry_with_fallback_client
                            && job_snapshot.platform.id == "youtube"
                            && !strategy.youtube_fallback_client
                        {
                            strategy.youtube_fallback_client = true;
                            next_retry_label = Some("Tentando cliente alternativo do YouTube...");
                        } else if classified.can_retry_without_postprocess_extras
                            && !strategy.skip_postprocess_extras
                        {
                            strategy.skip_postprocess_extras = true;
                            next_retry_label =
                                Some("Retentando sem pós-processamento opcional (capa/legenda)...");
                        }
                    }

                    if let Some(label) = next_retry_label {
                        let updated = {
                            let mut guard = self.inner.lock().unwrap();
                            if let Some(job) = guard.jobs.get_mut(&job_id) {
                                job.attempt += 1;
                                job.progress = 0.0;
                                job.stage = label.into();
                                Some(job.clone())
                            } else {
                                None
                            }
                        };
                        if let Some(j) = updated {
                            self.broadcast("job:update", &j);
                        }
                        continue;
                    }

                    let failed = {
                        let mut guard = self.inner.lock().unwrap();
                        guard.running_ids.remove(&job_id);
                        guard.active_pids.remove(&job_id);
                        if let Some(job) = guard.jobs.get_mut(&job_id) {
                            job.status = "error".into();
                            job.speed = 0.0;
                            job.eta = None;
                            job.stage = classified.title.clone();
                            job.error = Some(classified);
                            Some(job.clone())
                        } else {
                            None
                        }
                    };
                    if let Some(j) = failed {
                        self.broadcast("job:update", &j);
                    }
                    self.process_next();
                    return;
                }
            }
        }
    }

    async fn execute_ytdlp(
        self: &Arc<Self>,
        job: &DownloadJob,
        settings: &Settings,
        strategy: &StrategyOpts,
    ) -> Result<Option<String>, String> {
        let ytdlp = self.paths.ytdlp_path();
        if !ytdlp.exists() {
            return Err("Motor yt-dlp.exe não encontrado.".into());
        }

        let spec = DownloadJobSpec {
            url: job.url.clone(),
            platform_id: job.platform.id.clone(),
            mode: job.mode.clone(),
            resolution: job.resolution.clone(),
            orientation: job.orientation.clone(),
            audio_format: job.audio_format.clone(),
            audio_quality: job.audio_quality.clone(),
            gif_format: job.gif_format.clone(),
            compatibility_mp4: job.compatibility_mp4,
            remove_watermark: job.remove_watermark,
            embed_thumbnail: job.embed_thumbnail,
            embed_metadata: job.embed_metadata,
            embed_subtitles: job.embed_subtitles,
            is_playlist: job.is_playlist,
            trim_start: job.trim_start.clone(),
            trim_end: job.trim_end.clone(),
            output_dir: job.output_dir.clone(),
        };

        let args = build_download_args(&self.paths, settings, &spec, strategy)?;

        let mut cmd = Command::new(&ytdlp);
        cmd.args(&args)
            .env("PYTHONUTF8", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Falha ao iniciar yt-dlp: {e}"))?;

        if let Some(pid) = child.id() {
            let mut guard = self.inner.lock().unwrap();
            guard.active_pids.insert(job.id.clone(), pid);
        }

        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();

        let stderr_task = tokio::spawn(async move {
            let mut reader = BufReader::new(stderr).lines();
            let mut buf = String::new();
            while let Ok(Some(line)) = reader.next_line().await {
                buf.push_str(&line);
                buf.push('\n');
                if buf.len() > 8000 {
                    let keep_from = buf.len() - 6000;
                    if let Some(idx) = buf.char_indices().find(|(i, _)| *i >= keep_from).map(|(i, _)| i) {
                        buf.drain(..idx);
                    }
                }
            }
            buf
        });

        let mut reader = BufReader::new(stdout).lines();
        let mut raw_stdout = String::new();
        let mut final_file: Option<String> = None;
        let mut last_emit = Instant::now();

        while let Ok(Some(line)) = reader.next_line().await {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }

            if let Some(rest) = trimmed.strip_prefix("VELO_PROG|") {
                let parts: Vec<&str> = rest.split('|').collect();
                if parts.len() >= 10 {
                    let status = parts[0];
                    let downloaded = parse_u64(parts[1]);
                    let total = parse_u64(parts[2]).or_else(|| parse_u64(parts[3]));
                    let speed = parse_f64(parts[4]);
                    let eta = parse_u64(parts[5]);
                    let frag_idx = parse_u64(parts[6]);
                    let frag_cnt = parse_u64(parts[7]);
                    let pl_idx = parse_u64(parts[8]);
                    let pl_total = parse_u64(parts[9]);

                    let should_emit = status == "finished" || last_emit.elapsed().as_millis() >= 180;
                    let updated = {
                        let mut guard = self.inner.lock().unwrap();
                        if let Some(j) = guard.jobs.get_mut(&job.id) {
                            if j.status == "cancelled" {
                                None
                            } else {
                                if let (Some(pi), Some(pt)) = (pl_idx, pl_total) {
                                    j.playlist_index = Some(pi);
                                    j.playlist_total = Some(pt);
                                }
                                if status == "downloading" {
                                    j.status = "downloading".into();
                                    if let Some(d) = downloaded {
                                        j.downloaded_bytes = d;
                                    }
                                    if let Some(t) = total.filter(|&v| v > 0) {
                                        j.total_bytes = t;
                                        let pct = ((j.downloaded_bytes as f64 / t as f64) * 1000.0)
                                            .round()
                                            / 10.0;
                                        j.progress = pct.clamp(0.0, 99.0);
                                    } else if let (Some(fi), Some(fc)) =
                                        (frag_idx, frag_cnt.filter(|&v| v > 0))
                                    {
                                        let pct = ((fi as f64 / fc as f64) * 1000.0).round() / 10.0;
                                        j.progress = pct.clamp(0.0, 99.0);
                                    }
                                    if let Some(sp) = speed {
                                        j.speed = sp;
                                    }
                                    if eta.is_some() {
                                        j.eta = eta;
                                    }
                                    let pl_prefix = match (j.playlist_index, j.playlist_total) {
                                        (Some(i), Some(t)) => format!("[{i}/{t}] "),
                                        _ => String::new(),
                                    };
                                    j.stage = format!(
                                        "{pl_prefix}{}",
                                        if j.mode == "audio" {
                                            "Baixando áudio..."
                                        } else if j.mode == "gif" {
                                            "Baixando trecho para GIF..."
                                        } else {
                                            "Baixando vídeo..."
                                        }
                                    );
                                } else if status == "finished" {
                                    j.status = "processing".into();
                                    j.progress = j.progress.max(99.0);
                                    j.speed = 0.0;
                                    j.eta = Some(0);
                                    j.stage = if j.mode == "audio" {
                                        format!("Convertendo para {}...", j.audio_format.to_uppercase())
                                    } else if j.mode == "gif" {
                                        "Preparando geração do GIF (FFmpeg)...".into()
                                    } else {
                                        "Mesclando vídeo e áudio (FFmpeg)...".into()
                                    };
                                }
                                should_emit.then(|| j.clone())
                            }
                        } else {
                            None
                        }
                    };
                    if let Some(j) = updated {
                        last_emit = Instant::now();
                        self.broadcast("job:update", &j);
                    }
                }
                continue;
            }

            if let Some(rest) = trimmed.strip_prefix("VELO_POST|") {
                let parts: Vec<&str> = rest.split('|').collect();
                let pp_name = parts.get(1).copied().unwrap_or("");
                let updated = {
                    let mut guard = self.inner.lock().unwrap();
                    if let Some(j) = guard.jobs.get_mut(&job.id) {
                        if j.status != "cancelled" {
                            j.status = "processing".into();
                            j.progress = 99.0;
                            j.speed = 0.0;
                            j.stage = translate_postprocessor(pp_name, &j.audio_format);
                            Some(j.clone())
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                };
                if let Some(j) = updated {
                    self.broadcast("job:update", &j);
                }
                continue;
            }

            if let Some(path_str) = trimmed.strip_prefix("VELO_FILE|") {
                let cleaned = path_str.trim();
                if !cleaned.is_empty() && cleaned != "NA" {
                    final_file = Some(cleaned.to_string());
                }
                continue;
            }

            raw_stdout.push_str(trimmed);
            raw_stdout.push('\n');
        }

        let status = child.wait().await.map_err(|e| e.to_string())?;
        let stderr_str = stderr_task.await.unwrap_or_default();

        {
            let mut guard = self.inner.lock().unwrap();
            guard.active_pids.remove(&job.id);
        }

        if status.success() {
            Ok(final_file)
        } else {
            let combined = format!("{stderr_str}\n{raw_stdout}");
            if combined.trim().is_empty() {
                Err(format!("yt-dlp encerrou com código {:?}", status.code()))
            } else {
                Err(combined)
            }
        }
    }

    /// Inspeciona os streams reais com ffprobe e, se necessário (VP9/AV1/HEVC/10-bit/Opus/HE-AAC),
    /// converte automaticamente para MP4 H.264 (yuv420p) + AAC LC + faststart compatível com WhatsApp.
    async fn ensure_whatsapp_compatible_mp4(
        self: &Arc<Self>,
        job_id: &str,
        file_path: &str,
    ) -> Option<String> {
        let src = Path::new(file_path);
        if !src.exists() || !src.is_file() {
            return None;
        }
        let ffprobe = self.paths.ffprobe_path();
        let ffmpeg = self.paths.ffmpeg_path();
        if !ffprobe.exists() || !ffmpeg.exists() {
            return None;
        }

        // 1. Inspeciona streams reais com ffprobe (< 30ms)
        let mut probe_cmd = Command::new(&ffprobe);
        probe_cmd.args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,codec_name,profile,pix_fmt,width,height",
            "-of",
            "json",
            file_path,
        ]);
        #[cfg(windows)]
        probe_cmd.creation_flags(CREATE_NO_WINDOW);

        let probe_out = probe_cmd.output().await.ok()?;
        if !probe_out.status.success() {
            return None;
        }

        let parsed: serde_json::Value = serde_json::from_slice(&probe_out.stdout).ok()?;
        let streams = parsed.get("streams")?.as_array()?;

        let video_stream = streams
            .iter()
            .find(|s| s.get("codec_type").and_then(|v| v.as_str()) == Some("video"));
        let audio_stream = streams
            .iter()
            .find(|s| s.get("codec_type").and_then(|v| v.as_str()) == Some("audio"));

        let Some(vs) = video_stream else {
            return None;
        };

        let vcodec = vs
            .get("codec_name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();
        let pix_fmt = vs
            .get("pix_fmt")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();
        let width = vs.get("width").and_then(|v| v.as_u64()).unwrap_or(0);
        let height = vs.get("height").and_then(|v| v.as_u64()).unwrap_or(0);

        let video_ok = vcodec == "h264" && pix_fmt == "yuv420p";

        let audio_ok = match audio_stream {
            None => true,
            Some(as_) => {
                let acodec = as_
                    .get("codec_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                let aprofile = as_
                    .get("profile")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                acodec == "aac" && (aprofile == "lc" || aprofile.is_empty())
            }
        };

        let is_mp4 = src
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("mp4"))
            .unwrap_or(false);

        if video_ok && audio_ok && is_mp4 {
            return None;
        }

        // 2. Avisa a interface em tempo real que está convertendo para compatibilidade WhatsApp
        let stage_msg = if !video_ok {
            format!(
                "Convertendo vídeo ({}) para H.264/AAC (compatível com WhatsApp)...",
                vcodec.to_uppercase()
            )
        } else {
            "Ajustando áudio para AAC LC (compatível com WhatsApp)...".into()
        };

        let updated = {
            let mut guard = self.inner.lock().unwrap();
            if let Some(j) = guard.jobs.get_mut(job_id) {
                if j.status != "cancelled" {
                    j.status = "processing".into();
                    j.progress = 99.0;
                    j.speed = 0.0;
                    j.stage = stage_msg;
                    Some(j.clone())
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some(j) = updated {
            self.broadcast("job:update", &j);
        }

        let target_mp4 = src.with_extension("mp4");
        let tmp_mp4 = src.with_extension("whatsapp.tmp.mp4");

        let mut args: Vec<String> = vec![
            "-y".into(),
            "-i".into(),
            file_path.to_string(),
            "-map".into(),
            "0:v:0".into(),
            "-map".into(),
            "0:a:0?".into(),
        ];

        if video_ok {
            args.extend(["-c:v".into(), "copy".into()]);
        } else {
            if width % 2 == 1 || height % 2 == 1 {
                args.extend([
                    "-vf".into(),
                    "scale=trunc(iw/2)*2:trunc(ih/2)*2".into(),
                ]);
            }
            args.extend([
                "-c:v".into(),
                "libx264".into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
                "-profile:v".into(),
                "high".into(),
                "-level".into(),
                "4.1".into(),
                "-crf".into(),
                "20".into(),
                "-preset".into(),
                "veryfast".into(),
            ]);
        }

        if audio_ok {
            args.extend(["-c:a".into(), "copy".into()]);
        } else {
            args.extend([
                "-c:a".into(),
                "aac".into(),
                "-b:a".into(),
                "192k".into(),
                "-ac".into(),
                "2".into(),
            ]);
        }

        args.extend([
            "-movflags".into(),
            "+faststart".into(),
            tmp_mp4.to_string_lossy().to_string(),
        ]);

        let mut ff_cmd = Command::new(&ffmpeg);
        ff_cmd
            .args(&args)
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        ff_cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = ff_cmd.spawn().ok()?;
        if let Some(pid) = child.id() {
            let mut guard = self.inner.lock().unwrap();
            guard.active_pids.insert(job_id.to_string(), pid);
        }

        let status = child.wait().await.ok()?;
        {
            let mut guard = self.inner.lock().unwrap();
            guard.active_pids.remove(job_id);
        }

        if !status.success() || !tmp_mp4.exists() {
            let _ = fs::remove_file(&tmp_mp4);
            return None;
        }

        // Substituição atômica pelo MP4 100% compatível
        if target_mp4 == src {
            let bak = src.with_extension("orig.bak");
            let _ = fs::remove_file(&bak);
            if fs::rename(src, &bak).is_ok() {
                if fs::rename(&tmp_mp4, &target_mp4).is_ok() {
                    let _ = fs::remove_file(&bak);
                    return Some(target_mp4.to_string_lossy().to_string());
                } else {
                    let _ = fs::rename(&bak, src);
                    let _ = fs::remove_file(&tmp_mp4);
                    return None;
                }
            }
            let _ = fs::remove_file(&tmp_mp4);
            None
        } else {
            let _ = fs::remove_file(&target_mp4);
            if fs::rename(&tmp_mp4, &target_mp4).is_ok() {
                let _ = fs::remove_file(src);
                Some(target_mp4.to_string_lossy().to_string())
            } else {
                let _ = fs::remove_file(&tmp_mp4);
                None
            }
        }
    }

    /// Converte o trecho baixado em GIF animado otimizado em 2 passagens (palettegen + paletteuse)
    /// ou Figurinha Animada (.webp) pronta para o WhatsApp.
    async fn convert_to_whatsapp_gif(
        self: &Arc<Self>,
        job_id: &str,
        job: &DownloadJob,
        src_path: &str,
    ) -> Result<String, String> {
        let src = Path::new(src_path);
        if !src.exists() || !src.is_file() {
            return Err("Arquivo de vídeo temporário para GIF não encontrado.".into());
        }
        let ffmpeg = self.paths.ffmpeg_path();
        if !ffmpeg.exists() {
            return Err("FFmpeg não encontrado para gerar o GIF.".into());
        }

        let is_webp = job.gif_format == "webp";
        let is_audio_sticker = job.gif_format == "sticker_audio";
        let fps = job.gif_fps.clamp(6, 24);
        let width = job.gif_width.clamp(240, 720);

        let update_stage = |msg: String| {
            let updated = {
                let mut guard = self.inner.lock().unwrap();
                if let Some(j) = guard.jobs.get_mut(job_id) {
                    if j.status != "cancelled" {
                        j.status = "processing".into();
                        j.progress = 99.0;
                        j.speed = 0.0;
                        j.stage = msg;
                        Some(j.clone())
                    } else {
                        None
                    }
                } else {
                    None
                }
            };
            if let Some(j) = updated {
                self.broadcast("job:update", &j);
            }
        };

        update_stage(if is_audio_sticker {
            "Gerando clipe 512px com áudio (H.264 + AAC) para figurinha do WhatsApp...".into()
        } else if is_webp {
            "Gerando figurinha animada (.WEBP) para WhatsApp...".into()
        } else {
            format!("Gerando GIF WhatsApp ({width}px • {fps}fps, paleta otimizada)...")
        });

        // Remove o sufixo temporário .gifsrc do nome final
        let parent = src.parent().unwrap_or_else(|| Path::new(&job.output_dir));
        let stem_raw = src
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "velodrop".into());
        let clean_stem = stem_raw
            .strip_suffix(".gifsrc")
            .unwrap_or(&stem_raw)
            .to_string();

        let final_path = if is_audio_sticker {
            parent.join(format!("{clean_stem} (Figurinha Audio).mp4"))
        } else if is_webp {
            parent.join(format!("{clean_stem} (Sticker).webp"))
        } else {
            parent.join(format!("{clean_stem} (GIF).gif"))
        };

        let run_ff = |args: Vec<String>| {
            let ffmpeg = ffmpeg.clone();
            let queue = Arc::clone(self);
            let job_id = job_id.to_string();
            async move {
                let mut cmd = Command::new(&ffmpeg);
                cmd.args(&args)
                    .stdout(Stdio::null())
                    .stderr(Stdio::piped());
                #[cfg(windows)]
                cmd.creation_flags(CREATE_NO_WINDOW);

                let child = cmd
                    .spawn()
                    .map_err(|e| format!("Falha ao iniciar FFmpeg: {e}"))?;
                if let Some(pid) = child.id() {
                    let mut guard = queue.inner.lock().unwrap();
                    guard.active_pids.insert(job_id.clone(), pid);
                }
                let out = child
                    .wait_with_output()
                    .await
                    .map_err(|e| format!("Erro durante conversão FFmpeg: {e}"))?;
                {
                    let mut guard = queue.inner.lock().unwrap();
                    guard.active_pids.remove(&job_id);
                }
                if !out.status.success() {
                    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    return Err(format!("FFmpeg falhou ao gerar GIF: {stderr}"));
                }
                Ok::<(), String>(())
            }
        };

        if is_audio_sticker {
            let vf = "fps=24,scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos,scale=trunc(iw/2)*2:trunc(ih/2)*2";
            let args = vec![
                "-y".into(),
                "-i".into(),
                src_path.to_string(),
                "-map".into(),
                "0:v:0".into(),
                "-map".into(),
                "0:a:0?".into(),
                "-vf".into(),
                vf.into(),
                "-c:v".into(),
                "libx264".into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
                "-profile:v".into(),
                "high".into(),
                "-level".into(),
                "4.0".into(),
                "-crf".into(),
                "22".into(),
                "-preset".into(),
                "veryfast".into(),
                "-c:a".into(),
                "aac".into(),
                "-b:a".into(),
                "128k".into(),
                "-ac".into(),
                "2".into(),
                "-movflags".into(),
                "+faststart".into(),
                final_path.to_string_lossy().to_string(),
            ];
            run_ff(args).await?;
        } else if is_webp {
            let webp_fps = fps.min(15);
            let vf = format!(
                "fps={webp_fps},scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos"
            );
            let args = vec![
                "-y".into(),
                "-i".into(),
                src_path.to_string(),
                "-an".into(),
                "-vf".into(),
                vf,
                "-c:v".into(),
                "libwebp_anim".into(),
                "-lossless".into(),
                "0".into(),
                "-compression_level".into(),
                "5".into(),
                "-q:v".into(),
                "65".into(),
                "-loop".into(),
                "0".into(),
                "-preset".into(),
                "default".into(),
                final_path.to_string_lossy().to_string(),
            ];
            run_ff(args).await?;
        } else {
            let vf = format!(
                "fps={fps},scale='min({width},iw)':-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=256:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle"
            );
            let args = vec![
                "-y".into(),
                "-i".into(),
                src_path.to_string(),
                "-an".into(),
                "-vf".into(),
                vf,
                "-loop".into(),
                "0".into(),
                final_path.to_string_lossy().to_string(),
            ];
            run_ff(args).await?;

            // Proteção automática de tamanho para WhatsApp (<= 15 MB):
            // Se o trecho for mais longo e passar de 15 MB, reotimiza para 360px / 12fps / 128 cores.
            if let Ok(meta) = fs::metadata(&final_path) {
                if meta.len() > 15 * 1024 * 1024 {
                    update_stage(
                        "GIF passou de 15 MB — comprimindo automaticamente para caber no WhatsApp..."
                            .into(),
                    );
                    let slim_vf = "fps=12,scale='min(360,iw)':-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle";
                    let slim_args = vec![
                        "-y".into(),
                        "-i".into(),
                        src_path.to_string(),
                        "-an".into(),
                        "-vf".into(),
                        slim_vf.into(),
                        "-loop".into(),
                        "0".into(),
                        final_path.to_string_lossy().to_string(),
                    ];
                    let _ = run_ff(slim_args).await;
                }
            }
        }

        let _ = fs::remove_file(src);
        Ok(final_path.to_string_lossy().to_string())
    }
}

fn default_gif_format() -> String {
    "gif".into()
}
fn default_gif_fps() -> u32 {
    15
}
fn default_gif_width() -> u32 {
    480
}

fn kill_process_tree(pid: u32) {
    let mut cmd = std::process::Command::new("taskkill");
    cmd.args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let _ = cmd.spawn();
}

fn parse_u64(val: &str) -> Option<u64> {
    let s = val.trim();
    if s.is_empty() || s == "NA" || s == "None" {
        return None;
    }
    s.parse::<f64>().ok().map(|v| v.max(0.0) as u64)
}

fn parse_f64(val: &str) -> Option<f64> {
    let s = val.trim();
    if s.is_empty() || s == "NA" || s == "None" {
        return None;
    }
    s.parse::<f64>().ok().filter(|v| v.is_finite())
}

fn translate_postprocessor(name: &str, audio_format: &str) -> String {
    let n = name.to_lowercase();
    if n.contains("extractaudio") {
        format!("Convertendo áudio para {}...", audio_format.to_uppercase())
    } else if n.contains("merger") {
        "Unindo vídeo e áudio (FFmpeg)...".into()
    } else if n.contains("remux") {
        "Otimizando container MP4...".into()
    } else if n.contains("embedthumbnail") {
        "Embutindo capa no arquivo...".into()
    } else if n.contains("metadata") {
        "Gravando metadados...".into()
    } else if n.contains("embedsubtitle") {
        "Embutindo legendas...".into()
    } else {
        "Finalizando arquivo com FFmpeg...".into()
    }
}

fn load_history(paths: &AppPaths) -> Vec<HistoryItem> {
    if let Ok(text) = fs::read_to_string(paths.history_path()) {
        if let Ok(parsed) = serde_json::from_str::<Vec<HistoryItem>>(&text) {
            return parsed;
        }
    }
    vec![]
}

fn save_history(paths: &AppPaths, items: &[HistoryItem]) {
    let _ = write_json_atomic(&paths.history_path(), &items);
}
