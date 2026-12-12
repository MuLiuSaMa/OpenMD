//! 运行时文件关联:把 OpenMD 注册为 .md 等扩展名的打开方式(HKCU,无需管理员权限)。
//! 采用标准 ProgID 方案(绿色版/开发版同样可用);不触碰 FileExts\UserChoice(Win10+ 哈希保护)。

/// 关联文件的图标(由 file.png 转换的多尺寸 ico;Windows 注册表图标不支持 PNG)
const MD_FILE_ICON_BYTES: &[u8] = include_bytes!("../icons/md-file.ico");

/// 我们的 ProgID 标识
const PROG_ID: &str = "OpenMD.Markdown";
const PROG_DESC: &str = "OpenMD Markdown Document";
const EXTENSIONS: [&str; 4] = [".md", ".markdown", ".mdown", ".mkd"];

/// 资源管理器右键菜单(静态菜单,Win10 及 Win11 的“显示更多选项”里可见)。
/// `Background` = 文件夹空白处右键,`Directory` = 文件夹图标右键。
/// 两者用不同的占位符:%V 是当前目录,%1 是被右键的文件夹本身。
const CONTEXT_BACKGROUND_KEY: &str = "Directory\\Background\\shell\\OpenMD";
const CONTEXT_DIRECTORY_KEY: &str = "Directory\\shell\\OpenMD";

#[cfg(windows)]
mod imp {
    use super::{
        CONTEXT_BACKGROUND_KEY, CONTEXT_DIRECTORY_KEY, EXTENSIONS, MD_FILE_ICON_BYTES, PROG_DESC,
        PROG_ID,
    };
    use rust_i18n::t;
    use std::path::PathBuf;
    use tauri::Manager;
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
    use winreg::RegKey;

    fn classes_root() -> winreg::RegKey {
        RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags("Software\\Classes", KEY_READ | KEY_WRITE)
            .expect("HKCU\\Software\\Classes 必定存在")
    }

    /// 把内嵌图标写到应用数据目录,返回其路径
    fn write_icon(app_handle: &tauri::AppHandle) -> Result<PathBuf, String> {
        let dir = app_handle
            .path()
            .app_data_dir()
            .map_err(|e| t!("file_assoc.app_data_dir_unavailable", error = e).into_owned())?;
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let icon_path = dir.join("md-file.ico");
        std::fs::write(&icon_path, MD_FILE_ICON_BYTES).map_err(|e| e.to_string())?;
        Ok(icon_path)
    }

    fn current_exe() -> Result<PathBuf, String> {
        std::env::current_exe().map_err(|e| t!("file_assoc.exe_path_unavailable", error = e).into_owned())
    }

    /// 资源管理器刷新图标/关联缓存
    fn notify_shell() {
        #[cfg(target_os = "windows")]
        unsafe {
            use windows_sys::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
            SHChangeNotify(
                SHCNE_ASSOCCHANGED as i32,
                SHCNF_IDLIST,
                std::ptr::null(),
                std::ptr::null(),
            );
        }
    }

    pub fn is_associated() -> bool {
        let Ok(classes) = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey("Software\\Classes\\.md")
        else {
            return false;
        };
        let v: String = classes.get_value("").unwrap_or_default();
        v == PROG_ID
    }

    /// 读取注册表值是否存在(用于设置页开关的初始状态)。
    fn context_menu_key_exists(key: &str) -> bool {
        RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(format!("Software\\Classes\\{key}"))
            .is_ok()
    }

    pub fn is_context_menu_registered() -> bool {
        context_menu_key_exists(CONTEXT_BACKGROUND_KEY) || context_menu_key_exists(CONTEXT_DIRECTORY_KEY)
    }

    /// 注册“用 OpenMD 打开”文件夹右键菜单(HKCU,无需管理员权限)。
    /// 默认不注册——由用户在设置里手动开启,符合 issue #24 的要求。
    pub fn register_context_menu(app_handle: &tauri::AppHandle) -> Result<(), String> {
        let exe = current_exe()?;
        let icon_path = write_icon(app_handle)?;
        let classes = classes_root();
        let label = t!("file_assoc.context_menu_label").into_owned();
        let icon = format!("\"{}\",0", icon_path.display());

        for (key, placeholder) in [
            (CONTEXT_BACKGROUND_KEY, "%V"),
            (CONTEXT_DIRECTORY_KEY, "%1"),
        ] {
            let (menu, _) = classes
                .create_subkey(key)
                .map_err(|e| t!("file_assoc.registry_write_failed", error = e).into_owned())?;
            // 空默认值即菜单显示名,MUIVerb 提供同名的多语言显示。
            menu.set_value("", &label).map_err(|e| e.to_string())?;
            menu.set_value("MUIVerb", &label).map_err(|e| e.to_string())?;
            menu.set_value("Icon", &icon).map_err(|e| e.to_string())?;
            menu.create_subkey("command")
                .map_err(|e| t!("file_assoc.registry_write_failed", error = e).into_owned())?
                .0
                .set_value("", &format!("\"{}\" \"{placeholder}\"", exe.display()))
                .map_err(|e| e.to_string())?;
        }

        notify_shell();
        Ok(())
    }

