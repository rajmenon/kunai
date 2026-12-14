use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExtensionAssociation {
    pub extension: String,
    pub group: String,
    pub description: String,
    pub linked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FileAssociationStatus {
    pub supported: bool,
    pub exe_path: String,
    pub context_menu_linked: bool,
    pub extensions: Vec<ExtensionAssociation>,
}

struct SupportedExtSpec {
    ext: &'static str,
    group: &'static str,
    desc: &'static str,
}

const SUPPORTED_EXTENSIONS: &[SupportedExtSpec] = &[
    // Documents & Data
    SupportedExtSpec { ext: "md", group: "Documents & Data", desc: "Markdown Document" },
    SupportedExtSpec { ext: "markdown", group: "Documents & Data", desc: "Markdown Document" },
    SupportedExtSpec { ext: "json", group: "Documents & Data", desc: "JSON Data" },
    SupportedExtSpec { ext: "jsonc", group: "Documents & Data", desc: "JSON with Comments" },
    SupportedExtSpec { ext: "yaml", group: "Documents & Data", desc: "YAML Document" },
    SupportedExtSpec { ext: "yml", group: "Documents & Data", desc: "YAML Document" },
    SupportedExtSpec { ext: "toml", group: "Documents & Data", desc: "TOML Configuration" },
    SupportedExtSpec { ext: "xml", group: "Documents & Data", desc: "XML Document" },
    SupportedExtSpec { ext: "csv", group: "Documents & Data", desc: "CSV Spreadsheet" },
    SupportedExtSpec { ext: "tsv", group: "Documents & Data", desc: "TSV Spreadsheet" },
    SupportedExtSpec { ext: "pdf", group: "Documents & Data", desc: "PDF Document" },
    // Web & Query
    SupportedExtSpec { ext: "css", group: "Web & Query", desc: "CSS Stylesheet" },
    SupportedExtSpec { ext: "scss", group: "Web & Query", desc: "SCSS Stylesheet" },
    SupportedExtSpec { ext: "sql", group: "Web & Query", desc: "SQL Query" },
    SupportedExtSpec { ext: "html", group: "Web & Query", desc: "HTML Document" },
    SupportedExtSpec { ext: "htm", group: "Web & Query", desc: "HTML Document" },
    // Code & Text
    SupportedExtSpec { ext: "txt", group: "Code & Text", desc: "Plain Text" },
    SupportedExtSpec { ext: "log", group: "Code & Text", desc: "Log File" },
    SupportedExtSpec { ext: "ini", group: "Code & Text", desc: "INI Config" },
    SupportedExtSpec { ext: "conf", group: "Code & Text", desc: "Config File" },
    SupportedExtSpec { ext: "rs", group: "Code & Text", desc: "Rust Source" },
    SupportedExtSpec { ext: "ts", group: "Code & Text", desc: "TypeScript Source" },
    SupportedExtSpec { ext: "tsx", group: "Code & Text", desc: "TypeScript JSX" },
    SupportedExtSpec { ext: "js", group: "Code & Text", desc: "JavaScript Source" },
    SupportedExtSpec { ext: "jsx", group: "Code & Text", desc: "JavaScript JSX" },
    SupportedExtSpec { ext: "py", group: "Code & Text", desc: "Python Source" },
    SupportedExtSpec { ext: "go", group: "Code & Text", desc: "Go Source" },
    SupportedExtSpec { ext: "java", group: "Code & Text", desc: "Java Source" },
    SupportedExtSpec { ext: "c", group: "Code & Text", desc: "C Source" },
    SupportedExtSpec { ext: "cpp", group: "Code & Text", desc: "C++ Source" },
    SupportedExtSpec { ext: "h", group: "Code & Text", desc: "C/C++ Header" },
    SupportedExtSpec { ext: "sh", group: "Code & Text", desc: "Shell Script" },
    SupportedExtSpec { ext: "ps1", group: "Code & Text", desc: "PowerShell Script" },
];

pub fn normalize_supported_extension(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_start_matches('.').to_ascii_lowercase();
    if trimmed.is_empty() || trimmed.len() > 16 || !trimmed.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(format!("Invalid file extension: '{}'", raw));
    }
    if SUPPORTED_EXTENSIONS.iter().any(|s| s.ext == trimmed) {
        Ok(trimmed)
    } else {
        Err(format!("Extension '.{}' is not in Kunai's supported allowlist", trimmed))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LaunchTarget {
    pub path: String,
    pub is_dir: bool,
}

#[tauri::command]
pub fn get_launch_args() -> Vec<LaunchTarget> {
    let mut targets = Vec::new();
    for arg in std::env::args().skip(1) {
        if arg.starts_with('-') || arg.trim().is_empty() {
            continue;
        }
        let p = Path::new(&arg);
        if p.exists() {
            let resolved = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
            // Strip Windows verbatim prefix \\?\ for clean UI paths
            let raw_str = resolved.to_string_lossy().to_string();
            let clean = raw_str.strip_prefix(r"\\?\").unwrap_or(&raw_str).to_string();
            targets.push(LaunchTarget {
                is_dir: resolved.is_dir(),
                path: clean,
            });
        }
    }
    targets
}

#[cfg(windows)]
mod win_reg {
    use super::*;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;

    type HKEY = isize;
    type LSTATUS = i32;

    const HKEY_CURRENT_USER: HKEY = 0x80000001u32 as isize;
    const KEY_READ: u32 = 0x20019;
    const KEY_WRITE: u32 = 0x20006;
    const KEY_ALL_ACCESS: u32 = 0xF003F;
    const REG_SZ: u32 = 1;
    const ERROR_SUCCESS: LSTATUS = 0;
    const SHCNE_ASSOCCHANGED: i32 = 0x08000000;
    const SHCNF_IDLIST: u32 = 0x0000;

    pub const PROG_ID: &str = "Kunai.Editor";
    const BACKUP_ROOT: &str = r"Software\Kunai\AssocBackup";

    #[link(name = "advapi32")]
    extern "system" {
        fn RegCreateKeyExW(
            hKey: HKEY,
            lpSubKey: *const u16,
            Reserved: u32,
            lpClass: *const u16,
            dwOptions: u32,
            samDesired: u32,
            lpSecurityAttributes: *const core::ffi::c_void,
            phkResult: *mut HKEY,
            lpdwDisposition: *mut u32,
        ) -> LSTATUS;

        fn RegOpenKeyExW(
            hKey: HKEY,
            lpSubKey: *const u16,
            ulOptions: u32,
            samDesired: u32,
            phkResult: *mut HKEY,
        ) -> LSTATUS;

        fn RegSetValueExW(
            hKey: HKEY,
            lpValueName: *const u16,
            Reserved: u32,
            dwType: u32,
            lpData: *const u8,
            cbData: u32,
        ) -> LSTATUS;

        fn RegQueryValueExW(
            hKey: HKEY,
            lpValueName: *const u16,
            lpReserved: *mut u32,
            lpType: *mut u32,
            lpData: *mut u8,
            lpcbData: *mut u32,
        ) -> LSTATUS;

        fn RegDeleteValueW(hKey: HKEY, lpValueName: *const u16) -> LSTATUS;
        fn RegDeleteTreeW(hKey: HKEY, lpSubKey: *const u16) -> LSTATUS;
        fn RegCloseKey(hKey: HKEY) -> LSTATUS;
    }

    #[link(name = "shell32")]
    extern "system" {
        fn SHChangeNotify(
            wEventId: i32,
            uFlags: u32,
            dwItem1: *const core::ffi::c_void,
            dwItem2: *const core::ffi::c_void,
        );
    }

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    fn set_sz(subkey: &str, value_name: Option<&str>, data: &str) -> Result<(), String> {
        let subkey_w = to_wide(subkey);
        let mut hkey: HKEY = 0;
        let status = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                subkey_w.as_ptr(),
                0,
                ptr::null(),
                0,
                KEY_WRITE,
                ptr::null(),
                &mut hkey,
                ptr::null_mut(),
            )
        };
        if status != ERROR_SUCCESS {
            return Err(format!("RegCreateKeyExW('{}') failed with code {}", subkey, status));
        }

        let val_w = value_name.map(to_wide);
        let val_ptr = val_w.as_ref().map_or(ptr::null(), |v| v.as_ptr());
        let data_w = to_wide(data);
        let byte_len = (data_w.len() * 2) as u32;

        let set_status = unsafe {
            RegSetValueExW(
                hkey,
                val_ptr,
                0,
                REG_SZ,
                data_w.as_ptr() as *const u8,
                byte_len,
            )
        };
        unsafe { RegCloseKey(hkey) };

        if set_status != ERROR_SUCCESS {
            return Err(format!("RegSetValueExW('{}') failed with code {}", subkey, set_status));
        }
        Ok(())
    }

    fn get_sz(subkey: &str, value_name: Option<&str>) -> Option<String> {
        let subkey_w = to_wide(subkey);
        let mut hkey: HKEY = 0;
        let status = unsafe {
            RegOpenKeyExW(HKEY_CURRENT_USER, subkey_w.as_ptr(), 0, KEY_READ, &mut hkey)
        };
        if status != ERROR_SUCCESS {
            return None;
        }

        let val_w = value_name.map(to_wide);
        let val_ptr = val_w.as_ref().map_or(ptr::null(), |v| v.as_ptr());
        let mut reg_type: u32 = 0;
        let mut byte_len: u32 = 0;

        let q1 = unsafe {
            RegQueryValueExW(
                hkey,
                val_ptr,
                ptr::null_mut(),
                &mut reg_type,
                ptr::null_mut(),
                &mut byte_len,
            )
        };
        if q1 != ERROR_SUCCESS || byte_len == 0 {
            unsafe { RegCloseKey(hkey) };
            return None;
        }

        let mut buf: Vec<u16> = vec![0u16; (byte_len as usize).div_ceil(2)];
        let q2 = unsafe {
            RegQueryValueExW(
                hkey,
                val_ptr,
                ptr::null_mut(),
                &mut reg_type,
                buf.as_mut_ptr() as *mut u8,
                &mut byte_len,
            )
        };
        unsafe { RegCloseKey(hkey) };

        if q2 != ERROR_SUCCESS {
            return None;
        }
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        Some(String::from_utf16_lossy(&buf[..end]))
    }

    fn key_exists(subkey: &str) -> bool {
        let subkey_w = to_wide(subkey);
        let mut hkey: HKEY = 0;
        let status = unsafe {
            RegOpenKeyExW(HKEY_CURRENT_USER, subkey_w.as_ptr(), 0, KEY_READ, &mut hkey)
        };
        if status == ERROR_SUCCESS {
            unsafe { RegCloseKey(hkey) };
            true
        } else {
            false
        }
    }

    fn delete_value(subkey: &str, value_name: Option<&str>) {
        let subkey_w = to_wide(subkey);
        let mut hkey: HKEY = 0;
        let status = unsafe {
            RegOpenKeyExW(HKEY_CURRENT_USER, subkey_w.as_ptr(), 0, KEY_ALL_ACCESS, &mut hkey)
        };
        if status == ERROR_SUCCESS {
            let val_w = value_name.map(to_wide);
            let val_ptr = val_w.as_ref().map_or(ptr::null(), |v| v.as_ptr());
            unsafe {
                RegDeleteValueW(hkey, val_ptr);
                RegCloseKey(hkey);
            }
        }
    }

    fn delete_tree(subkey: &str) {
        let subkey_w = to_wide(subkey);
        unsafe {
            RegDeleteTreeW(HKEY_CURRENT_USER, subkey_w.as_ptr());
        }
    }

    fn notify_shell() {
        unsafe {
            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, ptr::null(), ptr::null());
        }
    }

    pub fn current_exe_string() -> String {
        std::env::current_exe()
            .map(|p| {
                let s = p.to_string_lossy().to_string();
                s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
            })
            .unwrap_or_default()
    }

    pub fn status() -> FileAssociationStatus {
        let exe_path = current_exe_string();
        let context_menu_linked = key_exists(r"Software\Classes\*\shell\OpenWithKunai");

        let extensions = SUPPORTED_EXTENSIONS
            .iter()
            .map(|spec| {
                let ext_key = format!(r"Software\Classes\.{}", spec.ext);
                let default_val = get_sz(&ext_key, None);
                let progids_key = format!(r"Software\Classes\.{}\OpenWithProgids", spec.ext);
                let in_progids = get_sz(&progids_key, Some(PROG_ID)).is_some();
                let linked = default_val.as_deref() == Some(PROG_ID) || in_progids;
                ExtensionAssociation {
                    extension: spec.ext.to_string(),
                    group: spec.group.to_string(),
                    description: spec.desc.to_string(),
                    linked,
                }
            })
            .collect();

        FileAssociationStatus {
            supported: true,
            exe_path,
            context_menu_linked,
            extensions,
        }
    }

    pub fn register(extensions: &[String], include_context_menu: bool) -> Result<FileAssociationStatus, String> {
        let exe = current_exe_string();
        if exe.is_empty() {
            return Err("Unable to determine Kunai executable path".to_string());
        }
        let open_cmd = format!("\"{}\" \"%1\"", exe);
        let icon_val = format!("\"{}\",0", exe);

        // Register Kunai.Editor ProgId under HKCU\Software\Classes (no admin needed)
        set_sz(&format!(r"Software\Classes\{}", PROG_ID), None, "Kunai Document")?;
        set_sz(&format!(r"Software\Classes\{}\DefaultIcon", PROG_ID), None, &icon_val)?;
        set_sz(
            &format!(r"Software\Classes\{}\shell\open\command", PROG_ID),
            None,
            &open_cmd,
        )?;

        for ext in extensions {
            let ext_key = format!(r"Software\Classes\.{}", ext);
            if let Some(prev) = get_sz(&ext_key, None) {
                if !prev.is_empty() && prev != PROG_ID && get_sz(BACKUP_ROOT, Some(ext)).is_none() {
                    let _ = set_sz(BACKUP_ROOT, Some(ext), &prev);
                }
            }
            set_sz(&ext_key, None, PROG_ID)?;
            set_sz(&format!(r"{}\OpenWithProgids", ext_key), Some(PROG_ID), "")?;
        }

        if include_context_menu {
            set_sz(r"Software\Classes\*\shell\OpenWithKunai", None, "Open with Kunai")?;
            set_sz(r"Software\Classes\*\shell\OpenWithKunai", Some("Icon"), &icon_val)?;
            set_sz(
                r"Software\Classes\*\shell\OpenWithKunai\command",
                None,
                &open_cmd,
            )?;

            set_sz(
                r"Software\Classes\Directory\shell\OpenWithKunai",
                None,
                "Open Folder in Kunai",
            )?;
            set_sz(
                r"Software\Classes\Directory\shell\OpenWithKunai",
                Some("Icon"),
                &icon_val,
            )?;
            set_sz(
                r"Software\Classes\Directory\shell\OpenWithKunai\command",
                None,
                &open_cmd,
            )?;

            set_sz(
                r"Software\Classes\Directory\Background\shell\OpenWithKunai",
                None,
                "Open Folder in Kunai",
            )?;
            set_sz(
                r"Software\Classes\Directory\Background\shell\OpenWithKunai",
                Some("Icon"),
                &icon_val,
            )?;
            set_sz(
                r"Software\Classes\Directory\Background\shell\OpenWithKunai\command",
                None,
                &format!("\"{}\" \"%V\"", exe),
            )?;
        }

        notify_shell();
        Ok(status())
    }

    pub fn unregister(extensions: &[String], remove_context_menu: bool) -> Result<FileAssociationStatus, String> {
        for ext in extensions {
            let ext_key = format!(r"Software\Classes\.{}", ext);
            delete_value(&format!(r"{}\OpenWithProgids", ext_key), Some(PROG_ID));
            if get_sz(&ext_key, None).as_deref() == Some(PROG_ID) {
                if let Some(prev) = get_sz(BACKUP_ROOT, Some(ext)) {
                    let _ = set_sz(&ext_key, None, &prev);
                    delete_value(BACKUP_ROOT, Some(ext));
                } else {
                    delete_value(&ext_key, None);
                }
            }
        }

        if remove_context_menu {
            delete_tree(r"Software\Classes\*\shell\OpenWithKunai");
            delete_tree(r"Software\Classes\Directory\shell\OpenWithKunai");
            delete_tree(r"Software\Classes\Directory\Background\shell\OpenWithKunai");
        }

        notify_shell();
        Ok(status())
    }
}

