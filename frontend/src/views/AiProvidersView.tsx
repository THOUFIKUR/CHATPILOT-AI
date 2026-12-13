import React, { useState, useEffect } from 'react';
import { 
  RefreshCw, 
  Bot, 
  Activity, 
  Gauge, 
  Play,
  KeyRound,
  Eye,
  EyeOff,
  Trash2,
  ShieldCheck
} from 'lucide-react';
import { api } from '../lib/api';
import { track } from '../lib/analytics';
import { type ChatPilotUser } from '../lib/supabase';

interface AiProvidersViewProps {
  user?: ChatPilotUser | null;
}

export const AiProvidersView: React.FC<AiProvidersViewProps> = ({ user }) => {
  const defaultSystemPrompt = user?.name
    ? `You are ChatPilot AI, acting as ${user.name} in a personal WhatsApp conversation. Be natural, concise, and direct. Match the contact's language and tone.`
    : "You are ChatPilot AI, acting as the user's personal WhatsApp assistant. Be natural, concise, and direct. Match the contact's language and tone.";

  const [providers, setProviders] = useState<any[]>([]);
  const [selectedProvider, setSelectedProvider] = useState<any>(null);
  const [usageData, setUsageData] = useState<any>(null);
  const [loadingUsage, setLoadingUsage] = useState(true);
  
  // Model parameters
  const [model, setModel] = useState('groq/qwen-3.8-27b');
  const [temperature, setTemperature] = useState(0.7);
  const [maxTokens, setMaxTokens] = useState(150);
  const [topP, setTopP] = useState(1.0);
  const [systemPrompt, setSystemPrompt] = useState(defaultSystemPrompt);

  // Optional per-user masked API key input (never hydrated with plaintext from server)
  const [customApiKey, setCustomApiKey] = useState('');
  const [showCustomKey, setShowCustomKey] = useState(false);
  const [clearCustomKey, setClearCustomKey] = useState(false);

  // Playground / Test state
  const [testInput, setTestInput] = useState("Hi, are you free to meet tomorrow at 4 PM?");
  const [testOutput, setTestOutput] = useState("");
  const [testStatus, setTestStatus] = useState<any>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveS...[truncated]