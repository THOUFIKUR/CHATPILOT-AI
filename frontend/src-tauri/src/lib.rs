#[cfg(target_os = "windows")]
mod windows_companion;

#[cfg(target_os = "windows")]
use std::sync::atomic::Ordering;
#[cfg(target_os = "windows")]
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, WindowEvent,
};

#[cfg(not(target_os = "windows"))]
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsListenerStatus {
    pub running: bool,
    pub access_status: String,
    pub configured: bool,
    pub notifications_processed: u64,
    pub replies_sent: u64,
    pub last_error: Option<String>,
}

#[cfg(target_os = "windows")]
#[tauri::command]
async fn set_windows_companion_config(
    api_base_url: String,
    device_id: Option<String>,
    device_token: Option<String>,
    access_token: Option<String>,
    state: tauri::State<'_, windows_companion::WindowsCompanionState>,
) -> Result<(), String> {
    state
        .set_config(api_base_url, device_id, device_token, access_token)
        .await;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn set_windows_companion_config(
    _api_base_url: String,
    _device_id: Option<String>,
    _device_token: Option<String>,
    _access_token: Option<String>,
) -> Result<(), String> {
    Err("Windows companion is only supported on Windows".to_string())
}

#[cfg(target_os = "windows")]
#[tauri::command]
async fn get_windows_listener_status(
    state: tauri::State<'_, windows_companion::WindowsCompanionState>,
) -> Result<windows_companion::WindowsListenerStatus, String> {
    Ok(state.get_status().await)
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn get_windows_listener_status() -> Result<WindowsListenerStatus, String> {
    Ok(WindowsListenerStatus {
        running: false,
        access_status: "unsupported".to_string(),
        configured: false,
        notifications_processed: 0,
        replies_sent: 0,
        last_error: Some("Windows companion is only supported on Windows".to_string()),
    })
}

#[cfg(target_os = "windows")]
#[tauri::command]
async fn send_whatsapp_reply(
    contact_name: Option<String>,
    phone: Option<String>,
    reply_text: String,
) -> Result<(), String> {
    windows_companion::send_whatsapp_reply_internal(contact_name, phone, reply_text).await
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn send_whatsapp_reply(
    _contact_name: Option<String>,
    _phone: Option<String>,
    _reply_text: String,
) -> Result<(), String> {
    Err("Windows WhatsApp sender is only supported on Windows".to_string())
}

#[cfg(target_os = "windows")]
#[tauri::command]
fn get_autostart_enabled() -> Result<bool, String> {
    windows_companion::get_autostart_enabled_internal()
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn get_autostart_enabled() -> Result<bool, String> {
    Ok(false)
}

#[cfg(target_os = "windows")]
#[tauri::command]
fn set_autostart_enabled(enabled: bool) -> Result<(), String> {
    windows_companion::set_autostart_enabled_internal(enabled)
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn set_autostart_enabled(_enabled: bool) -> Result<(), String> {
    Err("Windows autostart is only supported on Windows".to_string())
}

#[cfg(target_os = "windows")]
fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            #[cfg(target_os = "windows")]
            {
                let companion_state = windows_companion::WindowsCompanionState::new();
                windows_companion::start_notification_listener(&companion_state);
                app.manage(companion_state);

                let open_item =
                    MenuItem::with_id(app, "open", "Open ChatPilot AI", true, None::<&str>)?;
                let quit_item =
                    MenuItem::with_id(app, "quit", "Quit ChatPilot AI", true, None::<&str>)?;
                let tray_menu = Menu::with_items(app, &[&open_item, &quit_item])?;

                let mut tray_builder = TrayIconBuilder::new()
                    .menu(&tray_menu)
                    .tooltip("ChatPilot AI")
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, event| match event.id.as_ref() {
                        "open" => show_main_window(app),
                        "quit" => {
                            if let Some(state) =
                                app.try_state::<windows_companion::WindowsCompanionState>()
                            {
                                state.allow_exit.store(true, Ordering::SeqCst);
                            }
                            app.exit(0);
                        }
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = event
                        {
                            show_main_window(tray.app_handle());
                        }
                    });

                if let Some(icon) = app.default_window_icon() {
                    tray_builder = tray_builder.icon(icon.clone());
                }

                tray_builder.build(app)?;
            }

            Ok(())
        })
        .on_window_event(|_window, _event| {
            #[cfg(target_os = "windows")]
            if let WindowEvent::CloseRequested { api, .. } = _event {
                let allow_exit = _window
                    .app_handle()
                    .try_state::<windows_companion::WindowsCompanionState>()
                    .map(|s| s.allow_exit.load(Ordering::SeqCst))
                    .unwrap_or(false);
                if !allow_exit {
                    api.prevent_close();
                    let _ = _window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            set_windows_companion_config,
            get_windows_listener_status,
            send_whatsapp_reply,
            get_autostart_enabled,
            set_autostart_enabled,
        ]);

    builder
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
