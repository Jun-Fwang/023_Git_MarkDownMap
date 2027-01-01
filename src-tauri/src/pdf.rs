//! Saving the document as PDF (PRD C-26): WebView2 prints the window to a file, with the
//! styles for paper (`@media print`), which show only the page made by `src/app/printPage.ts`.

use std::path::Path;
use tauri::WebviewWindow;
use tauri_plugin_fs::FsExt;

/// Prints the window to `path`, which the user has just picked in the save dialog.
#[tauri::command]
pub async fn save_pdf(window: WebviewWindow, path: String) -> Result<(), String> {
    let is_pdf = Path::new(&path).extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf"));
    if !is_pdf || !window.fs_scope().is_allowed(&path) {
        return Err(format!("not a picked PDF file: {path}"));
    }
    print_to(window, path).await
}

#[cfg(windows)]
async fn print_to(window: WebviewWindow, path: String) -> Result<(), String> {
    use std::sync::{Arc, Mutex};
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2_7, ICoreWebView2Environment6};
    use webview2_com::PrintToPdfCompletedHandler;
    use windows_core::{HSTRING, Interface};

    /// A4 and its margins, in inches.
    const PAGE: (f64, f64) = (8.27, 11.69);
    const MARGIN: f64 = 0.7;
    const NOT_WRITTEN: &str = "파일을 쓰지 못했습니다. 그 PDF가 다른 프로그램에서 열려 있으면 닫고 다시 해 주세요";

    let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
    let tx = Arc::new(Mutex::new(Some(tx)));
    let answer = move |result| {
        if let Some(tx) = tx.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = tx.send(result);
        }
    };
    let done = answer.clone();
    window
        .with_webview(move |webview| {
            let start = || -> windows_core::Result<()> {
                unsafe {
                    let settings = webview.environment().cast::<ICoreWebView2Environment6>()?.CreatePrintSettings()?;
                    settings.SetPageWidth(PAGE.0)?;
                    settings.SetPageHeight(PAGE.1)?;
                    settings.SetMarginTop(MARGIN)?;
                    settings.SetMarginBottom(MARGIN)?;
                    settings.SetMarginLeft(MARGIN)?;
                    settings.SetMarginRight(MARGIN)?;
                    settings.SetShouldPrintBackgrounds(true)?;
                    settings.SetShouldPrintHeaderAndFooter(false)?;
                    let handler = PrintToPdfCompletedHandler::create(Box::new(move |error, written| {
                        done(match error {
                            Ok(()) if written => Ok(()),
                            _ => Err(NOT_WRITTEN.into()),
                        });
                        Ok(())
                    }));
                    let page = webview.controller().CoreWebView2()?.cast::<ICoreWebView2_7>()?;
                    page.PrintToPdf(&HSTRING::from(path), &settings, &handler)
                }
            };
            if let Err(e) = start() {
                answer(Err(e.to_string()));
            }
        })
        .map_err(|e| e.to_string())?;
    rx.await.map_err(|_| NOT_WRITTEN.to_string())?
}

#[cfg(not(windows))]
async fn print_to(_window: WebviewWindow, _path: String) -> Result<(), String> {
    Err("only on Windows".into())
}
