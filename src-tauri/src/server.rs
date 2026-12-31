use crate::config::{load_settings, save_settings, AppPaths, PartialSettings};
use crate::engine::{analyze_media, detect_platform, normalize_url};
use crate::queue::{DownloadQueue, EnqueueRequest};
use crate::updater::{check_ytdlp_update, get_engine_status, update_ytdlp};
use crate::windows_tools::{open_in_explorer, open_media_file, pick_folder};
use axum::body::Body;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use futures_util::stream::{self, Stream};
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::convert::Infallible;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::net::TcpListener;
use tokio_stream::wrappers::BroadcastStream;
use tokio_util::io::ReaderStream;
use url::Url;

const INDEX_HTML: &str = include_str!("../../public/index.html");
const STYLES_CSS: &str = include_str!("../../public/styles.css");
const APP_JS: &str = include_str!("../../public/app.js");
const FAVICON_SVG: &str = include_str!("../../public/favicon.svg");

struct ThumbCache {
    entries: HashMap<String, (String, Vec<u8>)>,
    order: VecDeque<String>,
}

impl ThumbCache {
    fn new() -> Self {
        Self {
            entries: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    fn get(&self, key: &str) -> Option<(String, Vec<u8>)> {
        self.entries.get(key).cloned()
    }

    fn insert(&mut self, key: String, ct: String, data: Vec<u8>) {
        if self.entries.contains_key(&key) {
            return;
        }
        if self.order.len() >= 60 {
            if let Some(oldest) = self.order.pop_front() {
                self.entries.remove(&oldest);
            }
        }
        self.order.push_back(key.clone());
        self.entries.insert(key, (ct, data));
    }
}

pub type ThemeCallback = Arc<dyn Fn(&str) + Send + Sync>;

#[derive(Clone)]
pub struct AppState {
    pub paths: AppPaths,
    pub queue: Arc<DownloadQueue>,
    thumb_cache: Arc<Mutex<ThumbCache>>,
    http: reqwest::Client,
    on_theme: Option<ThemeCallback>,
}

impl AppState {
    pub fn new(paths: AppPaths, queue: Arc<DownloadQueue>, on_theme: Option<ThemeCallback>) -> Self {
        let http = reqwest::Client::builder()
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .timeout(Duration::from_secs(12))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            paths,
            queue,
            thumb_cache: Arc::new(Mutex::new(ThumbCache::new())),
            http,
            on_theme,
        }
    }
}

pub async fn start_embedded_server(
    paths: AppPaths,
    queue: Arc<DownloadQueue>,
    on_theme: Option<ThemeCallback>,
) -> Result<(String, tokio::task::JoinHandle<()>), String> {
    let state = AppState::new(paths, queue, on_theme);

    let app = Router::new()
        .route("/", get(serve_index))
        .route("/index.html", get(serve_index))
        .route("/styles.css", get(serve_css))
        .route("/app.js", get(serve_js))
        .route("/favicon.svg", get(serve_favicon))
        .route("/api/health", get(api_health))
        .route("/api/events", get(api_events))
        .route("/api/thumb", get(api_thumb))
        .route("/api/media", get(api_media))
        .route("/api/analyze", post(api_analyze))
        .route("/api/downloads", post(api_downloads))
        .route("/api/downloads/clear", post(api_downloads_clear))
        .route("/api/downloads/{id}/cancel", post(api_download_cancel))
        .route("/api/downloads/{id}/retry", post(api_download_retry))
        .route("/api/downloads/{id}", delete(api_download_delete))
        .route("/api/history", delete(api_history_clear))
        .route("/api/history/{id}", delete(api_history_delete))
        .route("/api/settings", get(api_settings_get).put(api_settings_put))
        .route("/api/cookies", post(api_cookies_post).delete(api_cookies_delete))
        .route("/api/pick-folder", post(api_pick_folder))
        .route("/api/open-folder", post(api_open_folder))
        .route("/api/open-file", post(api_open_file))
        .route("/api/engine/status", get(api_engine_status))
        .route("/api/engine/check-update", get(api_engine_check_update))
        .route("/api/engine/update", post(api_engine_update))
        .with_state(state);

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Falha ao abrir porta local: {e}"))?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    let url = format!("http://127.0.0.1:{}", addr.port());

    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    Ok((url, handle))
}

async fn serve_index() -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-cache"),
        ],
        INDEX_HTML,
    )
}

async fn serve_css() -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "text/css; charset=utf-8"),
            (header::CACHE_CONTROL, "no-cache"),
        ],
        STYLES_CSS,
    )
}

async fn serve_js() -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "application/javascript; charset=utf-8"),
            (header::CACHE_CONTROL, "no-cache"),
        ],
        APP_JS,
    )
}

async fn serve_favicon() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "image/svg+xml")], FAVICON_SVG)
}

