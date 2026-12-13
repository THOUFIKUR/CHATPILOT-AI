import os
import json
import logging
import uuid
import re
import time
import asyncio
from datetime import datetime, timezone
from typing import Dict, Any, Optional
from database import get_supabase, log_activity
from config import settings
from services.ai_manager import ai_manager
from services.policy_engine import policy_engine
from services._tenant import require_owner_id, resolve_db

logger = logging.getLogger(__name__)

DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data")
LEGACY_STATE_FILE = os.path.join(DATA_DIR, "parveen_experiment_state.json")

CANONICAL_TARGET_PHONE = "+919790171303"
RAW_TARGET_PHONE = "9790171303"
TARGET_NAME = "Parveen"
TARGET_ALIASES = ["Parveen", "مومياء", "مومياء ❤️‍🔥❤️", "مومياء ❤️❤️"]
MAX_REPLIES = 999999  # Artificial 2-reply cap removed per specification


def normalize_phone_number(raw: Optional[str]) -> Optional[str]:
    """Normalizes phone numbers to canonical E.164 format (+919790171303)."""
    if not raw:
        return None
    digits = re.sub(r'\D', '', raw)
    if digits.startswith("91") and len(digits) == 12:
        return f"+{digits}"
    elif len(digits) == 10:
        return f"+91{digits}"
    elif digits.startswith("0") and len(digits) == 11:
        return f"+91{digits[1:]}"
    elif raw.startswith("+"):
        return f"+{digits}"
    return f"+{digits}" if digits else None