#[tauri::command]
pub fn get_file_association_status() -> FileAssociationStatus {
    #[cfg(windows)]
    {
        win_reg::status()
    }
    #[cfg(not(windows))]
    {
        FileAssociationStatus {
            supported: false,
            exe_path: String::new(),
            context_menu_linked: false,
            extensions: SUPPORTED_EXTENSIONS
                .iter()
                .map(|s| ExtensionAssociation {
                    extension: s.ext.to_string(),
                    group: s.group.to_string(),
                    description: s.desc.to_string(),
                    linked: false,
                })
                .collect(),
        }
    }
}

#[tauri::command]
pub fn register_file_associations(
    extensions: Vec<String>,
    include_context_menu: bool,
) -> Result<FileAssociationStatus, String> {
    let mut clean = Vec::with_capacity(extensions.len());
    for ext in extensions {
        clean.push(normalize_supported_extension(&ext)?);
    }
    #[cfg(windows)]
    {
        win_reg::register(&clean, include_context_menu)
    }
    #[cfg(not(windows))]
    {
        let _ = (clean, include_context_menu);
        Err("OS file association linking is currently supported on Windows.".to_string())
    }
}

#[tauri::command]
pub fn unregister_file_associations(
    extensions: Vec<String>,
    remove_context_menu: bool,
) -> Result<FileAssociationStatus, String> {
    let mut clean = Vec::with_capacity(extensions.len());
    for ext in extensions {
        clean.push(normalize_supported_extension(&ext)?);
    }
    #[cfg(windows)]
    {
        win_reg::unregister(&clean, remove_context_menu)
    }
    #[cfg(not(windows))]
    {
        let _ = (clean, remove_context_menu);
        Err("OS file association unlinking is currently supported on Windows.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_supported_extensions() {
        assert_eq!(normalize_supported_extension(".JSON").unwrap(), "json");
        assert_eq!(normalize_supported_extension("md").unwrap(), "md");
        assert_eq!(normalize_supported_extension(".pdf").unwrap(), "pdf");
        assert!(normalize_supported_extension("exe").is_err());
        assert!(normalize_supported_extension("json;calc").is_err());
        assert!(normalize_supported_extension("").is_err());
    }
}
