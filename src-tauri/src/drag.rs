use std::path::{Path, PathBuf};

fn sanitize_temp_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' | '\0' => '_',
            c if c.is_control() => '_',
            other => other,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "kunai-temp.txt".to_string()
    } else {
        trimmed.to_string()
    }
}

fn validate_existing_file_path(path: &str) -> Result<PathBuf, String> {
    if path.is_empty() || path.contains('\0') {
        return Err("Invalid file path".to_string());
    }
    let p = Path::new(path);
    if !p.exists() {
        return Err(format!("Path does not exist: {}", path));
    }
    let canon = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    // Strip Windows verbatim prefix \\?\ because Shell APIs (SHParseDisplayName) expect normal Win32 paths
    let raw = canon.to_string_lossy().to_string();
    let clean = raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string();
    Ok(PathBuf::from(clean))
}

#[cfg(windows)]
mod win_drag {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::IDataObject;
    use windows::Win32::System::Ole::{DROPEFFECT_COPY, DROPEFFECT_LINK};
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        ILFree, IShellFolder, SHBindToParent, SHDoDragDrop, SHOpenFolderAndSelectItems,
        SHParseDisplayName,
    };

    fn to_wide(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    /// Initiates a native Windows Shell OLE drag-and-drop operation (CF_HDROP + Shell IDList).
    /// MUST be called on the main STA UI thread (e.g. via `window.run_on_main_thread`).
    pub fn do_file_drag(hwnd_raw: isize, path: &Path) -> Result<String, String> {
        let wide = to_wide(path.as_os_str());
        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);

        unsafe {
            let mut full_pidl: *mut ITEMIDLIST = std::ptr::null_mut();
            SHParseDisplayName(PCWSTR(wide.as_ptr()), None, &mut full_pidl, 0, None)
                .map_err(|e| format!("SHParseDisplayName failed: {}", e))?;

            if full_pidl.is_null() {
                return Err("Failed to resolve Shell PIDL for file".to_string());
            }

            let mut child_pidl: *mut ITEMIDLIST = std::ptr::null_mut();
            let parent_res: windows::core::Result<IShellFolder> =
                SHBindToParent(full_pidl as *const ITEMIDLIST, Some(&mut child_pidl));

            let parent_folder = match parent_res {
                Ok(f) => f,
                Err(e) => {
                    ILFree(Some(full_pidl as *const ITEMIDLIST));
                    return Err(format!("SHBindToParent failed: {}", e));
                }
            };

            let child_const = [child_pidl as *const ITEMIDLIST];
            let data_object_res: windows::core::Result<IDataObject> =
                parent_folder.GetUIObjectOf(hwnd, &child_const, None);

            let data_object = match data_object_res {
                Ok(obj) => obj,
                Err(e) => {
                    ILFree(Some(full_pidl as *const ITEMIDLIST));
                    return Err(format!("GetUIObjectOf(IDataObject) failed: {}", e));
                }
            };

            // Allow COPY or LINK only — never MOVE — so dragging into email/Explorer never deletes the source file!
            let allowed = DROPEFFECT_COPY | DROPEFFECT_LINK;
            let drag_res = SHDoDragDrop(Some(hwnd), &data_object, None, allowed);

            ILFree(Some(full_pidl as *const ITEMIDLIST));

            match drag_res {
                Ok(effect) => Ok(if effect.0 != 0 {
                    "dropped".to_string()
                } else {
                    "cancelled".to_string()
                }),
                Err(e) => Err(format!("SHDoDragDrop failed: {}", e)),
            }
        }
    }

    pub fn reveal_in_explorer(path: &Path) -> Result<(), String> {
        let wide = to_wide(path.as_os_str());
        unsafe {
            let mut full_pidl: *mut ITEMIDLIST = std::ptr::null_mut();
            SHParseDisplayName(PCWSTR(wide.as_ptr()), None, &mut full_pidl, 0, None)
                .map_err(|e| format!("SHParseDisplayName failed: {}", e))?;
            if full_pidl.is_null() {
                return Err("Failed to resolve Shell PIDL".to_string());
            }
            let res = SHOpenFolderAndSelectItems(full_pidl as *const ITEMIDLIST, None, 0);
            ILFree(Some(full_pidl as *const ITEMIDLIST));
            res.map_err(|e| format!("SHOpenFolderAndSelectItems failed: {}", e))
        }
    }
}

