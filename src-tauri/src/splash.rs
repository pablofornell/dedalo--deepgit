//! The start: a wide banner (`splash.html`) until the main window has something to show.
//!
//! The main window is hidden at first (`tauri.conf.json`). Its UI calls `window_ready` when the workspace is loaded:
//! then the main window comes into view and the banner goes. The UI is never lost behind the banner: after `LIMIT`
//! the main window comes in any case.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use tauri::webview::{Color, PageLoadEvent};
use tauri::{App, AppHandle, LogicalSize, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_window_state::AppHandleExt;

pub const LABEL: &str = "splash";
/// The banner is in view at least this long. A window that only flashes looks like a fault.
const LEAST: Duration = Duration::from_millis(1600);
/// The longest wait for the UI. The graph of the banner (`src/splash/main.ts`) has enough commits for it.
const LIMIT: Duration = Duration::from_secs(15);

#[derive(Default)]
pub struct Splash {
    /// When the page of the banner was loaded.
    painted: Mutex<Option<Instant>>,
    /// Did the main window come into view?
    over: AtomicBool,
    /// The file with the size and position of the main window, and its content at the start.
    remembered: OnceLock<(PathBuf, Option<Vec<u8>>)>,
}

impl Splash {
    pub fn is_over(&self) -> bool {
        self.over.load(Ordering::Acquire)
    }

    /// Call it at the exit, after the window-state plugin wrote its file. A main window that never came into view has
    /// no size that the user chose, so the file gets back the content from before.
    pub fn at_exit(&self) {
        if self.is_over() {
            return;
        }
        let result = match self.remembered.get() {
            Some((path, Some(content))) => std::fs::write(path, content),
            Some((path, None)) if path.exists() => std::fs::remove_file(path),
            _ => Ok(()),
        };
        if let Err(e) = result {
            tracing::warn!("cannot restore the saved window size: {e}");
        }
    }
}

/// The background of the page of the main window (`index.html`). The window has this colour until its first frame is there.
fn background(light: bool) -> Color {
    if light {
        Color(0xe9, 0xea, 0xee, 255)
    } else {
        Color(0x19, 0x1a, 0x1c, 255)
    }
}

/// The size in logical pixels: the shape of a cinema screen. It fits a small or an upright screen.
fn size(screen_width: f64) -> LogicalSize<f64> {
    let width = (screen_width * 0.9).min(960.0).round();
    LogicalSize::new(width, (width / 2.39).round())
}

fn screen_width(app: &App) -> Option<f64> {
    // Wayland has no primary monitor.
    let primary = app.primary_monitor().ok().flatten();
    let monitor = primary.or_else(|| app.available_monitors().ok()?.into_iter().next())?;
    Some(
        monitor
            .size()
            .to_logical::<f64>(monitor.scale_factor())
            .width,
    )
}

/// Shows the banner. Call it in `setup`, with `Splash` in the managed state.
pub fn open(app: &App) {
    if let Ok(dir) = app.path().app_config_dir() {
        let path = dir.join(app.handle().filename());
        let content = std::fs::read(&path).ok();
        let _ = app.state::<Splash>().remembered.set((path, content));
    }
    let size = size(screen_width(app).unwrap_or(1920.0));
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("splash.html".into()))
        .title("DeepGit")
        .inner_size(size.width, size.height)
        .center()
        .decorations(false)
        .resizable(false)
        .maximizable(false)
        .skip_taskbar(true)
        .background_color(background(false))
        .on_page_load(|window, page| {
            if page.event() == PageLoadEvent::Finished {
                let splash = window.state::<Splash>();
                splash
                    .painted
                    .lock()
                    .unwrap()
                    .get_or_insert_with(Instant::now);
            }
        })
        .build();
    let handle = app.handle().clone();
    match window {
        Ok(window) => {
            let handle = handle.clone();
            window.on_window_event(move |event| {
                // The user closes the app (Alt+F4). Without this, the main window would still come.
                if let tauri::WindowEvent::CloseRequested { .. } = event {
                    handle.exit(0);
                }
            });
        }
        Err(e) => {
            tracing::warn!("no start banner: {e}");
            return show_main(&handle, false);
        }
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(LIMIT).await;
        if !handle.state::<Splash>().is_over() {
            tracing::warn!("the UI was not ready after {LIMIT:?}");
            show_main(&handle, false);
        }
    });
}

/// The main window takes the place of the banner. Only the first call does something.
fn show_main(app: &AppHandle, light: bool) {
    if app.state::<Splash>().over.swap(true, Ordering::AcqRel) {
        return;
    }
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.set_background_color(Some(background(light)));
        let _ = main.show();
        let _ = main.set_focus();
    }
    // After `show`: the app ends when its last window goes. `destroy` sends no `CloseRequested`.
    if let Some(splash) = app.get_webview_window(LABEL) {
        let _ = splash.destroy();
    }
}

/// The UI has something to show, in its light or dark theme. Safe to call more than one time.
#[tauri::command]
pub async fn window_ready(
    app: AppHandle,
    splash: State<'_, Splash>,
    light: bool,
) -> Result<(), String> {
    if !splash.is_over() {
        let since = splash.painted.lock().unwrap().unwrap_or_else(Instant::now);
        tokio::time::sleep(LEAST.saturating_sub(since.elapsed())).await;
        show_main(&app, light);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_exit_during_the_banner_keeps_the_saved_window() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("window-state.json");
        let exit = |before: Option<&str>, over: bool| {
            let splash = Splash::default();
            let before = before.map(|text| text.as_bytes().to_vec());
            splash.remembered.set((path.clone(), before)).unwrap();
            splash.over.store(over, Ordering::Release);
            std::fs::write(&path, "new").unwrap();
            splash.at_exit();
            std::fs::read_to_string(&path).ok()
        };
        assert_eq!(exit(Some("old"), false).as_deref(), Some("old"));
        assert_eq!(exit(None, false), None, "the first start");
        assert_eq!(exit(Some("old"), true).as_deref(), Some("new"));
    }

    #[test]
    fn the_banner_fits_the_screen() {
        let on = |width| (size(width).width, size(width).height);
        assert_eq!(on(1920.0), (960.0, 402.0));
        assert_eq!(on(1280.0), (960.0, 402.0));
        assert_eq!(on(800.0), (720.0, 301.0), "upright");
    }
}