async fn api_health(State(state): State<AppState>) -> Json<Value> {
    let engine = get_engine_status(&state.paths).await;
    let settings = load_settings(&state.paths);
    let cookies_info = state.paths.cookies_info();
    let queue_state = state.queue.snapshot();
    Json(json!({
        "ok": true,
        "app": "VeloDrop (Rust + Tauri)",
        "version": "1.1.0",
        "engine": engine,
        "settings": settings,
        "cookiesInfo": cookies_info,
        "queue": queue_state
    }))
}

async fn api_events(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let initial_data = serde_json::to_string(&state.queue.snapshot()).unwrap_or_else(|_| "{}".into());
    let initial = stream::once(async move {
        Ok::<Event, Infallible>(Event::default().event("queue:sync").data(initial_data))
    });

    let rx = state.queue.subscribe();
    let updates = BroadcastStream::new(rx).filter_map(|item| async move {
        match item {
            Ok(msg) => Some(Ok::<Event, Infallible>(
                Event::default().event(msg.event).data(msg.data),
            )),
            Err(_) => None,
        }
    });

    Sse::new(initial.chain(updates)).keep_alive(KeepAlive::new().interval(Duration::from_secs(20)))
}

#[derive(Deserialize)]
struct ThumbQuery {
    url: Option<String>,
}

fn is_private_host(host: &str) -> bool {
    let h = host.to_lowercase();
    h == "localhost"
        || h == "::1"
        || h.starts_with("127.")
        || h.starts_with("10.")
        || h.starts_with("192.168.")
        || h.starts_with("169.254.")
        || h.starts_with("172.16.")
        || h.starts_with("172.17.")
        || h.starts_with("172.18.")
        || h.starts_with("172.19.")
        || h.starts_with("172.2")
        || h.starts_with("172.30.")
        || h.starts_with("172.31.")
}

async fn api_thumb(State(state): State<AppState>, Query(q): Query<ThumbQuery>) -> Response {
    let Some(raw) = q.url else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let Ok(parsed) = Url::parse(&raw) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    if (parsed.scheme() != "http" && parsed.scheme() != "https")
        || parsed.host_str().map(is_private_host).unwrap_or(true)
    {
        return StatusCode::FORBIDDEN.into_response();
    }

    if let Some((ct, bytes)) = state.thumb_cache.lock().unwrap().get(&raw) {
        return (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, ct),
                (header::CACHE_CONTROL, "public, max-age=3600".into()),
            ],
            bytes,
        )
            .into_response();
    }

    let Ok(resp) = state
        .http
        .get(&raw)
        .header("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8")
        .send()
        .await
    else {
        return StatusCode::BAD_GATEWAY.into_response();
    };

    if !resp.status().is_success() {
        return StatusCode::BAD_GATEWAY.into_response();
    }

    let ct = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .to_string();
    if !ct.starts_with("image/") {
        return StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response();
    }

    let Ok(bytes) = resp.bytes().await else {
        return StatusCode::BAD_GATEWAY.into_response();
    };
    let vec_bytes = bytes.to_vec();
    if vec_bytes.len() <= 2 * 1024 * 1024 {
        state
            .thumb_cache
            .lock()
            .unwrap()
            .insert(raw, ct.clone(), vec_bytes.clone());
    }

    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, ct),
            (header::CACHE_CONTROL, "public, max-age=3600".into()),
        ],
        vec_bytes,
    )
        .into_response()
}

#[derive(Deserialize)]
struct MediaQuery {
    path: Option<String>,
}

fn is_allowed_media_path(state: &AppState, raw_path: &str) -> bool {
    let Ok(canonical_target) = fs::canonicalize(raw_path) else {
        return false;
    };
    let settings = load_settings(&state.paths);
    if let Ok(canonical_dir) = fs::canonicalize(&settings.download_dir) {
        if canonical_target.starts_with(&canonical_dir) {
            return true;
        }
    }
    for recorded in state.queue.recorded_file_paths() {
        if let Ok(c) = fs::canonicalize(&recorded) {
            if c == canonical_target {
                return true;
            }
        }
    }
    false
}

fn mime_for_path(p: &Path) -> &'static str {
    match p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase()
        .as_str()
    {
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "ogg" => "audio/ogg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        _ => "application/octet-stream",
    }
}