/// Starts a native OS file drag so the user can drop files from Kunai directly into
/// Outlook, Gmail (Chrome/Edge), Teams, Slack, or File Explorer.
/// If `path` is None (unsaved temp buffer), materializes a temporary copy under `%TEMP%\kunai-drag\`.
#[tauri::command]
pub async fn start_file_drag(
    window: tauri::WebviewWindow,
    path: Option<String>,
    temp_name: Option<String>,
    temp_content: Option<String>,
) -> Result<String, String> {
    let target_path = if let Some(p) = path.filter(|s| !s.is_empty() && !s.starts_with("demo://")) {
        validate_existing_file_path(&p)?
    } else if let (Some(name), Some(content)) = (temp_name, temp_content) {
        let drag_dir = std::env::temp_dir().join("kunai-drag");
        std::fs::create_dir_all(&drag_dir)
            .map_err(|e| format!("Failed to prepare temp drag folder: {}", e))?;
        let file_path = drag_dir.join(sanitize_temp_filename(&name));
        std::fs::write(&file_path, content.as_bytes())
            .map_err(|e| format!("Failed to write temp drag file: {}", e))?;
        validate_existing_file_path(&file_path.to_string_lossy())?
    } else {
        return Err("No valid file available to drag.".to_string());
    };

    #[cfg(windows)]
    {
        let hwnd_raw = window
            .hwnd()
            .map(|h| h.0 as isize)
            .unwrap_or(0);
        let (tx, rx) = std::sync::mpsc::channel();
        window
            .run_on_main_thread(move || {
                let res = win_drag::do_file_drag(hwnd_raw, &target_path);
                let _ = tx.send(res);
            })
            .map_err(|e| format!("Failed to dispatch native drag to UI thread: {}", e))?;

        tauri::async_runtime::spawn_blocking(move || {
            rx.recv()
                .map_err(|_| "Native drag channel closed".to_string())?
        })
        .await
        .map_err(|e| format!("Native drag wait failed: {}", e))?
    }

    #[cfg(not(windows))]
    {
        let _ = (window, target_path);
        Err("Native OS file drag-out is currently implemented on Windows.".to_string())
    }
}

#[tauri::command]
pub async fn reveal_in_explorer(
    window: tauri::WebviewWindow,
    path: String,
) -> Result<(), String> {
    let target_path = validate_existing_file_path(&path)?;
    #[cfg(windows)]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        window
            .run_on_main_thread(move || {
                let res = win_drag::reveal_in_explorer(&target_path);
                let _ = tx.send(res);
            })
            .map_err(|e| format!("Failed to dispatch Reveal in Explorer: {}", e))?;
        tauri::async_runtime::spawn_blocking(move || {
            rx.recv()
                .map_err(|_| "Reveal in Explorer channel closed".to_string())?
        })
        .await
        .map_err(|e| format!("Reveal in Explorer wait failed: {}", e))?
    }
    #[cfg(not(windows))]
    {
        let _ = (window, target_path);
        Err("Reveal in Explorer is currently implemented on Windows.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sanitize_temp_filename() {
        assert_eq!(sanitize_temp_filename("notes.md"), "notes.md");
        assert_eq!(sanitize_temp_filename("a/b:c*d?.txt"), "a_b_c_d_.txt");
        assert_eq!(sanitize_temp_filename("   "), "kunai-temp.txt");
    }
}
