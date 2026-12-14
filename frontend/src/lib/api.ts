import { getFreshAccessToken } from './supabase';
import { getAnalyticsDistinctId } from './analytics';

export const isTauriDesktop = (): boolean =>
  typeof window !== 'undefined' &&
  ('__TAURI_INTERNALS__' in window ||
    '__TAURI__' in window ||
    window.location.protocol === 'tauri:' ||
    window.location.hostname === 'tauri.localhost') &&
  !Boolean((window as any).AndroidApp) &&
  !navigator.userAgent.includes('Android');

export const isTauriWindows = (): boolean =>
  isTauriDesktop() &&
  (navigator.userAgent.includes('Windows') ||
    (navigator.platform || '').toLowerCase().includes('win'));

const isNativeAndroid = typeof window !== 'undefined' && (
  Boolean((window as any).AndroidApp) ||
  navigator.userAgent.includes('Android')
);

const rawApiBase = (isNativeAndroid || isTauriDesktop())
  ? (import.meta.env.VITE_API_BASE_URL || "https://chatpilot-backend-5js6.onrender.com/api")
  : ((typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'))
    ? (import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8000/api")
    : (import.meta.env.VITE_API_BASE_URL || "https://chatpilot-backend-5js6.onrender.com/api"));

const normalizedApiBase = rawApiBase.replace(/\/+$/, '');
export const API_BASE = normalizedApiBase.endsWith('/api') ? normalizedApiBase : `${normalizedApiBase}/api`;

export async function fetchApi<T = any>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const url = `${API_BASE}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;

  // Attach fresh verified token and PostHog distinct ID if present
  const authHeader: Record<string, string> = {};
  const token = await getFreshAccessToken();
  if (token) {
    authHeader['Authorization'] = `Bearer ${token}`;
  }
  const distinctId = getAnalyticsDistinctId();
  if (distinctId) {
    authHeader['X-PostHog-Distinct-Id'] = distinctId;
  }

  const headers: Record<string, string> = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...authHeader,
    ...(options.headers as Record<string, string> | undefined),
  };

  const response = await fetch(url, {
    ...options,
    headers,
  });

  if (!response.ok) {
    const errorText = await response.text();
    let detailMsg = errorText;
    let detailObj: any = null;
    try {
      const parsed = JSON.parse(errorText);
      if (parsed.detail) {
        if (typeof parsed.detail === 'string') {
          detailMsg = parsed.detail;
        } else {
          detailObj = parsed.detail;
          detailMsg = parsed.detail.message || JSON.stringify(parsed.detail);
        }
      }
    } catch {}
    
    // Check for single active device session revocation
    if (response.status === 401 && detailMsg === "session_revoked_by_another_device") {
      window.dispatchEvent(new CustomEvent("chatpilot:session_revoked"));
    }

    // Check for Free-tier quota limit reached (402/429)
    if ((response.status === 402 || response.status === 429) && detailObj?.code === 'FREE_LIMIT_REACHED') {
      window.dispatchEvent(new CustomEvent("chatpilot:limit_reached", { detail: detailObj }));
    }

    throw new Error(detailMsg || `API Error ${response.status}`);
  }

  return response.json();
}

export const api = {
  // Auth & Single-Device Sessions
  login: (data: {
    email: string;
    password: string;
    device_name: string;
    device_type: string;
    device_identifier: string;
  }) => fetchApi('/auth/login', { method: 'POST', body: JSON.stringify(data) }),
  confirmSwitchDevice: (data: {
    email: string;
    password: string;
    device_name: string;
    device_type: string;
    device_identifier: string;
  }) => fetchApi('/auth/confirm-switch', { method: 'POST', body: JSON.stringify(data) }),
  forceLogin: (data: {
    email: string;
    password: string;
    device_name: string;
    device_type: string;
    device_identifier: string;
  }) => fetchApi('/auth/confirm-switch', { method: 'POST', body: JSON.stringify(data) }),
  pairDevice: (data: {
    device_identifier: string;
    device_name: string;
    device_type: string;
    force?: boolean;
    force_switch?: boolean;
  }) => fetchApi('/auth/pair-device', { method: 'POST', body: JSON.stringify(data) }),
  validateSession: (data: { device_identifier: string }) =>
    fetchApi('/auth/validate-session', { method: 'POST', body: JSON.stringify({ device_identifier: data.device_identifier }) }),
  register: (data: {
    email: string;
    password: string;
    full_name: string;
    phone?: string;
    device_name?: string;
    device_type?: string;
    device_identifier?: string;
  }) => fetchApi('/auth/register', { method: 'POST', body: JSON.stringify(data) }),
  forgotPassword: (data: any) => fetchApi('/auth/forgot-password', { method: 'POST', body: JSON.stringify(typeof data === 'string' ? { email: data } : data) }),
  verifyRecoveryOtp: (data: any) => fetchApi('/auth/verify-recovery-otp', { method: 'POST', body: JSON.stringify(data) }),
  verifyOtp: (email: string, token: string) => fetchApi('/auth/verify-recovery-otp', { method: 'POST', body: JSON.stringify({ email, token }) }),
  resetPassword: (data: any) => fetchApi('/auth/reset-password', { method: 'POST', body: JSON.stringify(data) }),
  changePassword: (data: any) => fetchApi('/auth/change-password', { method: 'POST', body: JSON.stringify(data) }),
  logout: (data: { device_identifier: string }) =>
    fetchApi('/auth/logout', { method: 'POST', body: JSON.stringify({ device_identifier: data.device_identifier }) }),
  getActiveDevice: () => fetchApi('/auth/active-device'),

  // Health
  getHealth: () => fetchApi('/health'),

  // Contacts (purely via authenticated backend endpoint for strict ownership + RLS)
  getContacts: async () => {
    const res = await fetchApi('/contacts');
    return Array.isArray(res) ? res : [];
  },
  createContact: (data: any) => fetchApi('/contacts', { method: 'POST', body: JSON.stringify(data) }),
  updateContact: (id: string, data: any) => fetchApi(`/contacts/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteContact: (id: string) => fetchApi(`/contacts/${id}`, { method: 'DELETE' }),

  // Groups
  getGroups: () => fetchApi('/groups'),
  createGroup: (data: any) => fetchApi('/groups', { method: 'POST', body: JSON.stringify(data) }),
  updateGroup: (id: string, data: any) => fetchApi(`/groups/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteGroup: (id: string) => fetchApi(`/groups/${id}`, { method: 'DELETE' }),

  // Conversations & Messages
  getConversations: () => fetchApi('/conversations'),
  getMessages: (conversationId: string) => fetchApi(`/messages?conversation_id=${conversationId}`),

  // Memory & Style
  getMemory: (contactId?: string) => fetchApi(`/memory${contactId ? `?contact_id=${contactId}` : ''}`),
  createMemory: (data: any) => fetchApi('/memory', { method: 'POST', body: JSON.stringify(data) }),
  updateMemory: (id: string, data: { memory_key?: string; memory_value?: string; confidence?: number }) =>
    fetchApi(`/memory/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteMemory: (id: string) => fetchApi(`/memory/${id}`, { method: 'DELETE' }),
  getWritingStyle: (contactId: string) => fetchApi(`/memory/style/${contactId}`),

  // AI Providers & Models
  getProviders: () => fetchApi('/ai/providers'),
  updateProvider: (id: string, data: any) => fetchApi(`/ai/providers/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  testProvider: (providerName: string, modelName?: string) => 
    fetchApi('/ai/test', { method: 'POST', body: JSON.stringify({ provider_name: providerName, model_name: modelName }) }),
  getActiveModel: () => fetchApi('/ai/active-model'),
  setActiveModel: (data: { provider_name: string; model_name: string }) =>
    fetchApi('/ai/active-model', { method: 'POST', body: JSON.stringify(data) }),
  analyzeMultimodal: (data: { prompt?: string; mime_type: string; file_base64: string; model_name?: string }) =>
    fetchApi('/ai/multimodal/analyze', { method: 'POST', body: JSON.stringify(data) }),
  transcribeAudio: (data: { audio_base64: string; filename?: string }) =>
    fetchApi('/ai/transcribe', { method: 'POST', body: JSON.stringify(data) }),

  // Reply Drafts & Policies
  getReplies: (status?: string) => fetchApi(`/replies${status ? `?status=${status}` : ''}`),
  approveReply: (replyId: string, editedText?: string) => 
    fetchApi(`/replies/${replyId}/approve`, { method: 'POST', body: JSON.stringify({ edited_text: editedText }) }),
  rejectReply: (replyId: string) => fetchApi(`/replies/${replyId}/reject`, { method: 'POST' }),
  regenerateReply: (replyId: string) => fetchApi(`/replies/${replyId}/regenerate`, { method: 'POST' }),
  getAiUsage: () => fetchApi('/ai/usage'),

  // WhatsApp Importer
  previewImport: (formData: FormData) =>
    fetchApi('/import/preview', {
      method: 'POST',
      body: formData,
    }),
  executeImport: (data: any) => fetchApi('/import/execute', { method: 'POST', body: JSON.stringify(data) }),

  // Simulator & Webhooks
  simulateMessage: (data: { sender_name: string; message: string; contact_id?: string; conversation_id?: string }) => 
    fetchApi('/diagnostics/simulate', { method: 'POST', body: JSON.stringify(data) }),
  getDiagnostics: () => fetchApi('/diagnostics'),

  // Dataset Package & Learning
  getDatasetDryRun: () => fetchApi('/dataset/dry-run'),
  executeDatasetImport: (limitChats?: number) => 
    fetchApi('/dataset/execute-import', { method: 'POST', body: JSON.stringify({ limit_chats: limitChats }) }),
  getStyleProfiles: () => fetchApi('/dataset/style-profiles'),
  reviewStyleProfile: (profileId: string, reviewStatus: string) => 
    fetchApi(`/dataset/style-profiles/${profileId}/review`, { method: 'POST', body: JSON.stringify({ review_status: reviewStatus }) }),
  getRelationships: () => fetchApi('/dataset/relationships'),
  confirmRelationship: (relationshipId: string, relationshipType: string, notes?: string) => 
    fetchApi(`/dataset/relationships/${relationshipId}/confirm`, { method: 'POST', body: JSON.stringify({ relationship_type: relationshipType, notes }) }),
  classifyPolicy: (message: string) => 
    fetchApi('/dataset/policy/classify', { method: 'POST', body: JSON.stringify({ message }) }),

  // Settings & Activity
  getSettings: () => fetchApi('/settings'),
  updateSettings: (settings: any) => fetchApi('/settings', { method: 'POST', body: JSON.stringify(settings) }),
  getAutoReplyStatus: () => fetchApi('/auto-reply/status'),
  toggleAutoReply: (enabled: boolean) => fetchApi('/auto-reply/toggle', { method: 'POST', body: JSON.stringify({ enabled }) }),
  emergencyStopAutomation: () => fetchApi('/auto-reply/toggle', { method: 'POST', body: JSON.stringify({ enabled: false }) }),
  getActivity: () => fetchApi('/activity'),

  // Connectors & MCP
  getConnectors: () => fetchApi('/connectors'),
  toggleConnector: (connectorId: string, enabled: boolean) => 
    fetchApi(`/connectors/${connectorId}/toggle`, { method: 'POST', body: JSON.stringify({ enabled }) }),
  testConnector: (connectorId: string) => 
    fetchApi(`/connectors/${connectorId}/test`, { method: 'POST' }),
  addMcpServer: (data: any) => 
    fetchApi('/connectors/mcp/add', { method: 'POST', body: JSON.stringify(data) }),
  executeConnectorTool: (toolName: string, args: any = {}) => 
    fetchApi('/connectors/execute', { method: 'POST', body: JSON.stringify({ tool_name: toolName, arguments: args }) }),

  // Assistant Chat
  getAssistantSessions: () => fetchApi('/assistant/sessions'),
  createAssistantSession: (title?: string) => 
    fetchApi('/assistant/sessions', { method: 'POST', body: JSON.stringify({ title }) }),
  getAssistantMessages: (sessionId: string) => fetchApi(`/assistant/sessions/${sessionId}/messages`),
  sendAssistantMessage: (sessionId: string, data: any) => 
    fetchApi(`/assistant/sessions/${sessionId}/chat`, { method: 'POST', body: JSON.stringify(data) }),
};
