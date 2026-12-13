import json
import logging
import re
import uuid
from datetime import datetime, timezone
from typing import List, Dict, Any, Optional
from database import get_supabase
from services.ai_manager import ai_manager
from services.whatsapp_retrieval_service import whatsapp_retrieval_service
from services._tenant import require_owner_id, resolve_db

logger = logging.getLogger(__name__)

# Fallback in-memory store isolated strictly per owner_id:
# _LOCAL_SESSIONS[owner_id][session_id] -> session dict
# _LOCAL_MESSAGES[owner_id][session_id] -> list of message dicts
_LOCAL_SESSIONS: Dict[str, Dict[str, Dict[str, Any]]] = {}
_LOCAL_MESSAGES: Dict[str, Dict[str, List[Dict[str, Any]]]] = {}


class AssistantService:
    @property
    def supabase(self):
        return get_supabase()

    def _owner_sessions(self, owner_id: str) -> Dict[str, Dict[str, Any]]:
        return _LOCAL_SESSIONS.setdefault(owner_id, {})

    def _owner_messages(self, owner_id: str) -> Dict[str, List[Dict[str, Any]]]:
        return _LOCAL_MESSAGES.setdefault(owner_id, {})

    def _verify_session_ownership(self, session_id: str, owner_id: str, client) -> Dict[str, Any]:
        """Ensure session_id exists and belongs to owner_id; raise ValueError otherwise."""
        try:
            res = (
                client.table("assistant_sessions")
                .select("id, owner_id, title, created_at, updated_at, archived_at")
                .eq("id", session_id)
                .eq("owner_id", owner_id)
                .limit(1)
                .execute()
            )
            if res.data:
                return res.data[0]
        except Exception as e:
            logger.error(f"DB verify_session_ownership error: {e}")
            local_session = _LOCAL_SESSIONS.get(owner_id, {}).get(session_id)
            if local_session and local_session.get("owner_id") == owner_id:
                return local_session

        local_session = _LOCAL_SESSIONS.get(owner_id, {}).get(session_id)
        if local_session and local_session.get("owner_id") == owner_id:
            return local_session

        raise ValueError(f"Assistant session '{session_id}' not found for owner")

    def list_sessions(self, owner_id: str = "", db=None) -> List[Dict[str, Any]]:
        """
        Lists all active assistant chat sessions for owner_id,
        enriched with message counts and last message preview.
        """
        owner_id = require_owner_id(owner_id)
        client = resolve_db(db)

        sessions = []
        try:
            res = (
                client.table("assistant_sessions")
                .select("id, owner_id, title, created_at, updated_at, archived_at")
                .eq("owner_id", owner_id)
                .order("updated_at", desc=True)
                .execute()
            )
            if res.data:
                sessions = res.data
        except Exception as e:
            logger.error(f"DB list_sessions error: {e}")
            sessions = list(_LOCAL_SESSIONS.get(owner_id, {}).values())

        if not sessions:
            return []

        session_ids = [s["id"] for s in sessions]
        recent_by_session = {}
        counts_by_session = {}
        try:
            m_res = (
                client.table("assistant_session_messages")
                .select("id, session_id, role, content, created_at")
                .eq("owner_id", owner_id)
                .in_("session_id", session_ids)
                .order("created_at", desc=True)
                .limit(200)
                .execute()
            )
            for m in (m_res.data or []):
                sid = m["session_id"]
                counts_by_session[sid] = counts_by_session.get(sid, 0) + 1
                if sid not in recent_by_session:
                    recent_by_session[sid] = (m.get("content") or "")[:80]
        except Exception as e:
            logger.warning(f"Batch message fetch note: {e}")

        owner_msgs = _LOCAL_MESSAGES.get(owner_id, {})
        enriched_sessions = []
        for s in sessions:
            sid = s["id"]
            msg_count = counts_by_session.get(sid, len(owner_msgs.get(sid, [])))
            last_snippet = recent_by_session.get(sid, "")
            if not last_snippet and sid in owner_msgs and owner_msgs[sid]:
                last_snippet = (owner_msgs[sid][-1].get("content") or "")[:80]

            enriched_sessions.append({
                **s,
                "message_count": msg_count,
                "last_message_preview": last_snippet,
            })

        return enriched_sessions

    def create_session(self, title: str = "New Inquest", owner_id: str = "", db=None) -> Dict[str, Any]:
        """Creates a new persistent assistant chat session for owner_id."""
        owner_id = require_owner_id(owner_id)
        client = resolve_db(db)

        session_id = str(uuid.uuid4())
        now = datetime.now(timezone.utc).isoformat()
        session_data = {
            "id": session_id,
            "owner_id": owner_id,
            "title": title.strip() or "New Inquest",
            "created_at": now,
            "updated_at": now,
            "archived_at": None,
        }

        try:
            res = client.table("assistant_sessions").insert(session_data).execute()
            if res.data:
                return {**res.data[0], "message_count": 0, "last_message_preview": ""}
        except Exception as e:
            logger.error(f"Error persisting session to database: {e}")

        self._owner_sessions(owner_id)[session_id] = session_data
        self._owner_messages(owner_id)[session_id] = []
        return {**session_data, "message_count": 0, "last_message_preview": ""}

    def rename_session(self, session_id: str, new_title: str, owner_id: str = "", db=None) -> Dict[str, Any]:
        """Renames an existing session after verifying ownership."""
        owner_id = require_owner_id(owner_id)
        client = resolve_db(db)
        self._verify_session_ownership(session_id, owner_id, client)

        now = datetime.now(timezone.utc).isoformat()
        clean_title = new_title.strip() or "Untitled Inquest"
        try:
            res = (
                client.table("assistant_sessions")
                .update({"title": clean_title, "updated_at": now})
                .eq("id", session_id)
                .eq("owner_id", owner_id)
                .execute()
            )
            if res.data:
                return res.data[0]
        except Exception as e:
            logger.error(f"Error updating session title in DB: {e}")

        owner_sessions = _LOCAL_SESSIONS.get(owner_id, {})
        if session_id in owner_sessions:
            owner_sessions[session_id]["title"] = clean_title
            owner_sessions[session_id]["updated_at"] = now
            return owner_sessions[session_id]

        raise ValueError(f"Assistant session '{session_id}' not found for owner")

    def delete_session(self, session_id: str, owner_id: str = "", db=None) -> Dict[str, Any]:
        """Deletes a session and its associated messages after verifying ownership."""
        owner_id = require_owner_id(owner_id)
        client = resolve_db(db)
        self._verify_session_ownership(session_id, owner_id, client)

        try:
            (
                client.table("assistant_session_messages")
                .delete()
                .eq("session_id", session_id)
                .eq("owner_id", owner_id)
                .execute()
            )
            (
                client.table("assistant_sessions")
                .delete()
                .eq("id", session_id)
                .eq("owner_id", owner_id)
                .execute()
            )
        except Exception as e:
            logger.error(f"Error deleting session from DB: {e}")

        _LOCAL_SESSIONS.get(owner_id, {}).pop(session_id, None)
        _LOCAL_MESSAGES.get(owner_id, {}).pop(session_id, None)
        return {"success": True, "deleted_session_id": session_id}

    def get_session_messages(self, session_id: str, owner_id: str = "", db=None) -> List[Dict[str, Any]]:
        """
        Fetches all messages for a session in chronological sequence after verifying ownership.
        """
        owner_id = require_owner_id(owner_id)
        client = resolve_db(db)
        self._verify_session_ownership(session_id, owner_id, client)

        messages = []
        try:
            res = (
                client.table("assistant_session_messages")
                .select("id, owner_id, session_id, role, content, context_refs, sequence_number, created_at")
                .eq("session_id", session_id)
                .eq("owner_id", owner_id)
                .order("sequence_number", desc=False)
                .execute()
            )
            if res.data:
                messages = res.data
        except Exception as e:
            logger.error(f"DB get_session_messages error: {e}")
            messages = _LOCAL_MESSAGES.get(owner_id, {}).get(session_id, [])

        formatted_messages = []
        for m in messages:
            ctx_refs = m.get("context_refs") or []
            meta = {}
            wa_ctx = None

            cleaned_refs = []
            for ref in ctx_refs:
                if ref.get("ref_type") == "ai_metadata":
                    meta = ref.get("metadata", {})
                elif ref.get("ref_type") == "whatsapp_evidence":
                    wa_ctx = ref.get("whatsapp_context")
                else:
                    cleaned_refs.append(ref)

            formatted_messages.append({
                "id": m["id"],
                "session_id": m.get("session_id"),
                "role": m.get("role", "user"),
                "content": m.get("content", ""),
                "context_refs": cleaned_refs,
                "metadata": meta,
                "whatsapp_context": wa_ctx,
                "sequence_number": m.get("sequence_number", 0),
                "created_at": m.get("created_at"),
            })

        return formatted_messages

    async def chat(
        self,
        session_id: str,
        prompt: str,
        context_refs: List[Dict[str, Any]] = None,
        attachments: Optional[List[Dict[str, Any]]] = None,
        provider: Optional[str] = None,
        model: Optional[str] = None,
        owner_id: str = "",
        owner_name: str = "User",
        db=None,
    ) -> Dict[str, Any]:
        """
        Executes unified AI conversation scoped strictly to owner_id.
        """
        owner_id = require_owner_id(owner_id)
        client = resolve_db(db)
        resolved_owner_name = (owner_name or "User").strip() or "User"

        # Verify session belongs to owner_id before reading/writing messages
        self._verify_session_ownership(session_id, owner_id, client)

        now = datetime.now(timezone.utc).isoformat()
        context_refs = context_refs or []
        attachments = attachments or []

        # 1. Fetch previous session history
        history_msgs = self.get_session_messages(session_id, owner_id=owner_id, db=client)

        # 2. Record User Message
        user_msg_id = str(uuid.uuid4())
        user_seq = len(history_msgs) + 1
        user_msg = {
            "id": user_msg_id,
            "owner_id": owner_id,
            "session_id": session_id,
            "role": "user",
            "content": prompt,
            "context_refs": context_refs,
            "sequence_number": user_seq,
            "created_at": now,
        }

        try:
            client.table("assistant_session_messages").insert(user_msg).execute()
        except Exception as e:
            logger.error(f"Error persisting user message: {e}")
            self._owner_messages(owner_id).setdefault(session_id, []).append(user_msg)

        # 3. Process Attachments
        attachment_context_text = ""
        for att in attachments:
            fname = att.get("name", "file")
            ftype = att.get("type", "").lower()
            content = att.get("content", "")

            if "whatsapp" in fname.lower() or (fname.endswith(".txt") and (" - " in content or ":" in content)):
                lines = [l.strip() for l in content.splitlines() if l.strip()]
                msg_count = len(lines)
                sample = "\n".join(lines[:10])
                attachment_context_text += (
                    f"\nATTACHED WHATSAPP CHAT EXPORT ('{fname}'):\n"
                    f"- Detected Lines/Messages: {msg_count}\n"
                    f"- Sample Header:\n{sample}\n"
                    f"- Action Ready: User can ratify and import these records into the conversation ledger.\n"
                )
            elif "image" in ftype or fname.endswith((".png", ".jpg", ".jpeg", ".webp")):
                attachment_context_text += (
                    f"\nATTACHED IMAGE ('{fname}'):\n"
                    f"- Visual attachment registered.\n"
                    f"- Image description: {att.get('caption') or 'Screenshot/User photo attached for visual inspection'}\n"
                )
            else:
                attachment_context_text += (
                    f"\nATTACHED DOCUMENT ('{fname}'):\n"
                    f"{content[:2000]}\n"
                )

        # 4. Natural Language Tool & Connector Action Routing (strictly owner-scoped)
        from services.connectors_service import connectors_service
        lower_prompt = prompt.lower()
        tool_execution_result = None
        tool_action_name = None

        if any(w in lower_prompt for w in ["add contact", "create contact", "new contact", "register contact", "save contact"]):
            name_m = re.search(
                r"(?:contact|add|create|new|register)\s+([A-Za-z0-9_\u0600-\u06FF\s]+?)(?:\s+(?:with|phone|number)|\s*$)",
                prompt,
                re.IGNORECASE,
            )
            t_name = name_m.group(1).strip() if name_m else ""
            t_name = re.sub(r"^(contact|new|add|create)\s+", "", t_name, flags=re.I).strip()
            phone_m = re.search(r"(\+?\d[\d\s\-]{8,15}\d)", prompt)
            t_phone = phone_m.group(1).replace(" ", "").replace("-", "") if phone_m else ""
            if t_name and t_phone:
                tool_action_name = "add_contact"
                tool_execution_result = await connectors_service.execute_tool(
                    "add_contact",
                    {
                        "display_name": t_name,
                        "phone": t_phone,
                        "auto_reply_enabled": True,
                        "is_selected": True,
                        "reply_mode": "approval",
                    },
                    owner_id=owner_id,
                    db=client,
                )
            else:
                tool_action_name = "add_contact_needs_details"
                tool_execution_result = {
                    "needs_details": True,
                    "missing": [
                        field for field, val in [("display_name", t_name), ("phone_with_country_code", t_phone)] if not val
                    ],
                    "message": "Ask the user for the missing contact name and/or international phone number (e.g. +91... or +966...) before creating the contact.",
                }

        elif any(w in lower_prompt for w in ["add group", "create group", "new group"]):
            grp_m = re.search(r"(?:add|create|new)\s+group\s+([A-Za-z0-9_\u0600-\u06FF\s\-]+?)(?:\s+(?:with|auto|reply)|\s*$)", prompt, re.IGNORECASE)
            g_name = grp_m.group(1).strip() if grp_m else ""
            if g_name:
                try:
                    grp_row = {
                        "id": str(uuid.uuid4()),
                        "owner_id": owner_id,
                        "group_name": g_name,
                        "auto_reply_enabled": False,
                        "reply_mode": "approval",
                    }
                    g_res = client.table("chatpilot_groups").insert(grp_row).execute()
                    tool_action_name = "add_group"
                    tool_execution_result = {"success": True, "group": (g_res.data or [grp_row])[0]}
                except Exception as grp_err:
                    tool_action_name = "add_group"
                    tool_execution_result = {"success": False, "error": str(grp_err)}
            else:
                tool_action_name = "add_group_needs_details"
                tool_execution_result = {
                    "needs_details": True,
                    "missing": ["group_name"],
                    "message": "Ask the user for the exact WhatsApp group name they want to add.",
                }

        elif any(w in lower_prompt for w in ["remember", "add memory", "save memory", "never call"]):
            all_c = []
            try:
                c_res = client.table("contacts").select("id, display_name").eq("owner_id", owner_id).execute()
                all_c = c_res.data or []
            except Exception:
                pass
            matched_c = next((c for c in all_c if (c.get("display_name") or "").lower().strip() in lower_prompt and len((c.get("display_name") or "").strip()) >= 2), None)
            if matched_c:
                try:
                    mem_row = {
                        "id": str(uuid.uuid4()),
                        "owner_id": owner_id,
                        "contact_id": matched_c["id"],
                        "memory_type": "instruction",
                        "content": prompt.strip(),
                    }
                    client.table("contact_memory").insert(mem_row).execute()
                    tool_action_name = "add_contact_memory"
                    tool_execution_result = {"success": True, "contact": matched_c["display_name"], "memory": prompt.strip()}
                except Exception as mem_err:
                    tool_action_name = "add_contact_memory"
                    tool_execution_result = {"success": False, "error": str(mem_err)}

        elif any(w in lower_prompt for w in ["auto reply", "auto-reply", "autoreply", "select", "disable", "enable", "turn on", "turn off"]):
            all_c = []
            try:
                c_res = client.table("contacts").select("id, display_name, phone_e164").eq("owner_id", owner_id).execute()
                all_c = c_res.data or []
            except Exception:
                pass

            target_contact = None
            for c in all_c:
                cname = (c.get("display_name") or "").lower().strip()
                if cname and len(cname) >= 3 and cname in lower_prompt:
                    target_contact = c["display_name"]
                    break

            if target_contact:
                is_disable = any(w in lower_prompt for w in ["disable", "turn off", "stop", "remove"])
                should_auto = not is_disable
                should_select = not is_disable

                tool_action_name = "update_contact_preference"
                tool_execution_result = await connectors_service.execute_tool(
                    "update_contact_preference",
                    {
                        "contact_name": target_contact,
                        "is_selected": should_select,
                        "auto_reply_enabled": should_auto,
                        "reply_mode": "automatic" if should_auto else "approval",
                    },
                    owner_id=owner_id,
                    db=client,
                )

        elif any(w in lower_prompt for w in ["drive", "find document", "find file", "search files"]):
            tool_action_name = "search_drive_files"
            tool_execution_result = await connectors_service.execute_tool(
                "search_drive_files",
                {"query": "project"},
                owner_id=owner_id,
                db=client,
            )

        elif any(w in lower_prompt for w in ["gmail", "email", "mail", "inbox"]):
            if "draft" in lower_prompt:
                tool_action_name = "draft_email"
                tool_execution_result = await connectors_service.execute_tool(
                    "draft_email",
                    {"to": "", "subject": "Draft Email", "body": ""},
                    owner_id=owner_id,
                    db=client,
                )
            else:
                tool_action_name = "search_emails"
                tool_execution_result = await connectors_service.execute_tool(
                    "search_emails",
                    {"query": "recent"},
                    owner_id=owner_id,
                    db=client,
                )

        elif any(w in lower_prompt for w in ["calendar", "schedule", "events", "meeting tomorrow"]):
            tool_action_name = "view_calendar_events"
            tool_execution_result = await connectors_service.execute_tool(
                "view_calendar_events",
                {},
                owner_id=owner_id,
                db=client,
            )

        # 5. Retrieve WhatsApp Historical Records if relevant
        retrieval_result = whatsapp_retrieval_service.detect_intent_and_retrieve(
            prompt=prompt,
            context_refs=context_refs,
            owner_id=owner_id,
            owner_name=resolved_owner_name,
            db=client,
        )

        whatsapp_evidence_text = ""
        whatsapp_context_payload = None

        if retrieval_result.get("has_whatsapp_context"):
            whatsapp_evidence_text = retrieval_result.get("evidence_text", "")
            whatsapp_context_payload = {
                "contact": retrieval_result.get("contact"),
                "intent": retrieval_result.get("intent"),
                "latest_outgoing": retrieval_result.get("latest_outgoing"),
                "latest_incoming": retrieval_result.get("latest_incoming"),
                "messages": retrieval_result.get("messages", []),
            }

        # 6. Live Database Statistics & Contact Registry Context (strictly owner-scoped)
        db_stats_text = ""
        try:
            c_res = (
                client.table("contacts")
                .select("id, display_name, phone_e164, is_selected, auto_reply_enabled, reply_mode, preferred_language")
                .eq("owner_id", owner_id)
                .execute()
            )
            g_res = (
                client.table("chatpilot_groups")
                .select("id, group_name, auto_reply_enabled, reply_mode")
                .eq("owner_id", owner_id)
                .execute()
            )
            all_contacts = c_res.data or []
            all_groups = g_res.data or []
            selected_contacts = [c["display_name"] for c in all_contacts if c.get("is_selected")]
            auto_reply_contacts = [c["display_name"] for c in all_contacts if c.get("auto_reply_enabled")]
            sample_contacts = [
                f"{c['display_name']} ({c.get('phone_e164') or 'no-phone'}, {c.get('reply_mode') or 'approval'})"
                for c in all_contacts[:30]
            ]
            group_names = [
                f"{g.get('group_name')} ({'auto' if g.get('auto_reply_enabled') else 'manual'})"
                for g in all_groups[:20]
            ]
            db_stats_text = (
                f"DATABASE & CONTACT REGISTRY:\n"
                f"- Total Contacts in Database: {len(all_contacts)}\n"
                f"- Selected Contacts for Auto-Reply ({len(selected_contacts)}): {', '.join(selected_contacts) if selected_contacts else 'None'}\n"
                f"- Contacts with Auto-Reply Enabled: {', '.join(auto_reply_contacts) if auto_reply_contacts else 'None'}\n"
                f"- Contacts Sample: {', '.join(sample_contacts) if sample_contacts else 'None yet'}\n"
                f"- WhatsApp Groups ({len(all_groups)}): {', '.join(group_names) if group_names else 'None yet'}\n"
            )
        except Exception as e:
            logger.error(f"Error compiling db stats for assistant: {e}")

        recent_activity_text = ""
        try:
            act_res = (
                client.table("activity_logs")
                .select("created_at, event_type, description")
                .eq("owner_id", owner_id)
                .order("created_at", desc=True)
                .limit(10)
                .execute()
            )
            if act_res.data:
                act_lines = [f"[{a.get('created_at', '')[:19]}] {a.get('event_type')}: {a.get('description')}" for a in act_res.data]
                recent_activity_text = "LIVE ACTIVITY LOGS (RECENT EVENTS & MESSAGES):\n" + "\n".join(act_lines) + "\n"
        except Exception as e:
            logger.warning(f"Error fetching recent activity for assistant: {e}")

        recent_replies_text = ""
        try:
            rep_res = (
                client.table("reply_drafts")
                .select("created_at, draft_text, status")
                .eq("owner_id", owner_id)
                .order("created_at", desc=True)
                .limit(5)
                .execute()
            )
            if rep_res.data:
                rep_lines = [f"[{r.get('created_at', '')[:19]}] Reply: '{r.get('draft_text')}' | Status: {r.get('status')}" for r in rep_res.data]
                recent_replies_text = "RECENT AUTO-REPLIES & GENERATED RESPONSES:\n" + "\n".join(rep_lines) + "\n"
        except Exception as e:
            logger.warning(f"Error fetching recent replies for assistant: {e}")

        tool_result_text = ""
        if tool_execution_result:
            tool_result_text = f"\nVERIFIED TOOL & CONNECTOR EXECUTION RESULT ({tool_action_name}):\n{json.dumps(tool_execution_result, indent=2)}\n"

        # 7. Compile Live System Instructions
        system_instructions = (
            f"You are ChatPilot Assistant, the private executive AI Co-Pilot for {resolved_owner_name}.\n"
            "You are a capable general-purpose assistant that directly controls ChatPilot's database, connected applications (Google Drive, Gmail, Google Calendar, GitHub, MCP), and WhatsApp archives.\n\n"
            f"{db_stats_text}\n"
            f"{recent_activity_text}\n"
            f"{recent_replies_text}\n"
            f"{tool_result_text}\n"
            f"{attachment_context_text}\n"
            f"{whatsapp_evidence_text}\n\n"
            "CAPABILITIES & INSTRUCTIONS:\n"
            "1. You HAVE real-time access to live WhatsApp activity, contact management, groups, memories, and the database. You CAN add/update contacts, add WhatsApp groups, save contact memories/instructions, update auto-reply rules, and inspect conversations.\n"
            "2. If a user asks to perform an action (like adding a contact or group) and required details are missing (see tool result `needs_details`), politely ask the user for those specific details (such as full name + phone number with country code like +91 or +966) so you can complete it.\n"
            "3. When answering about Google Drive, Gmail, Calendar, or GitHub, use the verified connector data provided above.\n"
            "4. If an attachment is present (such as a WhatsApp .txt export or document), analyze its content thoroughly and summarize or offer import ratification.\n"
            "5. For WhatsApp queries, quote exact timestamps and verified messages from the archive.\n"
            "6. APP SECTION GUIDE (use this whenever the user asks how to use any part of ChatPilot AI):\n"
            "   - Overview: Quick summary of contacts, pending replies, AI model status, and device connection.\n"
            "   - Ask ChatPilot: AI assistant to query chats, manage contacts/groups/memories, analyze attachments, and control connected tools.\n"
            "   - Reply Inbox: Review, edit, approve, reject, or regenerate AI drafts before sending when Hold for Approval is active.\n"
            "   - Contacts & Ledger: Add contacts (+ Add Correspondent), open any Correspondent Dossier (Sections A-E: Basic Info, Reply Behavior, Language & Style, Cognitive Memory, Safety & Eligibility), and import WhatsApp .txt/.zip exports.\n"
            "   - WhatsApp Groups: Add groups and configure per-group auto-reply or approval mode.\n"
            "   - AI Providers: Choose default AI model (Groq, Gemini, OpenRouter), test connections, configure custom API keys, and view token usage.\n"
            "   - Activity Logs & Dataset Audit: Inspect live incoming/outgoing events, reply generation status, and imported training samples.\n"
            "   - Subscription & Quotas / Help Center / Settings: Manage plan & daily reset timezone, replay the tutorial video, toggle Master Auto-Reply, and on Android grant Notification Access + disable Battery Saver restrictions.\n"
            "7. Answer naturally, authoritatively, and concisely in clean Markdown with bullets where helpful."
        )

        dialogue_messages = []
        for m in history_msgs[-6:]:
            dialogue_messages.append({
                "role": m.get("role", "user"),
                "content": m.get("content", ""),
            })
        dialogue_messages.append({"role": "user", "content": prompt})

        try:
            ai_response = await ai_manager.generate_response(
                messages=dialogue_messages,
                system_prompt=system_instructions,
                preferred_provider=provider,
                preferred_model=model,
                max_tokens=500,
                owner_id=owner_id,
                db=client,
            )
            reply_content = ai_response.get("content", "I reviewed the available conversation records.")
            provider_used = ai_response.get("provider", "groq")
            latency_ms = ai_response.get("latency_ms", 0)
        except Exception as ai_err:
            logger.warning(f"AI Manager generation note: {ai_err}")
            if tool_execution_result:
                reply_content = f"Action processed successfully: {tool_action_name}.\n\nDetails: {json.dumps(tool_execution_result, indent=2)}"
            elif recent_activity_text:
                reply_content = f"I am connected to your live records. Here is the latest activity status:\n\n{recent_activity_text}\n(Note: AI inference is currently operating on cached database context)."
            else:
                reply_content = "ChatPilot is online and connected to your database and WhatsApp archives. How can I assist you with your contacts or settings today?"
            provider_used = "system_offline_fallback"
            latency_ms = 45
            ai_response = {"content": reply_content, "provider": provider_used, "model": "rule_engine", "latency_ms": latency_ms}

        combined_refs = list(context_refs)
        combined_refs.append({
            "ref_type": "ai_metadata",
            "metadata": {
                "provider": provider_used,
                "model": ai_response.get("model", ""),
                "latency_ms": latency_ms,
            },
        })

        if whatsapp_context_payload:
            combined_refs.append({
                "ref_type": "whatsapp_evidence",
                "whatsapp_context": whatsapp_context_payload,
            })

        assistant_msg_id = str(uuid.uuid4())
        assistant_seq = user_seq + 1

        db_assistant_msg = {
            "id": assistant_msg_id,
            "owner_id": owner_id,
            "session_id": session_id,
            "role": "assistant",
            "content": reply_content,
            "context_refs": combined_refs,
            "sequence_number": assistant_seq,
            "created_at": datetime.now(timezone.utc).isoformat(),
        }

        try:
            client.table("assistant_session_messages").insert(db_assistant_msg).execute()
            client.table("assistant_sessions").update({
                "updated_at": datetime.now(timezone.utc).isoformat()
            }).eq("id", session_id).eq("owner_id", owner_id).execute()
        except Exception as e:
            logger.error(f"Error persisting assistant message: {e}")
            self._owner_messages(owner_id).setdefault(session_id, []).append(db_assistant_msg)
            owner_sessions = _LOCAL_SESSIONS.get(owner_id, {})
            if session_id in owner_sessions:
                owner_sessions[session_id]["updated_at"] = datetime.now(timezone.utc).isoformat()

        if len(history_msgs) == 0:
            suggested_title = prompt.strip()[:40]
            if len(prompt.strip()) > 40:
                suggested_title += "..."
            self.rename_session(session_id, suggested_title, owner_id=owner_id, db=client)

        return {
            "id": assistant_msg_id,
            "session_id": session_id,
            "role": "assistant",
            "content": reply_content,
            "context_refs": context_refs,
            "metadata": {
                "provider": provider_used,
                "model": ai_response.get("model", ""),
                "latency_ms": latency_ms,
            },
            "whatsapp_context": whatsapp_context_payload,
            "sequence_number": assistant_seq,
            "created_at": db_assistant_msg["created_at"],
        }


assistant_service = AssistantService()
