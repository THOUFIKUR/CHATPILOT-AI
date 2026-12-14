import { invoke } from '@tauri-apps/api/core';
import { API_BASE, isTauriWindows } from './api';

export interface WindowsCompanionConfigInput {
  apiBaseUrl?: string;
  deviceId?: string | null;
  deviceToken?: string | null;
  accessToken?: string | null;
}

export interface WindowsListenerStatus {
  running: boolean;
  accessStatus: string;
  configured: boolean;
  notificationsProcessed: number;
  repliesSent: number;
  lastError: string | null;
}

export interface SendWindowsWhatsAppReplyInput {
  contactName?: string | null;
  phone?: string | null;
  replyText: string;
}

export async function setWindowsCompanionConfig(
  config: WindowsCompanionConfigInput
): Promise<void> {
  if (!isTauriWindows()) return;
  try {
    await invoke('set_windows_companion_config', {
      apiBaseUrl: config.apiBaseUrl || API_BASE,
      deviceId: config.deviceId ?? null,
      deviceToken: config.deviceToken ?? null,
      accessToken: config.accessToken ?? null,
    });
  } catch (e) {
    console.warn('[WindowsCompanion] set_windows_companion_config note:', e);
  }
}

export async function getWindowsListenerStatus(): Promise<WindowsListenerStatus | null> {
  if (!isTauriWindows()) return null;
  try {
    return await invoke<WindowsListenerStatus>('get_windows_listener_status');
  } catch (e) {
    console.warn('[WindowsCompanion] get_windows_listener_status note:', e);
    return null;
  }
}

export async function sendWindowsWhatsAppReply(
  input: SendWindowsWhatsAppReplyInput
): Promise<boolean> {
  if (!isTauriWindows()) return false;
  await invoke('send_whatsapp_reply', {
    contactName: input.contactName ?? null,
    phone: input.phone ?? null,
    replyText: input.replyText,
  });
  return true;
}

export async function getWindowsAutostartEnabled(): Promise<boolean> {
  if (!isTauriWindows()) return false;
  try {
    return await invoke<boolean>('get_autostart_enabled');
  } catch (e) {
    console.warn('[WindowsCompanion] get_autostart_enabled note:', e);
    return false;
  }
}

export async function setWindowsAutostartEnabled(enabled: boolean): Promise<void> {
  if (!isTauriWindows()) return;
  await invoke('set_autostart_enabled', { enabled });
}
