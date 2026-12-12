rust_i18n::i18n!("locales", fallback = "zh");

mod commands;
mod editors;
mod file_assoc;
mod i18n;
mod pkg;
mod qq_group;
mod stats;
mod tray;
mod updater;
mod watcher;

use std::path::Path;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

/// Stores open requests (files and/or folders) received from OS "Open With"
/// events / argv / explorer context menu. These can arrive before the webview
/// is ready, so we buffer them instead of relying on a one-shot event.
///
/// The buffer is the single source of truth: the frontend drains it whenever
/// the `open-request` event fires, right after its listener is registered, and
/// on a slow safety-net interval. A lost/dropped event therefore only delays a
/// request, it can never lose it — and draining leaves the buffer empty, so it
/// cannot grow without bound either.
pub struct OpenedFiles {
    pub files: Mutex<Vec<String>>,
    pub folders: Mutex<Vec<String>>,
}

impl Default for OpenedFiles {
    fn default() -> Self {
        Self {
            files: Mutex::new(Vec::new()),
            folders: Mutex::new(Vec::new()),
        }
    }
}

/// One drained batch of open requests.
#[derive(Default, serde::Serialize)]
pub struct OpenRequest {
    files: Vec<String>,
    folders: Vec<String>,
}

/// 诊断日志:追加到 app_data_dir/assoc-debug.log(排查"双击 .md 打不开"用)
pub fn debug_log(app: &AppHandle, msg: &str) {
    use std::io::Write;
    let Some(dir) = app.path().app_data_dir().ok() else {
        return;
    };
    let _ = std::fs::create_dir_all(&dir);
    let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("assoc-debug.log"))
    else {
        return;
    };
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let _ = writeln!(f, "[{ts}] {msg}");
}

/// Drain buffered open requests. Idempotent and repeatable: calling it when the
/// buffer is empty simply returns empty lists. The frontend calls it on every
/// `open-request` event, once after registering its listener, and periodically
/// as a safety net.
#[tauri::command]
fn get_open_requests(state: tauri::State<'_, OpenedFiles>, app: AppHandle) -> OpenRequest {
    let files = state
        .files
        .lock()
        .map(|mut b| std::mem::take(&mut *b))
        .unwrap_or_default();
    let folders = state
        .folders
        .lock()
        .map(|mut b| std::mem::take(&mut *b))
        .unwrap_or_default();
    if !files.is_empty() || !folders.is_empty() {
        debug_log(&app, &format!("drained open request: files={files:?} folders={folders:?}"));
    }
    OpenRequest { files, folders }
}

/// Buffer file/folder paths and nudge the frontend. The nudge is only a hint —
/// the payload is intentionally empty — because delivery is not guaranteed
/// when no JS listener is registered yet (`emit` still returns `Ok`). The
/// frontend always pulls via `get_open_requests`, so buffering is what makes
/// this at-least-once.
fn push_open_request(app: &AppHandle, files: Vec<String>, folders: Vec<String>) {
    if files.is_empty() && folders.is_empty() {
        debug_log(app, "push_open_request: EMPTY, skipped");
        return;
    }
    if let Some(state) = app.try_state::<OpenedFiles>() {
        if !files.is_empty() {
            if let Ok(mut buf) = state.files.lock() {
                buf.extend(files.iter().cloned());
                debug_log(app, &format!("push_open_request buffered files: {files:?}"));
            }
        }
        if !folders.is_empty() {
            if let Ok(mut buf) = state.folders.lock() {
                buf.extend(folders.iter().cloned());
                debug_log(app, &format!("push_open_request buffered folders: {folders:?}"));
            }
        }
    }
    match app.emit("open-request", ()) {
        Ok(_) => debug_log(app, "push_open_request nudged frontend"),
        Err(e) => debug_log(app, &format!("push_open_request nudge FAILED: {e}")),
    }
}

/// 判断扩展名是否是我们支持的 Markdown 文件。
fn is_markdown_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            matches!(
                e.to_ascii_lowercase().as_str(),
                "md" | "markdown" | "mdown" | "mkd"
            )
        })
        .unwrap_or(false)
}

/// 把 argv 里的路径分成 (Markdown 文件, 文件夹) 两组。
///
/// Windows "Open With" / 文件夹右键菜单("用 OpenMD 打开")都会把目标作为
/// argv[1] 传进来:文件 → 标签页,文件夹 → 工作区。相对路径按当前工作目录
/// 补全(把文件拖到 exe 上时可能只给一个裸文件名)。不存在的路径直接忽略。
fn collect_open_args<I: Iterator<Item = String>>(args: I) -> (Vec<String>, Vec<String>) {
    let mut files = Vec::new();
    let mut folders = Vec::new();
    for arg in args.skip(1) {
        if arg.starts_with('-') {
            continue;
        }
        let path = if Path::new(&arg).is_absolute() {
            std::path::PathBuf::from(&arg)
        } else {
            std::env::current_dir()
                .map(|d| d.join(&arg))
                .unwrap_or_else(|_| std::path::PathBuf::from(&arg))
        };
        if path.is_dir() {
            folders.push(path.to_string_lossy().into_owned());
        } else if path.is_file() && is_markdown_file(&path) {
            files.push(path.to_string_lossy().into_owned());
        }
    }
    (files, folders)
}

/// macOS:把 Launch Services 传来的 `file://` URL 转成本地路径,同样分成
/// (Markdown 文件, 文件夹) 两组。
#[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
fn collect_open_urls(urls: Vec<tauri::Url>) -> (Vec<String>, Vec<String>) {
    let mut files = Vec::new();
    let mut folders = Vec::new();
    for url in urls {
        let Ok(path) = url.to_file_path() else { continue };
        if path.is_dir() {
            folders.push(path.to_string_lossy().into_owned());
        } else if path.is_file() && is_markdown_file(&path) {
            files.push(path.to_string_lossy().into_owned());
        }
    }
    (files, folders)
}

