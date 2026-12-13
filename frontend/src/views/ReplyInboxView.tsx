import React, { useState, useEffect } from 'react';
import { 
  Check, 
  X, 
  Clock, 
  ShieldCheck, 
  ShieldAlert, 
  AlertTriangle,
  Send,
  CornerDownRight,
  Sparkles,
  Bot,
  RotateCcw,
  User
} from 'lucide-react';
import { api } from '../lib/api';
import { track } from '../lib/analytics';

interface PolicyEvaluation {
  category: string;
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  action: string;
  rationale: string;
  recommended_holding_draft?: string;
}

interface ReplyInboxViewProps {
  onUpdated?: () => void;
}

export const ReplyInboxView: React.FC<ReplyInboxViewProps> = ({ onUpdated }) => {
  const [activeTab, setActiveTab] = useState<'pending' | 'approved' | 'rejected' | 'failed'>('pending');
  const [replies, setReplies] = useState<any[]>([]);
  const [selectedReply, setSelectedReply] = useState<any>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [editedText, setEditedText] = useState('');
  const [policyEval, setPolicyEval] = useState<PolicyEvaluation | null>(null);
  const [evaluatingPolicy, setEvaluatingPolicy] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [regenerating, setRegenerating] = useState(false);

  useEffect(() => {
    loadReplies();
  }, [activeTab]);

  useEffect(() => {
    if (selectedReply) {
      evaluateMessagePolicy(selectedReply.incoming_message);
    } else {
      setPolicyEval(null);
    }
  }, [selectedReply]);

  const loadReplies = async () => {
    try {
      const data = await api.getReplies(activeTab);
      const cleanData = Array.isArray(data) ? data : [];
      setReplies(cleanData);
      setSelectedReply(cleanData[0] || null);
      setEditedText(cleanData[0]?.draft_text || '');
    } catch (e) {
      console.error(e);
      setReplies([]);
      setSelectedReply(null);
    }
  };

  const evaluateMessagePolicy = async (incomingMsg?: string) => {
    if (!incomingMsg) {
      setPolicyEval(null);
      return;
    }
    setEvaluati...[truncated]