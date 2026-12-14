use std::collections::{HashSet, VecDeque};
use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::RwLock;

use windows::core::{w, HSTRING, PCWSTR};
use windows::Foundation::IAsyncOperation;
use windows::UI::Notifications::Management::{
    UserNotificationListener, UserNotificationListenerAccessStatus,
};
use windows::UI::Notifications::NotificationKinds;
use windows::Win32::Foundation::{GlobalFree, HGLOBAL, HWND, LPARAM, BOOL};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard, SetClipboardData,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::System::Registry::{
    RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW, HKEY,
    HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_SZ,
};
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, OpenInputDesktop, DESKTOP_CONTROL_FLAGS, DESKTOP_SWITCHDESKTOP,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY,
    VK_CONTROL, VK_RETURN, VK_V,
};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetForegroundWindow, GetWindowTextLengthW, GetWindowTextW, IsWindowVisible,
    SetForegroundWindow, ShowWindow, SW_RESTORE, SW_SHOWNORMAL,
};

const CF_UNICODETEXT_ID: u32 = 13;
const RUN_KEY_PATH: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
const AUTOSTART_VALUE_NAME: PCWSTR = w!("ChatPilot AI");
const MAX_SEEN_IDS: usize = 2000;

#[derive(Debug, Clone, Default)]
pub struct CompanionConfig {
    pub api_base_url: String,
    pub device_id: Option<String>,
    pub device_token: Option<String>,
    pub access_token: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsListenerStatus {
    pub running: bool,
    pub access_status: String,
    pub configured: bool,
    pub notifications_processed: u64,
    pub replies_sent: u64,
    pub last_error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct WebhookResponse {
    #[serde(default)]
    should_reply: bool,
    reply_text: Option<String>,
    phone_number: Option<String>,
    contact_name: Option<String>,
    reply_delay_seconds: Option<f64>,
}

struct ListenerStats {
    running: bool,
    access_status: String,
    notifications_processed: u64,
    replies_sent: u64,
    last_error: Option<String>,
}

pub struct WindowsCompanionState {
    pub config: Arc<RwLock<CompanionConfig>>,
    stats: Arc<RwLock<ListenerStats>>,
    pub allow_exit: Arc<AtomicBool>,
}

impl WindowsCompanionState {
    pub fn new() -> Self {
        Self {
            config: Arc::new(RwLock::new(CompanionConfig::default())),
            stats: Arc::new(RwLock::new(ListenerStats {
                running: false,
                access_status: "pending".to_string(),
                notifications_processed: 0,
                replies_sent: 0,
                last_error: None,
            })),
            allow_exit: Arc::new(AtomicBool::new(false)),
        }
    }

    pub async fn set_config(
        &self,
        api_base_url: String,
        device_id: Option<String>,
        device_token: Option<String>,
        access_token: Option<String>,
    ) {
        let mut cfg = self.config.write().await;
        cfg.api_base_url = api_base_url.trim().trim_end_matches('/').to_string();
        cfg.device_id = device_id.filter(|s| !s.trim().is_empty());
        cfg.device_token = device_token.filter(|s| !s.trim().is_empty());
        cfg.access_token = access_token.filter(|s| !s.trim().is_empty());
    }

    pub async fn get_status(&self) -> WindowsListenerStatus {
        let cfg = self.config.read().await;
        let stats = self.stats.read().await;
        let has_auth = cfg.access_token.is_some()
            || (cfg.device_id.is_some() && cfg.device_token.is_some());
        WindowsListenerStatus {
            running: stats.running,
            access_status: stats.access_status.clone(),
            configured: !cfg.api_base_url.is_empty() && has_auth,
            notifications_processed: stats.notifications_processed,
            replies_sent: stats.replies_sent,
            last_error: stats.last_error.clone(),
        }
    }
}

fn to_wide_null(s: &str) -> Vec<u16> {
    OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn format_access_status(status: UserNotificationListenerAccessStatus) -> &'static str {
    match status {
        UserNotificationListenerAccessStatus::Allowed => "allowed",
        UserNotificationListenerAccessStatus::Denied => "denied",
        UserNotificationListenerAccessStatus::Unspecified => "unspecified",
        _ => "unknown",
    }
}

#[derive(Debug, Clone)]
struct CapturedWhatsAppToast {
    id: u32,
    sender: String,
    message: String,
}

fn poll_whatsapp_toasts_blocking(
    seed_only: bool,
    seen_ids: &mut HashSet<u32>,
    seen_order: &mut VecDeque<u32>,
) -> Result<(String, Vec<CapturedWhatsAppToast>), String> {
    let listener = UserNotificationListener::Current()
        .map_err(|e| format!("UserNotificationListener::Current failed: {e}"))?;

    let access_op: IAsyncOperation<UserNotificationListenerAccessStatus> = listener
        .RequestAccessAsync()
        .map_err(|e| format!("RequestAccessAsync failed: {e}"))?;
    let access_status = access_op
        .get()
        .map_err(|e| format!("RequestAccessAsync::get failed: {e}"))?;
    let access_str = format_access_status(access_status).to_string();

    if access_status != UserNotificationListenerAccessStatus::Allowed {
        return Ok((access_str, Vec::new()));
    }

    let notif_op = listener
        .GetNotificationsAsync(NotificationKinds::Toast)
        .map_err(|e| format!("GetNotificationsAsync failed: {e}"))?;
    let notifications = notif_op
        .get()
        .map_err(|e| format!("GetNotificationsAsync::get failed: {e}"))?;

    let count = notifications.Size().unwrap_or(0);
    let mut captured = Vec::new();

    for i in 0..count {
        let Ok(notif) = notifications.GetAt(i) else {
            continue;
        };
        let Ok(id) = notif.Id() else {
            continue;
        };

        if seen_ids.contains(&id) {
            continue;
        }

        // Record ID as seen so we never reprocess it
        seen_ids.insert(id);
        seen_order.push_back(id);
        while seen_order.len() > MAX_SEEN_IDS {
            if let Some(old) = seen_order.pop_front() {
                seen_ids.remove(&old);
            }
        }

        if seed_only {
            continue;
        }

        // Filter for WhatsApp by AppUserModelId or DisplayName
        let mut is_whatsapp = false;
        if let Ok(app_info) = notif.AppInfo() {
            if let Ok(aumid) = app_info.AppUserModelId() {
                if aumid.to_string().to_lowercase().contains("whatsapp") {
                    is_whatsapp = true;
                }
            }
            if !is_whatsapp {
                if let Ok(display_info) = app_info.DisplayInfo() {
                    if let Ok(display_name) = display_info.DisplayName() {
                        if display_name.to_string().to_lowercase().contains("whatsapp") {
                            is_whatsapp = true;
                        }
                    }
                }
            }
        }

        if !is_whatsapp {
            continue;
        }

        // Extract ToastGeneric text elements
        let Ok(inner) = notif.Notification() else {
            continue;
        };
        let Ok(visual) = inner.Visual() else {
            continue;
        };
        let Ok(binding) = visual.GetBinding(&HSTRING::from("ToastGeneric")) else {
            continue;
        };
        let Ok(text_elements) = binding.GetTextElements() else {
            continue;
        };

        let elem_count = text_elements.Size().unwrap_or(0);
        let mut lines = Vec::new();
        for j in 0..elem_count {
            if let Ok(el) = text_elements.GetAt(j) {
                if let Ok(txt) = el.Text() {
                    let s = txt.to_string().trim().to_string();
                    if !s.is_empty() {
                        lines.push(s);
                    }
                }
            }
        }

        if lines.is_empty() {
            continue;
        }

        let sender = lines[0].clone();
        let message = if lines.len() > 1 {
            lines[1..].join("\n")
        } else {
            String::new()
        };

        if message.is_empty() {
            continue;
        }

        captured.push(CapturedWhatsAppToast {
            id,
            sender,
            message,
        });
    }

    Ok((access_str, captured))
}

pub fn start_notification_listener(state: &WindowsCompanionState) {
    let config = Arc::clone(&state.config);
    let stats = Arc::clone(&state.stats);

    tauri::async_runtime::spawn(async move {
        {
            let mut s = stats.write().await;
            s.running = true;
        }

        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        let seen_ids = Arc::new(std::sync::Mutex::new(HashSet::<u32>::new()));
        let seen_order = Arc::new(std::sync::Mutex::new(VecDeque::<u32>::new()));
        let mut first_poll = true;

        let mut interval = tokio::time::interval(Duration::from_millis(500));
        loop {
            interval.tick().await;

            let seed_only = first_poll;
            let seen_ids_clone = Arc::clone(&seen_ids);
            let seen_order_clone = Arc::clone(&seen_order);

            let poll_res = tokio::task::spawn_blocking(move || {
                let mut ids = seen_ids_clone.lock().unwrap();
                let mut order = seen_order_clone.lock().unwrap();
                poll_whatsapp_toasts_blocking(seed_only, &mut ids, &mut order)
            })
            .await;

            let toasts = match poll_res {
                Ok(Ok((access_str, items))) => {
                    let mut s = stats.write().await;
                    s.access_status = access_str.clone();
                    if access_str == "allowed" {
                        s.last_error = None;
                        first_poll = false;
                    }
                    items
                }
                Ok(Err(err)) => {
                    let mut s = stats.write().await;
                    s.access_status = "error".to_string();
                    s.last_error = Some(err.clone());
                    log::warn!("[windows_companion] Toast listener error: {}", err);
                    // Back off slightly on listener error before next poll
                    tokio::time::sleep(Duration::from_secs(3)).await;
                    continue;
                }
                Err(join_err) => {
                    log::warn!("[windows_companion] Toast poll task panicked: {}", join_err);
                    continue;
                }
            };

            if toasts.is_empty() {
                continue;
            }

            let cfg = config.read().await.clone();
            if cfg.api_base_url.is_empty()
                || (cfg.access_token.is_none()
                    && (cfg.device_id.is_none() || cfg.device_token.is_none()))
            {
                continue;
            }

            let webhook_url = format!("{}/api/webhooks/whatsapp", cfg.api_base_url);

            for toast in toasts {
                {
                    let mut s = stats.write().await;
                    s.notifications_processed += 1;
                }

                let payload = serde_json::json!({
                    "sender": toast.sender,
                    "title": toast.sender,
                    "message": toast.message,
                    "source": "windows_notification_listener",
                    "platform": "windows",
                    "is_group": false,
                    "has_native_reply_action": false,
                    "notification_id": toast.id,
                });

                let mut req = client.post(&webhook_url).json(&payload);
                if let (Some(did), Some(dtok)) = (&cfg.device_id, &cfg.device_token) {
                    req = req.header("X-Device-Id", did).header("X-Device-Token", dtok);
                }
                if let Some(token) = &cfg.access_token {
                    req = req.header("Authorization", format!("Bearer {}", token));
                }

                match req.send().await {
                    Ok(resp) => {
                        if !resp.status().is_success() {
                            let status = resp.status();
                            let body = resp.text().await.unwrap_or_default();
                            let err_msg = format!("Webhook HTTP {}: {}", status, body);
                            log::warn!("[windows_companion] {}", err_msg);
                            stats.write().await.last_error = Some(err_msg);
                            continue;
                        }

                        match resp.json::<WebhookResponse>().await {
                            Ok(parsed) => {
                                if parsed.should_reply {
                                    if let Some(reply_text) = parsed.reply_text.filter(|t| !t.trim().is_empty()) {
                                        let delay = parsed.reply_delay_seconds.unwrap_or(0.0);
                                        if delay > 0.0 {
                                            tokio::time::sleep(Duration::from_secs_f64(delay)).await;
                                        }
                                        let contact = parsed.contact_name.or(Some(toast.sender.clone()));
                                        let phone = parsed.phone_number;
                                        match send_whatsapp_reply_internal(contact, phone, reply_text).await {
                                            Ok(()) => {
                                                let mut s = stats.write().await;
                                                s.replies_sent += 1;
                                                s.last_error = None;
                                            }
                                            Err(send_err) => {
                                                log::warn!("[windows_companion] Auto-reply failed: {}", send_err);
                                                stats.write().await.last_error = Some(send_err);
                                            }
                                        }
                                    }
                                }
                            }
                            Err(e) => {
                                log::warn!("[windows_companion] Failed to parse webhook JSON: {}", e);
                            }
                        }
                    }
                    Err(e) => {
                        let err_msg = format!("Webhook request failed: {}", e);
                        log::warn!("[windows_companion] {}", err_msg);
                        stats.write().await.last_error = Some(err_msg);
                    }
                }
            }
        }
    });
}

fn ensure_input_desktop_unlocked() -> Result<(), String> {
    unsafe {
        let hdesk = OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_SWITCHDESKTOP)
            .map_err(|_| "Desktop is locked or input desktop unavailable; aborting WhatsApp send safely.".to_string())?;
        if hdesk.is_invalid() {
            return Err("Input desktop handle invalid; aborting WhatsApp send safely.".to_string());
        }
        let _ = CloseDesktop(hdesk);

        let fg = GetForegroundWindow();
        if fg.0.is_null() {
            return Err("No foreground window detected (desktop may be locked); aborting WhatsApp send safely.".to_string());
        }
    }
    Ok(())
}

fn open_clipboard_with_retry() -> Result<(), String> {
    for _ in 0..6 {
        unsafe {
            if OpenClipboard(None).is_ok() {
                return Ok(());
            }
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    Err("Failed to open Windows clipboard".to_string())
}

fn get_clipboard_text() -> Option<String> {
    if open_clipboard_with_retry().is_err() {
        return None;
    }
    let result = unsafe {
        let handle = match GetClipboardData(CF_UNICODETEXT_ID) {
            Ok(h) => HGLOBAL(h.0),
            Err(_) => {
                let _ = CloseClipboard();
                return None;
            }
        };
        if handle.0.is_null() {
            let _ = CloseClipboard();
            return None;
        }
        let ptr = GlobalLock(handle) as *const u16;
        if ptr.is_null() {
            let _ = CloseClipboard();
            return None;
        }
        let mut len = 0usize;
        while *ptr.add(len) != 0 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(ptr, len);
        let text = String::from_utf16_lossy(slice);
        let _ = GlobalUnlock(handle);
        let _ = CloseClipboard();
        Some(text)
    };
    result
}

fn set_clipboard_text(text: &str) -> Result<(), String> {
    let wide = to_wide_null(text);
    let byte_len = wide.len() * std::mem::size_of::<u16>();

    open_clipboard_with_retry()?;
    unsafe {
        if EmptyClipboard().is_err() {
            let _ = CloseClipboard();
            return Err("Failed to empty clipboard".to_string());
        }
        let hmem = GlobalAlloc(GMEM_MOVEABLE, byte_len)
            .map_err(|e| {
                let _ = CloseClipboard();
                format!("GlobalAlloc failed: {e}")
            })?;
        let ptr = GlobalLock(hmem) as *mut u16;
        if ptr.is_null() {
            let _ = GlobalFree(hmem);
            let _ = CloseClipboard();
            return Err("GlobalLock failed".to_string());
        }
        std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
        let _ = GlobalUnlock(hmem);

        if SetClipboardData(CF_UNICODETEXT_ID, windows::Win32::Foundation::HANDLE(hmem.0)).is_err() {
            let _ = GlobalFree(hmem);
            let _ = CloseClipboard();
            return Err("SetClipboardData failed".to_string());
        }
        let _ = CloseClipboard();
    }
    Ok(())
}

fn get_window_title(hwnd: HWND) -> String {
    unsafe {
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return String::new();
        }
        let mut buf = vec![0u16; (len + 1) as usize];
        let copied = GetWindowTextW(hwnd, &mut buf);
        String::from_utf16_lossy(&buf[..copied as usize])
    }
}

struct EnumSearch {
    target_hwnd: Option<HWND>,
}

unsafe extern "system" fn enum_whatsapp_window_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    if !unsafe { IsWindowVisible(hwnd).as_bool() } {
        return BOOL(1);
    }
    let title = get_window_title(hwnd);
    if title.to_lowercase().contains("whatsapp") {
        let state = unsafe { &mut *(lparam.0 as *mut EnumSearch) };
        state.target_hwnd = Some(hwnd);
        return BOOL(0);
    }
    BOOL(1)
}

fn find_whatsapp_window() -> Option<HWND> {
    let mut search = EnumSearch { target_hwnd: None };
    unsafe {
        let _ = EnumWindows(
            Some(enum_whatsapp_window_proc),
            LPARAM(&mut search as *mut EnumSearch as isize),
        );
    }
    search.target_hwnd
}

fn is_whatsapp_foreground() -> bool {
    let fg = unsafe { GetForegroundWindow() };
    if fg.0.is_null() {
        return false;
    }
    get_window_title(fg).to_lowercase().contains("whatsapp")
}

fn focus_whatsapp_window(phone: Option<&str>) -> Result<(), String> {
    if let Some(raw_phone) = phone {
        let digits: String = raw_phone.chars().filter(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() {
            let uri = format!("whatsapp://send?phone={}", digits);
            let wide_uri = to_wide_null(&uri);
            let res = unsafe {
                ShellExecuteW(
                    None,
                    w!("open"),
                    PCWSTR(wide_uri.as_ptr()),
                    None,
                    None,
                    SW_SHOWNORMAL,
                )
            };
            if (res.0 as isize) <= 32 {
                return Err(format!("Failed to launch WhatsApp URI (code {})", res.0 as isize));
            }
            // Wait up to 2.5s for WhatsApp to become foreground
            for _ in 0..25 {
                if is_whatsapp_foreground() {
                    std::thread::sleep(Duration::from_millis(450));
                    return Ok(());
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            if let Some(hwnd) = find_whatsapp_window() {
                unsafe {
                    let _ = ShowWindow(hwnd, SW_RESTORE);
                    let _ = SetForegroundWindow(hwnd);
                }
                std::thread::sleep(Duration::from_millis(350));
                if is_whatsapp_foreground() {
                    return Ok(());
                }
            }
            return Err("WhatsApp window did not come to foreground after launching URI".to_string());
        }
    }

    let hwnd = find_whatsapp_window()
        .ok_or_else(|| "WhatsApp Desktop window not found. Please open WhatsApp Desktop.".to_string())?;
    unsafe {
        let _ = ShowWindow(hwnd, SW_RESTORE);
        let _ = SetForegroundWindow(hwnd);
    }
    for _ in 0..10 {
        if is_whatsapp_foreground() {
            std::thread::sleep(Duration::from_millis(200));
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err("Failed to focus WhatsApp Desktop window".to_string())
}

fn make_key_input(vk: VIRTUAL_KEY, key_up: bool) -> INPUT {
    let flags = if key_up {
        KEYEVENTF_KEYUP
    } else {
        Default::default()
    };
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn send_ctrl_v_and_enter() -> Result<(), String> {
    let paste_inputs = [
        make_key_input(VK_CONTROL, false),
        make_key_input(VK_V, false),
        make_key_input(VK_V, true),
        make_key_input(VK_CONTROL, true),
    ];
    let sent = unsafe { SendInput(&paste_inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent != paste_inputs.len() as u32 {
        return Err("SendInput failed while pasting reply text".to_string());
    }

    std::thread::sleep(Duration::from_millis(90));

    let enter_inputs = [
        make_key_input(VK_RETURN, false),
        make_key_input(VK_RETURN, true),
    ];
    let sent_enter = unsafe { SendInput(&enter_inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent_enter != enter_inputs.len() as u32 {
        return Err("SendInput failed while pressing Enter".to_string());
    }
    Ok(())
}

pub async fn send_whatsapp_reply_internal(
    _contact_name: Option<String>,
    phone: Option<String>,
    reply_text: String,
) -> Result<(), String> {
    if reply_text.trim().is_empty() {
        return Err("Reply text cannot be empty".to_string());
    }

    tokio::task::spawn_blocking(move || {
        ensure_input_desktop_unlocked()?;

        let previous_clipboard = get_clipboard_text();
        set_clipboard_text(&reply_text)?;

        let send_result = (|| {
            focus_whatsapp_window(phone.as_deref())?;
            send_ctrl_v_and_enter()?;
            std::thread::sleep(Duration::from_millis(120));
            Ok(())
        })();

        // Always restore original clipboard text
        if let Some(orig) = previous_clipboard {
            let _ = set_clipboard_text(&orig);
        }

        send_result
    })
    .await
    .map_err(|e| format!("WhatsApp send task failed: {e}"))?
}

pub fn get_autostart_enabled_internal() -> Result<bool, String> {
    unsafe {
        let mut hkey = HKEY::default();
        let open_res = RegOpenKeyExW(HKEY_CURRENT_USER, RUN_KEY_PATH, 0, KEY_READ, &mut hkey);
        if open_res.is_err() {
            return Ok(false);
        }

        let mut data_len: u32 = 0;
        let query_res = RegQueryValueExW(
            hkey,
            AUTOSTART_VALUE_NAME,
            None,
            None,
            None,
            Some(&mut data_len),
        );
        let _ = RegCloseKey(hkey);

        Ok(query_res.is_ok() && data_len > 2)
    }
}

pub fn set_autostart_enabled_internal(enabled: bool) -> Result<(), String> {
    unsafe {
        let mut hkey = HKEY::default();
        RegOpenKeyExW(HKEY_CURRENT_USER, RUN_KEY_PATH, 0, KEY_WRITE, &mut hkey)
            .ok()
            .map_err(|e| format!("Failed to open HKCU Run registry key: {e}"))?;

        let result = if enabled {
            let exe_path = std::env::current_exe()
                .map_err(|e| format!("Failed to resolve current executable path: {e}"))?;
            let quoted = format!("\"{}\"", exe_path.display());
            let wide = to_wide_null(&quoted);
            let bytes = std::slice::from_raw_parts(
                wide.as_ptr() as *const u8,
                wide.len() * std::mem::size_of::<u16>(),
            );
            RegSetValueExW(hkey, AUTOSTART_VALUE_NAME, 0, REG_SZ, Some(bytes))
                .ok()
                .map_err(|e| format!("Failed to write autostart registry value: {e}"))
        } else {
            let del = RegDeleteValueW(hkey, AUTOSTART_VALUE_NAME);
            // Ignore ERROR_FILE_NOT_FOUND (2) when already disabled
            if del.is_err() && del.0 != 2 {
                Err(format!("Failed to remove autostart registry value: {:?}", del))
            } else {
                Ok(())
            }
        };

        let _ = RegCloseKey(hkey);
        result
    }
}