/// 隐藏主窗口到系统托盘(前端关闭询问对话框选择"隐藏到托盘"时调用)。
#[tauri::command]
fn hide_to_tray(app: AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
}

/// 真正退出程序(托盘菜单"退出"与前端关闭询问对话框选择"退出"共用)。
#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 前端 LanguageSync 启动后会同步语言;默认中文,保证托盘菜单等原生 UI 首帧即为中文。
    rust_i18n::set_locale("zh");

    let (startup_files, startup_folders) = collect_open_args(std::env::args());

    tauri::Builder::default()
        // 窗口状态插件默认会恢复上次保存的 decorations 标记,导致
        // tauri.conf.json 里的 decorations:false 失效;排除该字段。
        // 同时排除 VISIBLE:从托盘隐藏后退出,下次启动不应保持隐藏。
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::DECORATIONS
                        & !tauri_plugin_window_state::StateFlags::VISIBLE,
                )
                .build(),
        )
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // A second launch (e.g. "Open With" while running) forwards its
            // files here instead of starting a new process.
            debug_log(app, &format!("single_instance argv: {argv:?}"));
            let (files, folders) = collect_open_args(argv.into_iter());
            debug_log(app, &format!("single_instance filtered: files={files:?} folders={folders:?}"));
            push_open_request(app, files, folders);
            // 若窗口在托盘里,第二实例唤起时顺便显示主窗口
            tray::show_main_window(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(watcher::WatcherState::default())
        .manage(OpenedFiles {
            files: Mutex::new(startup_files),
            folders: Mutex::new(startup_folders),
        })
        .invoke_handler(tauri::generate_handler![
            commands::read_markdown_file,
            commands::write_markdown_file,
            commands::resolve_path,
            commands::path_exists,
            commands::is_directory,
            commands::list_workspace_dir,
            commands::list_workspace_files,
            commands::resolve_wiki_target,
            commands::import_image,
            commands::allow_assets,
            commands::open_in_system,
            editors::detect_editors,
            editors::open_file_with,
            watcher::watch_file,
            watcher::unwatch_file,
            watcher::stop_watching,
            watcher::watch_workspace,
            watcher::unwatch_workspace,
            get_open_requests,
            hide_to_tray,
            quit_app,
            i18n::set_language,
            commands::log_assoc,
            updater::download_update,
            updater::install_update,
            updater::cancel_download,
            updater::reset_download_cancel,
            updater::delete_download_file,
            file_assoc::is_md_associated,
            file_assoc::register_md_association,
            file_assoc::unregister_md_association,
            file_assoc::is_context_menu_registered,
            file_assoc::register_context_menu,
            file_assoc::unregister_context_menu,
            qq_group::get_qq_groups,
            qq_group::get_qq_group_icon,
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // macOS 惯例:点红灯只是关掉窗口,应用继续驻留,由 Dock/托盘唤回。
                // Windows/Linux 保持原行为:交给前端弹出询问对话框
                // (隐藏到托盘 还是 退出)。
                #[cfg(target_os = "macos")]
                {
                    api.prevent_close();
                    let _ = window.hide();
                }
                #[cfg(not(target_os = "macos"))]
                {
                    api.prevent_close();
                    let _ = window.emit("close-requested", ());
                }
            }
        })
        .setup(|app| {
            // 首次启动上报统计(版本 + 操作系统,仅一次)
            stats::check_and_send_statistics(app);

            // 系统托盘
            tray::create_tray(app.handle())?;

            // 窗口以 visible:false 隐藏创建,先恢复上次的位置/尺寸再显示,
            // 避免出现"先在屏幕中央、再跳到上次位置"的闪烁。
            use tauri_plugin_window_state::WindowExt;
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.restore_state(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::DECORATIONS
                        & !tauri_plugin_window_state::StateFlags::VISIBLE,
                );
                let _ = window.show();
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // macOS 的"用 OpenMD 打开"不是命令行参数,而是 Launch Services
            // 投递的 `RunEvent::Opened`。双击 .md / 拖到 Dock 图标都走这里,
            // 并且可能在 webview 就绪之前到达,所以同样走缓冲 + 事件通知。
            #[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
            if let tauri::RunEvent::Opened { urls } = event {
                let (files, folders) = collect_open_urls(urls);
                debug_log(app, &format!("RunEvent::Opened files={files:?} folders={folders:?}"));
                push_open_request(app, files, folders);
                tray::show_main_window(app);
            }
            #[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "android")))]
            let _ = (app, event);
        });
}

#[cfg(test)]
mod open_args_tests {
    use super::collect_open_args;

    /// 右键菜单/双击会把目标作为 argv[1] 传进来:文件 → 标签页,目录 → 工作区。
    /// 这条路径同时也是单实例转发走的路径,所以它必须能区分文件与目录。
    #[test]
    fn splits_markdown_files_and_folders() {
        let dir = std::env::temp_dir();
        let file = dir.join("openmd-open-args-test.md");
        std::fs::write(&file, "# test").expect("write temp markdown file");

        let argv = vec![
            "openmd.exe".to_string(),
            file.to_string_lossy().into_owned(),
            dir.to_string_lossy().into_owned(),
            dir.join("does-not-exist.md").to_string_lossy().into_owned(),
            "--hidden-flag".to_string(),
        ];
        let (files, folders) = collect_open_args(argv.into_iter());

        assert_eq!(files, vec![file.to_string_lossy().into_owned()]);
        assert_eq!(folders, vec![dir.to_string_lossy().into_owned()]);

        std::fs::remove_file(&file).ok();
    }
}