async fn api_media(
    State(state): State<AppState>,
    Query(q): Query<MediaQuery>,
    headers: HeaderMap,
) -> Response {
    let Some(raw_path) = q.path else {
        return (StatusCode::FORBIDDEN, "Acesso negado.").into_response();
    };
    if !is_allowed_media_path(&state, &raw_path) {
        return (StatusCode::FORBIDDEN, "Acesso negado.").into_response();
    }

    let path = PathBuf::from(&raw_path);
    let Ok(meta) = tokio::fs::metadata(&path).await else {
        return (StatusCode::NOT_FOUND, "Arquivo não encontrado.").into_response();
    };
    if !meta.is_file() {
        return (StatusCode::NOT_FOUND, "Arquivo não encontrado.").into_response();
    }

    let file_size = meta.len();
    let content_type = mime_for_path(&path);
    let Ok(mut file) = tokio::fs::File::open(&path).await else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Erro ao abrir arquivo.").into_response();
    };

    if let Some(range_hdr) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        if let Some(spec) = range_hdr.strip_prefix("bytes=") {
            let parts: Vec<&str> = spec.split('-').collect();
            if parts.len() == 2 {
                let start = parts[0].parse::<u64>().unwrap_or(0);
                let end = parts[1]
                    .parse::<u64>()
                    .map(|e| e.min(file_size.saturating_sub(1)))
                    .unwrap_or_else(|_| file_size.saturating_sub(1));

                if start >= file_size || start > end {
                    return Response::builder()
                        .status(StatusCode::RANGE_NOT_SATISFIABLE)
                        .header(header::CONTENT_RANGE, format!("bytes */{file_size}"))
                        .body(Body::empty())
                        .unwrap();
                }

                let chunk_len = end - start + 1;
                if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
                    return StatusCode::INTERNAL_SERVER_ERROR.into_response();
                }
                let stream = ReaderStream::new(file.take(chunk_len));
                return Response::builder()
                    .status(StatusCode::PARTIAL_CONTENT)
                    .header(header::CONTENT_TYPE, content_type)
                    .header(header::ACCEPT_RANGES, "bytes")
                    .header(header::CONTENT_LENGTH, chunk_len.to_string())
                    .header(
                        header::CONTENT_RANGE,
                        format!("bytes {start}-{end}/{file_size}"),
                    )
                    .body(Body::from_stream(stream))
                    .unwrap();
            }
        }
    }

    let stream = ReaderStream::new(file);
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, file_size.to_string())
        .body(Body::from_stream(stream))
        .unwrap()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnalyzeReq {
    url: Option<String>,
    #[serde(default)]
    include_playlist: bool,
}

async fn api_analyze(
    State(state): State<AppState>,
    Json(body): Json<AnalyzeReq>,
) -> (StatusCode, Json<Value>) {
    let settings = load_settings(&state.paths);
    let url = body.url.unwrap_or_default();
    match analyze_media(&state.paths, &settings, &url, body.include_playlist).await {
        Ok(data) => (StatusCode::OK, Json(json!({ "ok": true, "data": data }))),
        Err(details) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "ok": false, "error": details.message, "details": details })),
        ),
    }
}

async fn api_downloads(
    State(state): State<AppState>,
    Json(body): Json<EnqueueRequest>,
) -> (StatusCode, Json<Value>) {
    if let Some(urls) = body.urls.clone().filter(|u| !u.is_empty()) {
        let mut jobs = Vec::new();
        let mut errors = Vec::new();
        for raw_u in urls {
            match normalize_url(&raw_u) {
                Ok(norm) => {
                    let plat = detect_platform(&norm);
                    let mut single = body.clone();
                    single.urls = None;
                    single.url = Some(norm.clone());
                    single.platform = Some(plat);
                    single.title = Some(norm);
                    match state.queue.enqueue(single) {
                        Ok(j) => jobs.push(j),
                        Err(e) => errors.push(json!({ "url": raw_u, "error": e })),
                    }
                }
                Err(e) => errors.push(json!({ "url": raw_u, "error": e })),
            }
        }
        return (
            StatusCode::CREATED,
            Json(json!({ "ok": true, "jobs": jobs, "errors": errors })),
        );
    }

    match state.queue.enqueue(body) {
        Ok(job) => (StatusCode::CREATED, Json(json!({ "ok": true, "job": job }))),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": e })),
        ),
    }
}

async fn api_downloads_clear(State(state): State<AppState>) -> Json<Value> {
    state.queue.clear_finished();
    Json(json!({ "ok": true }))
}