class ParveenExperimentService:
    def __init__(self, data_dir: str = DATA_DIR):
        self.data_dir = data_dir
        self._states: Dict[str, Dict[str, Any]] = {}

    @property
    def supabase(self):
        return get_supabase()

    @staticmethod
    def _safe_owner_key(owner_id: str) -> str:
        return re.sub(r"[^a-zA-Z0-9_-]", "_", owner_id)

    def _state_file_for(self, owner_id: str) -> str:
        return os.path.join(self.data_dir, f"parveen_state_{self._safe_owner_key(owner_id)}.json")

    def _default_state(self) -> Dict[str, Any]:
        return {
            "experiment_name": "Parveen Single-Contact WhatsApp Auto-Reply Test",
            "target_contact": {
                "display_name": TARGET_NAME,
                "phone_number": RAW_TARGET_PHONE,
                "canonical_phone": CANONICAL_TARGET_PHONE,
                "country": "India",
            },
            "is_enabled": True,
            "is_emergency_stopped": False,
            "is_completed": False,
            "max_replies_allowed": MAX_REPLIES,
            "successful_replies_count": 0,
            "processed_notification_ids": [],
            "processed_message_signatures": [],
            "hourly_reply_timestamps": [],
            "last_event_timestamp": None,
            "last_reply_details": None,
            "diagnostic_logs": [],
            "reply_mode": "automatic",
            "native_reply_action_available": False,
            "sending_mechanism": "native_windows_notification_reply_check",
        }

    def get_state(self, owner_id: str = "") -> Dict[str, Any]:
        """Load or return the per-owner experiment state keyed strictly by owner_id."""
        owner_id = require_owner_id(owner_id)
        if owner_id in self._states:
            return self._states[owner_id]

        state_file = self._state_file_for(owner_id)
        if os.path.exists(state_file):
            try:
                with open(state_file, "r", encoding="utf-8") as f:
                    self._states[owner_id] = json.load(f)
                    return self._states[owner_id]
            except Exception as e:
                logger.error(f"Failed to read experiment state for {owner_id}: {e}")

        # Legacy single-tenant file is ONLY migrated for LEGACY_OWNER_ID
        if owner_id == settings.LEGACY_OWNER_ID and os.path.exists(LEGACY_STATE_FILE):
            try:
                with open(LEGACY_STATE_FILE, "r", encoding="utf-8") as f:
                    self._states[owner_id] = json.load(f)
                    self._save_state(owner_id)
                    return self._states[owner_id]
            except Exception as e:
                logger.error(f"Failed to migrate legacy experiment state: {e}")

        self._states[owner_id] = self._default_state()
        self._save_state(owner_id)
        return self._states[owner_id]

    def _save_state(self, owner_id: str):
        state_file = self._state_file_for(owner_id)
        os.makedirs(os.path.dirname(state_file) or ".", exist_ok=True)
        try:
            with open(state_file, "w", encoding="utf-8") as f:
                json.dump(self._states.get(owner_id, self._default_state()), f, indent=2)
        except Exception as e:
            logger.error(f"Failed to write experiment state for {owner_id}: {e}")

    def log_diagnostic(
        self,
        owner_id: str,
        stage: str,
        message: str,
        level: str = "INFO",
        details: Any = None,
    ):
        owner_id = require_owner_id(owner_id)
        state = self.get_state(owner_id)
        entry = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "stage": stage,
            "level": level,
            "message": message,
            "details": details,
        }
        state.setdefault("diagnostic_logs", []).append(entry)
        if len(state["diagnostic_logs"]) > 100:
            state["diagnostic_logs"] = state["diagnostic_logs"][-100:]
        self._save_state(owner_id)
        logger.info(f"[ParveenExp:{owner_id}:{stage}] {message}")

    def get_status(self, owner_id: str = "") -> Dict[str, Any]:
        owner_id = require_owner_id(owner_id)
        state = self.get_state(owner_id)
        return {
            "experiment_active": state.get("is_enabled", False) and not state.get("is_completed", False) and not state.get("is_emergency_stopped", False),
            "is_enabled": state.get("is_enabled", False),
            "is_completed": state.get("is_completed", False),
            "is_emergency_stopped": state.get("is_emergency_stopped", False),
            "target_contact": state.get("target_contact"),
            "successful_replies_count": state.get("successful_replies_count", 0),
            "max_replies_allowed": state.get("max_replies_allowed", 1),
            "last_event_timestamp": state.get("last_event_timestamp"),
            "last_reply_details": state.get("last_reply_details"),
            "native_reply_action_available": state.get("native_reply_action_available", False),
            "total_diagnostics": len(state.get("diagnostic_logs", [])),
        }

    def set_enabled(self, owner_id: str = "", enabled: bool = False) -> Dict[str, Any]:
        owner_id = require_owner_id(owner_id)
        state = self.get_state(owner_id)
        state["is_completed"] = False
        state["is_emergency_stopped"] = False
        state["is_enabled"] = bool(enabled)
        self._save_state(owner_id)
        return self.get_status(owner_id)

    def start_experiment(self, owner_id: str = "") -> Dict[str, Any]:
        owner_id = require_owner_id(owner_id)
        state = self.get_state(owner_id)
        state["is_completed"] = False
        state["is_enabled"] = True
        state["is_emergency_stopped"] = False
        self.log_diagnostic(owner_id, "LIFECYCLE", "Experiment started/resumed by user.")
        self._save_state(owner_id)
        return {"success": True, "status": self.get_status(owner_id)}

    def stop_experiment(self, owner_id: str = "") -> Dict[str, Any]:
        owner_id = require_owner_id(owner_id)
        state = self.get_state(owner_id)
        state["is_enabled"] = False
        self.log_diagnostic(owner_id, "LIFECYCLE", "Experiment paused by user.")
        self._save_state(owner_id)
        return {"success": True, "status": self.get_status(owner_id)}

    def emergency_stop(self, owner_id: str = "") -> Dict[str, Any]:
        owner_id = require_owner_id(owner_id)
        state = self.get_state(owner_id)
        state["is_emergency_stopped"] = True
        state["is_enabled"] = False
        self.log_diagnostic(owner_id, "EMERGENCY_STOP", "GLOBAL EMERGENCY STOP ACTIVATED. All processing halted immediately.", level="CRITICAL")
        self._save_state(owner_id)
        return {"success": True, "message": "Emergency stop activated. Experiment disabled.", "status": self.get_status(owner_id)}

    def set_reply_mode(self, mode: str, owner_id: str = "") -> Dict[str, Any]:
        owner_id = require_owner_id(owner_id)
        state = self.get_state(owner_id)
        valid_modes = ["automatic", "manual", "off"]
        if mode not in valid_modes:
            mode = "automatic"
        state["reply_mode"] = mode
        if mode == "off":
            state["is_enabled"] = False
        else:
            state["is_enabled"] = True
        self.log_diagnostic(owner_id, "MODE_CHANGE", f"Reply mode set to: {mode}")
        self._save_state(owner_id)
        return {"success": True, "mode": mode, "status": self.get_status(owner_id)}

    def reset_experiment(self, owner_id: str = "", force: bool = False) -> Dict[str, Any]:
        """Admin reset to allow another test run for owner_id."""
        owner_id = require_owner_id(owner_id)
        self._states[owner_id] = self._default_state()
        self.log_diagnostic(owner_id, "RESET", "Experiment state reset to fresh defaults.")
        self._save_state(owner_id)
        return {"success": True, "message": "Experiment state reset.", "status": self.get_status(owner_id)}

    def is_target_contact(self, sender_raw: str, phone_raw: Optional[str] = None) -> bool:
        """
        Confirms whether the incoming notification originates from Parveen (9790171303).
        Fails closed if identity is ambiguous.
        """
        if not sender_raw:
            return False

        sender_clean = sender_raw.strip()
        norm_phone = normalize_phone_number(phone_raw or sender_clean)

        if norm_phone == CANONICAL_TARGET_PHONE:
            return True

        is_name_match = (
            sender_clean.lower() == TARGET_NAME.lower() or
            any(alias in sender_clean for alias in TARGET_ALIASES)
        )
        if is_name_match:
            if phone_raw and normalize_phone_number(phone_raw) != CANONICAL_TARGET_PHONE:
                return False
            return True

        if any(alias.lower() in sender_clean.lower() for alias in [TARGET_NAME, *TARGET_ALIASES]):
            extracted_num = normalize_phone_number(sender_clean)
            if extracted_num and extracted_num != CANONICAL_TARGET_PHONE:
                return False
            return True

        return False

    def is_group_message(self, sender_str: str, message_text: str, notification_title: Optional[str] = None) -> bool:
        """Rejects group notifications (e.g. 'Group Name: Sender' or group indicators)."""
        if notification_title:
            tl = notification_title.lower()
            if ": " in notification_title or "@" in notification_title:
                return True
            if "group" in tl or " messages)" in tl or " participants" in tl:
                return True
            is_target_title = (
                TARGET_NAME.lower() in tl or
                RAW_TARGET_PHONE in notification_title or
                any(alias in notification_title for alias in TARGET_ALIASES)
            )
            if not is_target_title:
                return True

        if "@" in sender_str or ":" in sender_str:
            return True

        combined = f"{notification_title or ''} {sender_str} {message_text}"
        if "group" in combined.lower() and ("added" in combined.lower() or "left" in combined.lower() or "created" in combined.lower()):
            return True

        return False

    def get_parveen_context(self, owner_id: str = "", limit: int = 8, db=None) -> str:
        """Retrieves recent conversation history specifically with Parveen scoped to owner_id."""
        owner_id = require_owner_id(owner_id)
        client = resolve_db(db)
        try:
            c_res = (
                client.table("contacts")
                .select("id")
                .eq("display_name", TARGET_NAME)
                .eq("owner_id", owner_id)
                .execute()
            )
            if not c_res.data:
                return "Recent Context: Direct 1-on-1 WhatsApp chat with family member Parveen. Tone is concise Tanglish."

            contact_id = c_res.data[0]["id"]
            conv_res = (
                client.table("conversations")
                .select("id")
                .eq("contact_id", contact_id)
                .eq("owner_id", owner_id)
                .execute()
            )
            if not conv_res.data:
                return "Recent Context: Direct 1-on-1 WhatsApp chat with family member Parveen."

            conv_id = conv_res.data[0]["id"]
            m_res = (
                client.table("messages")
                .select("direction, sender_name, body, created_at")
                .eq("conversation_id", conv_id)
                .eq("owner_id", owner_id)
                .neq("body", "<Media omitted>")
                .order("created_at", desc=True)
                .limit(limit)
                .execute()
            )

            msgs = m_res.data or []
            if not msgs:
                return "Recent Context: Direct 1-on-1 chat with Parveen. Replies are typically concise Tanglish with 'maa'."

            lines = ["--- RECENT CONVERSATION WITH PARVEEN ---"]
            for m in reversed(msgs):
                b = (m.get("body") or "").strip()
                if b and b != "<Media omitted>":
                    role = "You" if m.get("direction") == "outgoing" else "Parveen"
                    lines.append(f"{role}: {b}")
            lines.append("----------------------------------------")
            return "\n".join(lines)
        except Exception as e:
            logger.error(f"Error fetching Parveen context for {owner_id}: {e}")
            return "Recent Context: Direct 1-on-1 WhatsApp chat with Parveen."

    async def generate_personalized_reply(self, incoming_text: str, owner_id: str = "", db=None) -> Dict[str, Any]:
        """Generates an authentic personalized response using Parveen-specific writing style for owner_id."""
        owner_id = require_owner_id(owner_id)
        client = resolve_db(db)
        history_context = self.get_parveen_context(owner_id=owner_id, limit=6, db=client)

        system_prompt = (
            "You are replying to your close family member Parveen on WhatsApp.\n"
            "You are participating in a single-contact automated reply experiment.\n\n"
            "EXACT PARVEEN WRITING STYLE RULES:\n"
            "1. Language: Tanglish (Tamil words written in English alphabet) mixed naturally with English.\n"
            "2. Tone: Affectionate, concise, direct, family respectful.\n"
            "3. Honorific: Use 'maa' where natural (e.g. 'Seri maa', 'Vanthutaennn maa').\n"
            "4. Length: Very short (1 to 8 words). Do NOT write paragraphs or essay responses.\n"
            "5. Examples of replies:\n"
            "   - When asked 'W r u' or 'Anga irukiga': 'Train la..express' / 'Vanthutaennn' / 'Thakkolam vara porromm'\n"
            "   - When asked 'Eppa varuviga': '6 maniku varuvan' / 'Nemili poittu varanum'\n"
            "   - When asked about availability: 'Classla iruken' / 'Ok thaa..'\n"
            "   - When asked about a file/photo: 'Clear aah send pannu maa' / 'Sheik aa anupunga'\n"
            "   - When asked about someone's number: 'Ippo share panren'\n"
            "6. NEVER invent appointments, promises, financial commitments, or fake details.\n"
            "7. Output ONLY the WhatsApp reply message text. No quotes, no preamble, no explanations."
        )

        user_content = f"{history_context}\n\nIncoming WhatsApp Message from Parveen: \"{incoming_text}\"\n\nYour natural reply:"

        response = await ai_manager.generate_response(
            messages=[{"role": "user", "content": user_content}],
            system_prompt=system_prompt,
            max_tokens=60,
            owner_id=owner_id,
            db=client,
        )

        reply_text = response.get("content", "").strip()
        if reply_text.startswith('"') and reply_text.endswith('"'):
            reply_text = reply_text[1:-1].strip()

        return {
            "reply_text": reply_text,
            "provider": response.get("provider", "groq"),
            "model": response.get("model", "qwen/qwen3.8-27b"),
            "latency_ms": response.get("latency_ms", 0),
        }

    async def process_notification_event(self, event: Dict[str, Any], owner_id: str = "", db=None) -> Dict[str, Any]:
        """Main execution pipeline for an incoming notification event scoped strictly to owner_id."""
        owner_id = require_owner_id(owner_id)
        client = resolve_db(db)
        state = self.get_state(owner_id)

        now = datetime.now(timezone.utc).isoformat()
        state["last_event_timestamp"] = now

        notification_id = str(event.get("notification_id") or uuid.uuid4())
        source_app = event.get("source_app", "")
        sender_raw = event.get("sender", "").strip()
        sender_phone = event.get("sender_phone")
        message_text = event.get("message", "").strip()
        is_outgoing = event.get("is_outgoing", False)
        notification_title = event.get("title")

        if not message_text and (notification_title or sender_raw):
            comb = notification_title or sender_raw
            for alias in TARGET_ALIASES:
                if alias in comb:
                    parts = comb.split(alias, 1)
                    if len(parts) > 1 and parts[1].strip():
                        message_text = parts[1].strip()
                        sender_raw = alias
                        break

        # 1. Check Emergency Stop
        if state.get("is_emergency_stopped", False):
            self.log_diagnostic(owner_id, "REJECTION", "Blocked: Emergency stop is ACTIVE.", level="WARNING")
            return {"status": "rejected", "reason": "emergency_stop_active"}

        # 2. Check Duplicate Notification
        msg_sig = f"{sender_raw}_{message_text}_{notification_id}"
        if notification_id in state.get("processed_notification_ids", []) or msg_sig in state.get("processed_message_signatures", []):
            self.log_diagnostic(owner_id, "REJECTION", f"Blocked: Duplicate notification {notification_id} detected.")
            return {"status": "rejected", "reason": "duplicate_notification"}

        # 3. Account Safety & Platform Rate Limiting Layer
        recent_cutoff = time.time() - 3600
        state["hourly_reply_timestamps"] = [t for t in state.get("hourly_reply_timestamps", []) if t > recent_cutoff]
        if len(state["hourly_reply_timestamps"]) >= 30:
            self.log_diagnostic(owner_id, "RATE_LIMIT", "Blocked: Velocity safety limit reached (30 msgs/hr).", level="WARNING")
            return {"status": "rejected", "reason": "rate_limit_prevention"}

        # 4. Check Experiment Enabled
        if not state.get("is_enabled", False):
            self.log_diagnostic(owner_id, "REJECTION", "Blocked: Experiment is disabled.")
            return {"status": "rejected", "reason": "experiment_disabled"}

        # 5. Check Outgoing Event
        if is_outgoing:
            self.log_diagnostic(owner_id, "REJECTION", "Ignored: Notification is an outgoing message event.")
            return {"status": "rejected", "reason": "outgoing_message"}

        # 6. Verify Source Application
        valid_apps = ["whatsapp", "5319275a.whatsappdesktop", "whatsappdesktop", "mock_whatsapp", "com.whatsapp"]
        if not any(v in source_app.lower() for v in valid_apps):
            self.log_diagnostic(owner_id, "REJECTION", f"Blocked: Source app '{source_app}' is not WhatsApp Desktop.")
            return {"status": "rejected", "reason": "invalid_source_app", "app": source_app}

        # 7. Verify Exact Target Contact
        if not self.is_target_contact(sender_raw, sender_phone):
            self.log_diagnostic(owner_id, "REJECTION", f"Blocked: Sender '{sender_raw}' is not target contact Parveen (9790171303).")
            return {"status": "rejected", "reason": "non_target_contact", "sender": sender_raw}

        # 8. Check Group Message
        if self.is_group_message(sender_raw, message_text, notification_title):
            self.log_diagnostic(owner_id, "REJECTION", "Blocked: Event identified as a group message.")
            return {"status": "rejected", "reason": "group_message_detected"}

        # 9. Check Missing Content
        if not message_text or message_text == "<Media omitted>":
            self.log_diagnostic(owner_id, "REJECTION", "Blocked: Message is empty or media-only placeholder.")
            return {"status": "rejected", "reason": "media_or_empty_message"}

        # 10. Run Safety Policy Classifier
        safety_eval = policy_engine.classify_message(message_text)
        if safety_eval.action == "never_send" or safety_eval.risk_level in ("HIGH", "CRITICAL"):
            self.log_diagnostic(owner_id, "SAFETY_BLOCK", f"Safety policy blocked reply: Category={safety_eval.category}, Risk={safety_eval.risk_level}", level="WARNING")
            return {
                "status": "safety_blocked",
                "category": safety_eval.category,
                "risk_level": safety_eval.risk_level,
                "rationale": safety_eval.rationale,
            }

        # 11. Generate Personalized AI Reply
        self.log_diagnostic(owner_id, "AI_GENERATION", f"Generating personalized reply for incoming message: '{message_text}'")
        ai_res = await self.generate_personalized_reply(message_text, owner_id=owner_id, db=client)
        generated_reply = ai_res["reply_text"]
        provider = ai_res["provider"]

        if not generated_reply:
            self.log_diagnostic(owner_id, "AI_FAILURE", "AI generated empty reply text.", level="ERROR")
            return {"status": "failed", "reason": "empty_ai_reply"}

        # 12. Enforce configured 2-second response delay
        self.log_diagnostic(owner_id, "DELAY", "Holding for authoritative 2-second response delay...")
        await asyncio.sleep(2)

        # 13. Direct Desktop WhatsApp Delivery & Safe Fallback
        has_native_reply = bool(event.get("has_native_reply_action", False))
        is_simulation = bool(event.get("simulate_sending", False))
        if is_simulation:
            submission_result = "simulated_success"
        else:
            try:
                from services.whatsapp_desktop_sender import send_whatsapp_reply
                auto_submit_flag = (state.get("reply_mode", "automatic") == "automatic")
                send_res = send_whatsapp_reply(
                    phone_e164=CANONICAL_TARGET_PHONE,
                    message_text=generated_reply,
                    auto_submit=auto_submit_flag,
                )
                submission_result = send_res.get("status", "awaiting_manual_approval")
            except Exception as e:
                logger.error(f"Error invoking desktop sender: {e}")
                submission_result = "awaiting_manual_approval"

        # 14. Persist to Supabase Database scoped to owner_id
        try:
            c_res = (
                client.table("contacts")
                .select("id")
                .eq("display_name", TARGET_NAME)
                .eq("owner_id", owner_id)
                .execute()
            )
            contact_id = c_res.data[0]["id"] if c_res.data else None

            conv_id = None
            if contact_id:
                conv_res = (
                    client.table("conversations")
                    .select("id")
                    .eq("contact_id", contact_id)
                    .eq("owner_id", owner_id)
                    .execute()
                )
                conv_id = conv_res.data[0]["id"] if conv_res.data else None

            if conv_id:
                in_msg = {
                    "owner_id": owner_id,
                    "conversation_id": conv_id,
                    "direction": "incoming",
                    "sender_name": TARGET_NAME,
                    "body": message_text,
                    "message_type": "text",
                    "source": "notification",
                    "message_timestamp": now,
                    "metadata": {"notification_id": notification_id, "experiment": "parveen_test"},
                }
                client.table("messages").insert(in_msg).execute()

                draft_row = {
                    "owner_id": owner_id,
                    "conversation_id": conv_id,
                    "draft_text": generated_reply,
                    "provider_name": provider,
                    "model_name": ai_res.get("model", "qwen/qwen3.8-27b"),
                    "status": "sent" if submission_result == "message_sent_and_verified" else ("approved" if submission_result == "simulated_success" else "awaiting_manual_approval"),
                    "sent_at": now if submission_result in ("simulated_success", "message_sent_and_verified") else None,
                    "send_result": submission_result,
                }
                client.table("reply_drafts").insert(draft_row).execute()

            log_activity(
                event_type="PARVEEN_EXPERIMENT_REPLY",
                description=f"Generated reply for Parveen: '{generated_reply}' via {provider}.",
                metadata={"notification_id": notification_id, "reply": generated_reply, "result": submission_result},
                owner_id=owner_id,
            )
        except Exception as e:
            self.log_diagnostic(owner_id, "DB_PERSISTENCE_ERROR", f"Error persisting to Supabase: {e}", level="WARNING")

        # 15. Update per-owner state
        state["successful_replies_count"] = state.get("successful_replies_count", 0) + 1
        state["is_completed"] = False
        state["is_enabled"] = True
        state.setdefault("processed_notification_ids", []).append(notification_id)
        state.setdefault("processed_message_signatures", []).append(msg_sig)
        state.setdefault("hourly_reply_timestamps", []).append(time.time())

        reply_details = {
            "timestamp": now,
            "incoming_message": message_text,
            "sender": sender_raw,
            "sender_phone": sender_phone or CANONICAL_TARGET_PHONE,
            "generated_reply": generated_reply,
            "provider": provider,
            "model": ai_res.get("model"),
            "latency_ms": ai_res.get("latency_ms"),
            "submission_result": submission_result,
            "native_reply_action_available": has_native_reply,
        }
        state["last_reply_details"] = reply_details
        self.log_diagnostic(owner_id, "ONE_SHOT_COMPLETE", f"Reply processed. Reply: '{generated_reply}'")
        self._save_state(owner_id)

        return {
            "status": "success",
            "reply_text": generated_reply,
            "provider": provider,
            "submission_result": submission_result,
            "one_shot_completed": True,
        }


parveen_experiment_service = ParveenExperimentService()
