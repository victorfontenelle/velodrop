#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod config;
mod engine;
mod errors;
mod queue;
mod server;
mod updater;
mod windows_tools;

use crate::config::{load_settings, AppPaths};
use crate::queue::DownloadQueue;
use crate::server::start_embedded_server;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::window::Color;
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

#[cfg(target_os = "windows")]
fn apply_windows_titlebar_theme(window: &tauri::WebviewWindow, dark: bool) {
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: isize,
            dw_attribute: u32,
            pv_attribute: *const std::ffi::c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    if let Ok(hwnd) = window.hwnd() {
        let raw_hwnd = hwnd.0 as isize;
        let dark_mode: i32 = if dark { 1 } else { 0 };
        // COLORREF = 0x00BBGGRR (#0C0C0F Obsidian dark | #EFEFF3 Porcelain light)
        let caption_color: u32 = if dark { 0x000F0C0C } else { 0x00F3EFEF };
        let text_color: u32 = if dark { 0x00D4D4D8 } else { 0x0018181B };
        let border_color: u32 = if dark { 0x00241F1F } else { 0x00DCDCE0 };
        unsafe {
            let _ = DwmSetWindowAttribute(raw_hwnd, 20, &dark_mode as *const _ as _, 4);
            let _ = DwmSetWindowAttribute(raw_hwnd, 35, &caption_color as *const _ as _, 4);
            let _ = DwmSetWindowAttribute(raw_hwnd, 36, &text_color as *const _ as _, 4);
            let _ = DwmSetWindowAttribute(raw_hwnd, 34, &border_color as *const _ as _, 4);
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn apply_windows_titlebar_theme(_window: &tauri::WebviewWindow, _dark: bool) {}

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
            let (url, _srv) = start_embedded_server(paths, Arc::clone(&queue), None)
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

            let initial_dark = load_settings(&paths).theme != "light";
            let win_slot: Arc<Mutex<Option<tauri::WebviewWindow>>> = Arc::new(Mutex::new(None));
            let win_slot_cb = Arc::clone(&win_slot);
            let theme_cb = Arc::new(move |theme: &str| {
                let dark = theme != "light";
                if let Ok(guard) = win_slot_cb.lock() {
                    if let Some(w) = guard.as_ref() {
                        apply_windows_titlebar_theme(w, dark);
                    }
                }
            });

            let (url, _server_handle) = tauri::async_runtime::block_on(start_embedded_server(
                paths,
                Arc::clone(&queue),
                Some(theme_cb),
            ))
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

            let parsed_url: url::Url = url
                .parse()
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, format!("{e}")))?;

            let bg_color = if initial_dark {
                Color(9, 9, 11, 255)
            } else {
                Color(246, 246, 248, 255)
            };

            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed_url))
                .title("VeloDrop")
                .inner_size(1240.0, 840.0)
                .min_inner_size(820.0, 620.0)
                .center()
                .background_color(bg_color)
                .build()?;

            apply_windows_titlebar_theme(&window, initial_dark);
            if let Ok(mut guard) = win_slot.lock() {
                *guard = Some(window);
            }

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