    pub fn unregister_context_menu() -> Result<(), String> {
        let classes = classes_root();
        for key in [CONTEXT_BACKGROUND_KEY, CONTEXT_DIRECTORY_KEY] {
            // 未注册过时 delete 会返回 NotFound,视为成功。
            if let Err(e) = classes.delete_subkey_all(key) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    return Err(t!("file_assoc.registry_delete_failed", error = e).into_owned());
                }
            }
        }
        notify_shell();
        Ok(())
    }

    pub fn register(app_handle: &tauri::AppHandle) -> Result<(), String> {
        let exe = current_exe()?;
        let icon_path = write_icon(app_handle)?;
        let classes = classes_root();

        // ProgID 主键
        let (prog, _) = classes
            .create_subkey(PROG_ID)
            .map_err(|e| t!("file_assoc.registry_write_failed", error = e).into_owned())?;
        prog.set_value("", &PROG_DESC).map_err(|e| e.to_string())?;
        prog.create_subkey("DefaultIcon")
            .map_err(|e| t!("file_assoc.registry_write_failed", error = e).into_owned())?
            .0
            .set_value("", &format!("\"{}\",0", icon_path.display()))
            .map_err(|e| e.to_string())?;
        prog.create_subkey("shell\\open\\command")
            .map_err(|e| t!("file_assoc.registry_write_failed", error = e).into_owned())?
            .0
            .set_value("", &format!("\"{}\" \"%1\"", exe.display()))
            .map_err(|e| e.to_string())?;

        // 扩展名 → ProgID
        for ext in EXTENSIONS {
            let (key, _) = classes
                .create_subkey(ext)
                .map_err(|e| t!("file_assoc.registry_write_failed", error = e).into_owned())?;
            key.set_value("", &PROG_ID).map_err(|e| e.to_string())?;
        }

        notify_shell();
        Ok(())
    }

    pub fn unregister() -> Result<(), String> {
        let classes = classes_root();

        // 删除 ProgID 整棵子键
        classes
            .delete_subkey_all(PROG_ID)
            .map_err(|e| t!("file_assoc.registry_delete_failed", error = e).into_owned())?;

        // 扩展名默认值仅在仍指向我们时才删除,不破坏其他软件的关联
        for ext in EXTENSIONS {
            if let Ok(key) = classes.open_subkey_with_flags(ext, KEY_READ | KEY_WRITE) {
                let v: String = key.get_value("").unwrap_or_default();
                if v == PROG_ID {
                    if let Err(e) = key.delete_value("") {
                        return Err(t!("file_assoc.registry_value_delete_failed", error = e).into_owned());
                    }
                }
            }
        }

        notify_shell();
        Ok(())
    }
}

#[tauri::command]
pub fn is_md_associated() -> bool {
    #[cfg(windows)]
    return imp::is_associated();
    #[cfg(not(windows))]
    false
}

#[tauri::command]
pub fn register_md_association(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    return imp::register(&app);
    #[cfg(not(windows))]
    {
        let _ = app;
        Err(rust_i18n::t!("file_assoc.windows_only").into_owned())
    }
}

#[tauri::command]
pub fn unregister_md_association() -> Result<(), String> {
    #[cfg(windows)]
    return imp::unregister();
    #[cfg(not(windows))]
    Err(rust_i18n::t!("file_assoc.windows_only").into_owned())
}

#[tauri::command]
pub fn is_context_menu_registered() -> bool {
    #[cfg(windows)]
    return imp::is_context_menu_registered();
    #[cfg(not(windows))]
    false
}

#[tauri::command]
pub fn register_context_menu(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    return imp::register_context_menu(&app);
    #[cfg(not(windows))]
    {
        let _ = app;
        Err(rust_i18n::t!("file_assoc.windows_only").into_owned())
    }
}

#[tauri::command]
pub fn unregister_context_menu() -> Result<(), String> {
    #[cfg(windows)]
    return imp::unregister_context_menu();
    #[cfg(not(windows))]
    Err(rust_i18n::t!("file_assoc.windows_only").into_owned())
}
