import React, { useState, useEffect, useRef } from 'react';
import { 
  Bot, 
  Send, 
  Sparkles, 
  Paperclip, 
  Plus, 
  Trash2, 
  Clock, 
  User, 
  AlertCircle, 
  CheckCircle2, 
  ChevronRight, 
  RefreshCw, 
  Copy, 
  Check, 
  PanelLeftClose, 
  PanelLeftOpen, 
  Search, 
  MessageSquare,
  ArrowUp,
  X,
  Sliders,
  ChevronDown,
  FileText,
  Image as ImageIcon,
  FolderGit2,
  Mail,
  Calendar,
  Database,
  GitBranch,
  Boxes,
  RotateCcw,
  Square,
  LayoutGrid,
  Mic
} from 'lucide-react';
import { API_BASE, api } from '../lib/api';
import { track } from '../lib/analytics';

interface AttachedFile {
  id: string;
  name: string;
  type: string;
  size: number;
  content: string;
}

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  attachments?: AttachedFile[];
  metadata?: {
    provider?: string;
    model?: string;
    latency_ms?: number;
  };
  created_at: string;
}

interface Session {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

interface Connector {
  id: string;
  name: string;
  category: string;
  status: string;
  enabled?: boolean;
  account: string;
  permissions: string[];
  tools: Array<{ name: string; description: string; type: string }>;
  last_sync?: string;
}

export const AssistantChatView: React.FC = () => {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputText, setInputText] = useState('');
  const [loading, setLoading] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [searchSession, setSearchSession] = useState('');
  
  // Model & contact context
  const [selectedModel, setSelectedModel] = useState('Groq: Qwen 3.8-27b');
  const [selectedContact, setSelectedContact] = useState<string>('All Contacts');
  const [contactOptions, setContactOptions] = useState<string[]>(['...[truncated]er justify-between pb-3 border-b border-[#ede5dc]">
                <div>
                  <h3 className="font-serif text-xl font-bold text-[#1b1c1a]">{activeConnectorDetail.name}</h3>
                  <span className="text-xs text-[#76777c] font-mono">{activeConnectorDetail.category}</span>
                </div>
                <button
                  onClick={() => setActiveConnectorDetail(null)}
                  className="p-1 rounded-lg text-[#76777c] hover:text-[#1b1c1a]"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-3 bg-[#fbf9f6] border border-[#ede5dc] rounded-2xl space-y-1 font-mono text-xs">
                <div className="text-[#76777c]">ACCOUNT IDENTITY:</div>
                <div className="font-bold text-[#1b1c1a]">{activeConnectorDetail.account}</div>
                <div className="text-[10px] text-[#8a8b90] pt-1">LAST SYNC: {activeConnectorDetail.last_sync || 'Live Session'}</div>
              </div>

              {/* Permissions list */}
              <div className="space-y-2">
                <h5 className="font-serif text-xs font-bold text-[#1b1c1a] uppercase tracking-wider">
                  Granted Scopes & Permissions:
                </h5>
                <div className="space-y-1.5">
                  {activeConnectorDetail.permissions.map(p => (
                    <div key={p} className="p-2 bg-[#fdfaf6] border border-[#ede5dc] rounded-xl flex items-center gap-2 text-xs font-mono text-[#46464b]">
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                      <span>{p}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Available Tools */}
              <div className="space-y-2">
                <h5 className="font-serif text-xs font-bold text-[#1b1c1a] uppercase tracking-wider">
                  Assistant Tools & Capabilities:
         ...[truncated]