pub mod associations;
pub mod drag;
pub mod formatters;
pub mod fs_ops;
pub mod transforms;

pub mod browser {
    use tauri::Manager;

    pub fn validate_mini_browser_url(raw: &str) -> Result<String, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err("URL cannot be empty".to_string());
        }
        let lower = trimmed.to_ascii_lowercase();
        if !(lower.starts_with("http://") || lower.starts_with("https://")) {
            return Err(
                "Only http:// and https:// URLs are allowed in Kunai Mini Browser.".to_string(),
            );
        }
        if trimmed.chars().any(|c| c.is_control()) {
            return Err("URL contains invalid control characters.".to_string());
        }
        Ok(trimmed.to_string())
    }

    #[tauri::command]
    pub fn open_mini_browser(app: tauri::AppHandle, url: String) -> Result<(), String> {
        let clean = validate_mini_browser_url(&url)?;
        let parsed = tauri::Url::parse(&clean).map_err(|e| format!("Invalid URL: {}", e))?;

        // Reuse existing isolated mini-browser window if open (note: capabilities/default.json
        // restricts Tauri IPC strictly to window "main", so "kunai-browser" has ZERO IPC access).
        if let Some(existing) = app.get_webview_window("kunai-browser") {
            let _ = existing.navigate(parsed);
            let _ = existing.show();
            let _ = existing.set_focus();
            return Ok(());
        }

        tauri::WebviewWindowBuilder::new(
            &app,
            "kunai-browser",
            tauri::WebviewUrl::External(parsed),
        )
        .title("Kunai Mini Browser (Isolated)")
        .inner_size(1160.0, 780.0)
        .min_inner_size(420.0, 360.0)
        .center()
        .build()
        .map_err(|e| format!("Failed to open mini browser window: {}", e))?;

        Ok(())
    }

    /// Opens an existing local .pdf file in the OS default PDF viewer (e.g. Edge/Acrobat)
    /// for instant zero-rasterization vector printing of huge multi-hundred-page PDFs.
    #[tauri::command]
    pub fn open_pdf_system_viewer(path: String) -> Result<(), String> {
        if path.is_empty() || path.contains('\0') {
            return Err("Invalid PDF file path.".to_string());
        }
        let p = std::path::Path::new(&path);
        if !p.exists() || !p.is_file() {
            return Err(format!("PDF file not found: {}", path));
        }
        let is_pdf = p
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.eq_ignore_ascii_case("pdf"))
            .unwrap_or(false);
        if !is_pdf {
            return Err("Only .pdf files can be opened with the system PDF viewer.".to_string());
        }

        #[cfg(windows)]
        {
            use std::ffi::OsStr;
            use std::os::windows::ffi::OsStrExt;
            use std::ptr;

            #[link(name = "shell32")]
            extern "system" {
                fn ShellExecuteW(
                    hwnd: isize,
                    lpOperation: *const u16,
                    lpFile: *const u16,
                    lpParameters: *const u16,
                    lpDirectory: *const u16,
                    nShowCmd: i32,
                ) -> isize;
            }

            let op: Vec<u16> = OsStr::new("open").encode_wide().chain(std::iter::once(0)).collect();
            let file: Vec<u16> = OsStr::new(&path).encode_wide().chain(std::iter::once(0)).collect();
            let res = unsafe {
                ShellExecuteW(0, op.as_ptr(), file.as_ptr(), ptr::null(), ptr::null(), 1)
            };
            if res <= 32 {
                return Err(format!("Windows could not open PDF in system viewer (code {})", res));
            }
            Ok(())
        }
        #[cfg(not(windows))]
        {
            Err("System PDF viewer launch is currently implemented on Windows.".to_string())
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            browser::open_mini_browser,
            browser::open_pdf_system_viewer,
            drag::start_file_drag,
            drag::reveal_in_explorer,
            associations::get_launch_args,
            associations::get_file_association_status,
            associations::register_file_associations,
            associations::unregister_file_associations,
            fs_ops::read_file_smart,
            fs_ops::read_binary_file,
            fs_ops::write_file_smart,
            fs_ops::load_session,
            fs_ops::save_session,
            fs_ops::list_dir_children,
            fs_ops::list_workspace_tree,
            fs_ops::list_workspace_files_quick,
            fs_ops::create_fs_entry,
            fs_ops::rename_fs_entry,
            fs_ops::delete_fs_entry,
            fs_ops::search_workspace,
            fs_ops::cancel_workspace_search,
            formatters::format_document,
            formatters::validate_document,
            formatters::convert_format,
            formatters::query_json,
            transforms::transform_text,
            transforms::compute_diff,
            transforms::compute_stats,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Kunai Tauri application");
}

#[cfg(test)]
mod tests {
    use super::browser::validate_mini_browser_url;

    #[test]
    fn test_validate_mini_browser_url() {
        assert!(validate_mini_browser_url("https://example.com").is_ok());
        assert!(validate_mini_browser_url("http://localhost:3000/app").is_ok());
        assert!(validate_mini_browser_url("javascript:alert(1)").is_err());
        assert!(validate_mini_browser_url("file:///C:/Windows/System32").is_err());
        assert!(validate_mini_browser_url("data:text/html,<script>1</script>").is_err());
        assert!(validate_mini_browser_url("").is_err());
    }
}
