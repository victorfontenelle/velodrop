#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod config;
mod engine;
mod errors;
mod queue;
mod server;
mod updater;
mod windows_tools;

use crate::config::AppPaths;
use crate::queue::DownloadQueue;
use crate::server::start_embedded_server;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::window::Color;
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

fn resolve_bundled_bin_dir(resource_dir: Option<PathBuf>) -> PathBuf {
    let mut candidates = Vec::new();
    if let Some(res) = resource_dir {
        candidates.push(res.join("resources").join("bin"));
        candidates.push(res.join("bin"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("resources").join("bin"));
            candidates.push(dir.join("bin"));
        }
    }
    candidates.push(PathBuf::from("resources").join("bin"));
    candidates.push(PathBuf::from("src-tauri").join("resources").join("bin"));

    for c in &candidates {
        if c.join("yt-dlp.exe").exists() {
            return c.clone();
        }
    }
    candidates.into_iter().next().unwrap_or_else(|| PathBuf::from("resources/bin"))
}

fn main() {
    let queue_holder: Arc<std::sync::Mutex<Option<Arc<DownloadQueue>>>> =
        Arc::new(std::sync::Mutex::new(None));
    let queue_for_exit = Arc::clone(&queue_holder);

    // Modo opcional de verificação headless (usado apenas em testes automatizados via --verify-boot)
    if std::env::args().any(|a| a == "--verify-boot") {
        let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
        rt.block_on(async {
            let data_dir = std::env::var("VELODROP_DATA_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|_| {
                    dirs::data_dir()
                        .unwrap_or_else(|| PathBuf::from("."))
                        .join("VeloDrop")
                        .join("data")
                });
            let bin_dir = resolve_bundled_bin_dir(None);
            let paths = AppPaths::new(data_dir, bin_dir);
            let queue = DownloadQueue::new(paths.clone());
            let (url, _srv) = start_embedded_server(paths, Arc::clone(&queue))
                .await
                .expect("start server");
            println!("VELODROP_BOOT_URL={url}");
            // Aguarda sinal de encerramento
            let _ = tokio::signal::ctrl_c().await;
            queue.cancel_all();
        });
        return;
    }

    let app = tauri::Builder::default()
        .setup(move |app| {
            let data_dir = std::env::var("VELODROP_DATA_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|_| {
                    app.path()
                        .app_data_dir()
                        .unwrap_or_else(|_| {
                            dirs::data_dir()
                                .unwrap_or_else(|| PathBuf::from("."))
                                .join("VeloDrop")
                        })
                        .join("data")
                });

            let res_dir = app.path().resource_dir().ok();
            let bin_dir = resolve_bundled_bin_dir(res_dir);
            let paths = AppPaths::new(data_dir, bin_dir);
            let queue = DownloadQueue::new(paths.clone());

            *queue_holder.lock().unwrap() = Some(Arc::clone(&queue));

            let (url, _server_handle) = tauri::async_runtime::block_on(start_embedded_server(
                paths,
                Arc::clone(&queue),
            ))
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

            let parsed_url: url::Url = url
                .parse()
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, format!("{e}")))?;

            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed_url))
                .title("VeloDrop — Downloader de Vídeos e Áudio")
                .inner_size(1180.0, 850.0)
                .min_inner_size(760.0, 620.0)
                .center()
                .background_color(Color(8, 9, 14, 255))
                .build()?;

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Falha ao inicializar VeloDrop");

    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(q) = queue_for_exit.lock().unwrap().take() {
                q.cancel_all();
            }
        }
    });
}