async fn api_download_cancel(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> (StatusCode, Json<Value>) {
    let ok = state.queue.cancel(&id);
    (
        if ok { StatusCode::OK } else { StatusCode::NOT_FOUND },
        Json(json!({ "ok": ok })),
    )
}

async fn api_download_retry(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> (StatusCode, Json<Value>) {
    match state.queue.retry(&id) {
        Some(job) => (StatusCode::OK, Json(json!({ "ok": true, "job": job }))),
        None => (StatusCode::NOT_FOUND, Json(json!({ "ok": false }))),
    }
}

async fn api_download_delete(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> (StatusCode, Json<Value>) {
    let ok = state.queue.remove_job(&id);
    (
        if ok { StatusCode::OK } else { StatusCode::NOT_FOUND },
        Json(json!({ "ok": ok })),
    )
}

async fn api_history_clear(State(state): State<AppState>) -> Json<Value> {
    state.queue.clear_history();
    Json(json!({ "ok": true }))
}

async fn api_history_delete(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Json<Value> {
    state.queue.remove_history_item(&id);
    Json(json!({ "ok": true }))
}

async fn api_settings_get(State(state): State<AppState>) -> Json<Value> {
    Json(json!({
        "ok": true,
        "settings": load_settings(&state.paths),
        "cookiesInfo": state.paths.cookies_info()
    }))
}

async fn api_settings_put(
    State(state): State<AppState>,
    Json(patch): Json<PartialSettings>,
) -> (StatusCode, Json<Value>) {
    let mut settings = load_settings(&state.paths);
    settings.apply_patch(patch);
    match save_settings(&state.paths, &settings) {
        Ok(()) => {
            if let Some(cb) = &state.on_theme {
                cb(&settings.theme);
            }
            (
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "settings": settings,
                    "cookiesInfo": state.paths.cookies_info()
                })),
            )
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": e })),
        ),
    }
}

#[derive(Deserialize)]
struct CookiesReq {
    content: Option<String>,
}

async fn api_cookies_post(
    State(state): State<AppState>,
    Json(body): Json<CookiesReq>,
) -> (StatusCode, Json<Value>) {
    let content = body.content.unwrap_or_default().trim().to_string();
    if content.len() < 20 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "O arquivo cookies.txt está vazio ou inválido." })),
        );
    }
    if let Err(e) = fs::write(state.paths.cookies_path(), content) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": format!("Erro ao salvar cookies: {e}") })),
        );
    }
    let mut settings = load_settings(&state.paths);
    settings.cookie_source = "file".into();
    let _ = save_settings(&state.paths, &settings);

    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "settings": settings,
            "cookiesInfo": state.paths.cookies_info()
        })),
    )
}

async fn api_cookies_delete(State(state): State<AppState>) -> Json<Value> {
    let _ = fs::remove_file(state.paths.cookies_path());
    let mut settings = load_settings(&state.paths);
    if settings.cookie_source == "file" {
        settings.cookie_source = "none".into();
        let _ = save_settings(&state.paths, &settings);
    }
    Json(json!({
        "ok": true,
        "settings": settings,
        "cookiesInfo": state.paths.cookies_info()
    }))
}

async fn api_pick_folder(State(state): State<AppState>) -> Json<Value> {
    let settings = load_settings(&state.paths);
    let selected = pick_folder(&settings.download_dir).await;
    Json(json!({ "ok": true, "path": selected }))
}

#[derive(Deserialize)]
struct PathReq {
    path: Option<String>,
}

async fn api_open_folder(
    State(state): State<AppState>,
    Json(body): Json<PathReq>,
) -> (StatusCode, Json<Value>) {
    let settings = load_settings(&state.paths);
    let _ = fs::create_dir_all(&settings.download_dir);
    let target = body
        .path
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(settings.download_dir);

    match open_in_explorer(&target).await {
        Ok((opened, selected)) => (
            StatusCode::OK,
            Json(json!({ "ok": true, "opened": opened, "selected": selected })),
        ),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": e })),
        ),
    }
}

async fn api_open_file(Json(body): Json<PathReq>) -> (StatusCode, Json<Value>) {
    let target = body.path.unwrap_or_default();
    match open_media_file(&target).await {
        Ok(opened) => (StatusCode::OK, Json(json!({ "ok": true, "opened": opened }))),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": e })),
        ),
    }
}

async fn api_engine_status(State(state): State<AppState>) -> Json<Value> {
    let engine = get_engine_status(&state.paths).await;
    Json(json!({ "ok": true, "engine": engine }))
}

async fn api_engine_check_update(State(state): State<AppState>) -> Json<Value> {
    let res = check_ytdlp_update(&state.paths).await;
    let mut val = serde_json::to_value(res).unwrap_or_else(|_| json!({}));
    if let Some(obj) = val.as_object_mut() {
        obj.insert("ok".into(), Value::Bool(true));
    }
    Json(val)
}

async fn api_engine_update(State(state): State<AppState>) -> (StatusCode, Json<Value>) {
    let q = Arc::clone(&state.queue);
    match update_ytdlp(&state.paths, move |prog| {
        q.broadcast("engine:update", &prog);
    })
    .await
    {
        Ok(version) => {
            let engine = get_engine_status(&state.paths).await;
            (
                StatusCode::OK,
                Json(json!({ "ok": true, "updated": true, "version": version, "engine": engine })),
            )
        }
        Err(e) => {
            state.queue.broadcast(
                "engine:update",
                &json!({ "stage": "error", "progress": 0, "message": e }),
            );
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "ok": false, "error": e })),
            )
        }
    }
}
