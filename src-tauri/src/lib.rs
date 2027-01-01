mod github;
mod pdf;

use percent_encoding::percent_decode_str;
use std::fs::OpenOptions;
use std::io::{ErrorKind, Write};
use std::path::Path;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri_plugin_fs::FsExt;

const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif"];

fn is_image(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| IMAGE_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

/// Bytes of an image that a markdown file shows (PRD P-16). Images can sit next to the
/// file, in a sibling folder or anywhere the markdown points, so this is not limited to
/// the folders the user opened; it reads image files only.
#[tauri::command]
fn read_image(path: String) -> Result<Response, String> {
    if !is_image(Path::new(&path)) {
        return Err(format!("not an image: {path}"));
    }
    std::fs::read(&path).map(Response::new).map_err(|e| e.to_string())
}

/// Writes an image pasted or dropped on the mind map (PRD M-17) into the `images` folder
/// next to a markdown file, and returns the file name used. Only next to a markdown file
/// the app may already read, only image files, and never over an existing file.
#[tauri::command]
fn save_image(app: tauri::AppHandle, request: Request<'_>) -> Result<String, String> {
    let header = |key: &str| -> Result<String, String> {
        let value = request.headers().get(key).ok_or("missing header")?;
        let text = value.to_str().map_err(|e| e.to_string())?;
        let decoded = percent_decode_str(text).decode_utf8().map_err(|e| e.to_string())?;
        Ok(decoded.into_owned())
    };
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("no image data".into());
    };
    let doc = header("x-doc")?;
    let is_markdown = Path::new(&doc)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| ["md", "markdown"].contains(&e.to_ascii_lowercase().as_str()));
    if !is_markdown || !app.fs_scope().is_allowed(&doc) {
        return Err(format!("not an open markdown file: {doc}"));
    }
    write_new_image(Path::new(&doc), &header("x-name")?, bytes)
}

fn write_new_image(doc: &Path, name: &str, bytes: &[u8]) -> Result<String, String> {
    let file = Path::new(name);
    // A bare file name: no folders, drives or streams (`a.png:x`).
    if name.contains(['/', '\\', ':']) || !is_image(file) {
        return Err(format!("not an image name: {name}"));
    }
    let dir = doc.parent().ok_or("no folder")?.join("images");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stem = file.file_stem().and_then(|s| s.to_str()).unwrap_or("image");
    let ext = file.extension().and_then(|s| s.to_str()).unwrap_or("png");
    for n in 1..10_000 {
        let free = if n == 1 { name.to_string() } else { format!("{stem}-{n}.{ext}") };
        match OpenOptions::new().write(true).create_new(true).open(dir.join(&free)) {
            Ok(mut out) => {
                return out.write_all(bytes).map(|_| free).map_err(|e| e.to_string());
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("too many images with this name".into())
}

/// Explorer "up" button (PRD C-13): the folder above an open folder becomes readable and
/// is returned. Only for a folder the app may already read; None at the top of a drive.
#[tauri::command]
fn allow_parent_folder(app: tauri::AppHandle, path: String) -> Result<Option<String>, String> {
    let scope = app.fs_scope();
    if !scope.is_allowed(&path) {
        return Err(format!("not an open folder: {path}"));
    }
    let Some(parent) = Path::new(&path).parent().filter(|p| !p.as_os_str().is_empty()) else {
        return Ok(None);
    };
    if !parent.is_dir() {
        return Ok(None);
    }
    scope.allow_directory(parent, true).map_err(|e| e.to_string())?;
    Ok(Some(parent.to_string_lossy().into_owned()))
}

/// Whether this is the portable exe rather than an installed copy. The installer leaves
/// `uninstall.exe` next to the app; the portable exe has none. Auto update runs the
/// installer, which would add an installed copy instead of updating the portable one,
/// so the portable exe skips it (MarkDownMap_Run.bat fetches the latest version instead).
#[tauri::command]
fn is_portable() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| !dir.join("uninstall.exe").exists()))
        .unwrap_or(false)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        // After fs: restores the folders/files the user granted in earlier sessions
        // (picked in a dialog or dropped on the window), so the last workspace reopens.
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        // Checks GitHub Releases for a newer version (latest.json, signed).
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(github::Github::new())
        .invoke_handler(tauri::generate_handler![
            read_image,
            save_image,
            allow_parent_folder,
            is_portable,
            github::gh_login_start,
            github::gh_login_poll,
            github::gh_account,
            github::gh_logout,
            github::gh_repos,
            github::gh_folder,
            github::gh_head,
            github::gh_tree,
            github::gh_blob,
            github::notes_list,
            github::notes_receive,
            github::notes_write,
            github::notes_trash,
            github::notes_send,
            pdf::save_pdf
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::write_new_image;

    #[test]
    fn images_get_free_names_and_stay_in_their_folder() {
        let dir = std::env::temp_dir().join(format!("markdownmap-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let doc = dir.join("a.md");
        assert_eq!(write_new_image(&doc, "p.png", b"1").unwrap(), "p.png");
        assert_eq!(write_new_image(&doc, "p.png", b"2").unwrap(), "p-2.png");
        assert_eq!(std::fs::read(dir.join("images/p.png")).unwrap(), b"1");
        for bad in ["../p.png", "..\\p.png", "C:p.png", "p.png:x.png", "p.exe", "p", ""] {
            assert!(write_new_image(&doc, bad, b"x").is_err(), "{bad}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
