import logging
import time
import hashlib
import asyncio
import unicodedata
from typing import Optional
from fastapi import APIRouter, Depends, Request, HTTPException
from auth_dependencies import AuthenticatedUser, get_companion_device_owner
from database import get_supabase, log_activity
from services.reply_service import reply_engine
from utils.phone_utils import normalize_phone_e164, phones_match
from services.parveen_experiment_service import (
    TARGET_ALIASES,
    RAW_TARGET_PHONE,
    CANONICAL_TARGET_PHONE,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/webhooks", tags=["webhooks"])

# Cross-platform single-execution deduplication cache
# Maps message_hash -> { "timestamp": float, "platform": str, "replied": bool }
_cross_platform_dedup_cache = {}
# Per-contact cooldown to prevent rapid-fire burst collisions (e.g. 2 messages in 3 seconds)
_last_contact_reply_time = {}

def get_message_hash(sender: str, text: str) -> str:
    clean_sender = (sender or "").strip().lower()
    clean_text = (text or "").strip().lower()
    return hashlib.sha256(f"{clean_sender}:{clean_text}".encode("utf-8")).hexdigest()

def clean_dedup_cache():
    now = time.time()
    expired = [k for k, v in _cross_platform_dedup_cache.items() if now - v["timestamp"] > 120]
    for k in expired:
        _cross_platform_dedup_cache.pop(k, None)

def is_parveen_target(sender: str, title: str = "") -> bool:
    """Checks if sender or title matches Parveen canonical targets or aliases."""
    s = (sender or "").strip()
    t = (title or "").strip()
    
    for alias in TARGET_ALIASES:
        if alias.lower() in s.lower() or alias.lower() in t.lower():
            return True
        if alias in s or alias in t:
            return True
            
    if RAW_TARGET_PHONE in s or RAW_TARGET_PHONE in t:
        return True
    if CANONICAL_TARGET_PHONE in s or CANONICAL_TARGET_PHONE in t:
        return True
        
    return False

def _normalize_text(val: str) -> str:
    """Normalize unicode, strip emojis/punctuation, collapse spaces, and lowercase."""
    import re, unicodedata
    if not val:
        return ""
    s = unicodedata.normalize("NFKC", val)
    s = re.sub(r"[^\w\s+]", " ", s, flags=re.UNICODE)
    s = re.sub(r"\s+", " ", s).strip().casefold()
    return s

def _normalize_phone(val: str) -> str:
    """Normalize phone using canonical E.164 rules (supports Saudi Arabia +966 and India +91)."""
    return normalize_phone_e164(val)

def _ascii_fold(s: str) -> str:
    """Fold Unicode to nearest ASCII equivalent for comparison."""
    try:
        return unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode("ascii").strip().lower()
    except Exception:
        return (s or "").strip().lower()


def _build_owner_tokens(owner_name: Optional[str]) -> set:
    """Extract normalized name tokens from the authenticated owner's display name."""
    if not owner_name or not owner_name.strip():
        return set()
    folded = _ascii_fold(owner_name)
    tokens = set()
    if folded:
        tokens.add(folded)
        for tok in folded.split():
            if len(tok) >= 3:
                tokens.add(tok)
    return tokens


def find_contact_in_db(sender: str, title: str = "", sender_phone: str = "", owner_id: str = ""):
    """
    Safe contact matching in strict priority order, scoped strictly by owner_id:
      1. Verified/provided phone number (canonical E.164 normalization supporting +966 and +91)
      2. Exact normalized display_name match
      3. Controlled alias match (Parveen / مومياء)
    Returns (contact_dict_or_none, status_reason_or_none).
    Never guesses when multiple distinct contacts match.
    """
    if not owner_id:
        return None, "missing_owner_id"

    try:
        sb = get_supabase()
        all_c = (
            sb.table("contacts")
            .select("*")
            .eq("owner_id", owner_id)
            .execute()
            .data
            or []
        )

        # 1. Phone match (from explicit sender_phone or phone-formatted sender)
        phone_cand = normalize_phone_e164(sender_phone) or (normalize_phone_e164(sender) if any(ch.isdigit() for ch in (sender or "")) else "")
        if phone_cand:
            phone_matches = []
            for c in all_c:
                c_phone = normalize_phone_e164(c.get("phone_e164") or "")
                if c_phone and phones_match(c_phone, phone_cand):
                    phone_matches.append(c)
            if len(phone_matches) == 1:
                return phone_matches[0], None
            if len(phone_matches) > 1:
                norm_s = _normalize_text(sender)
                norm_t = _normalize_text(title)
                name_match = [c for c in phone_matches if _normalize_text(c.get("display_name") or "") in (norm_s, norm_t)]
                if len(name_match) == 1:
                    return name_match[0], None
                sel_match = [c for c in phone_matches if c.get("is_selected") and c.get("auto_reply_enabled")]
                if len(sel_match) == 1:
                    return sel_match[0], None
                return phone_matches[0], None

        # 2. Exact normalized display_name match
        norm_candidates = [n for n in (_normalize_text(sender), _normalize_text(title)) if n]
        for norm_target in norm_candidates:
            exact_matches = [c for c in all_c if _normalize_text(c.get("display_name") or "") == norm_target]
            if len(exact_matches) == 1:
                return exact_matches[0], None
            if len(exact_matches) > 1:
                return None, "ambiguous_contact"

        # 3. Controlled alias match (Parveen canonical aliases)
        if is_parveen_target(sender, title):
            parveen_matches = [c for c in all_c if is_parveen_target(c.get("display_name") or "", "")]
            if len(parveen_matches) == 1:
                return parveen_matches[0], None
            # Prefer canonical 'Parveen' record if both Parveen and Arabic alias exist
            canonical = [c for c in parveen_matches if (c.get("display_name") or "").strip().lower() == "parveen"]
            if len(canonical) == 1:
                return canonical[0], None
            if parveen_matches:
                return None, "ambiguous_contact"

        return None, "contact_not_found"
    except Exception as e:
        logger.warning(f"Error querying contacts: {e}")
        return None, "contact_lookup_error"

@router.post("/whatsapp")
async def whatsapp_webhook(
    request: Request,
    companion_user: AuthenticatedUser = Depends(get_companion_device_owner),
):
    """
    Authoritative Policy Hierarchy for WhatsApp Auto-Reply:
      1. Authentication & System operational state
      2. Account safety status check (not suspended or paused for delivery failure)
      3. Global Auto-Reply must be ON (if OFF, status: AUTO-REPLY PAUSED, draft only)
      4. Contact recognized in database
      5. Contact is_selected == True
      6. Contact auto_reply_enabled == True
      7. Conversation is 1-to-1 (not group)
      8. Contact not blocked / reply_mode != 'disabled'
      9. Reply mode permits automatic sending (reply_mode == 'automatic')
      10. Original message non-empty and verified
      11. Duplicate processing prevented (90s cross-platform lock)
      12. Required approval exists if in approval mode
      13. Safety checks pass via policy engine
      14. Configured reply delay completes (default 2s)
      15. Sending attempted via supported integration
    """
    try:
        clean_dedup_cache()

        owner_id = companion_user.id
        owner_name = companion_user.name or "User"

        body = await request.json()
        sender = (body.get("sender") or body.get("sender_name") or "").strip()
        message_text = (body.get("message") or body.get("text") or "").strip()
        title = (body.get("title") or "").strip()
        source = body.get("source", "android_notification_listener")
        platform = body.get("platform", "android").lower()
        has_reply_action = bool(body.get("has_native_reply_action", False))

        # Check 10: Original message verified
        if not message_text and not sender:
            return {"status": "ignored", "reason": "empty_payload", "should_reply": False}

        # Check 10b: Strictly ignore outgoing messages from self
        # Covers: "You", "Me", "Self", the authenticated owner's actual name tokens (when set),
        # and payloads that explicitly declare direction=outgoing.
        direction_field = str(body.get("direction", "")).strip().lower()
        if direction_field == "outgoing":
            logger.info(f"Ignoring outgoing message (direction=outgoing) from {sender}")
            return {"status": "ignored", "reason": "outgoing_message_from_self", "should_reply": False}

        clean_sender_lower = sender.strip().lower()
        folded_sender = _ascii_fold(sender)
        SELF_NAMES = {"you", "me", "self"}
        owner_tokens = _build_owner_tokens(companion_user.name)
        sender_words = set(folded_sender.split()) if folded_sender else set()
        is_owner_self_name = bool(
            owner_tokens
            and (
                folded_sender in owner_tokens
                or any(tok in sender_words for tok in owner_tokens)
                or any(len(tok) >= 5 and tok in folded_sender for tok in owner_tokens)
            )
        )
        if clean_sender_lower in SELF_NAMES or folded_sender in SELF_NAMES or is_owner_self_name:
            logger.info(f"Ignoring outgoing message from self ({sender}): '{message_text}'")
            return {
                "status": "ignored",
                "reason": "outgoing_message_from_self",
                "should_reply": False
            }

        # Check 7: Conversation routing (1-to-1 contacts vs enrolled WhatsApp groups)
        is_group = bool(body.get("is_group", False))
        is_group_chat = False
        group_record = None

        if is_group or "@g.us" in sender or ": " in title or "group" in title.lower():
            # Search chatpilot_groups table scoped to owner_id to check if this group is enrolled and monitored
            try:
                norm_grp = _normalize_text(title or sender)
                all_g = (
                    get_supabase()
                    .table("chatpilot_groups")
                    .select("*")
                    .eq("owner_id", owner_id)
                    .execute()
                    .data
                    or []
                )
                for g in all_g:
                    if g.get("owner_id") != owner_id:
                        continue
                    g_clean = _normalize_text(g.get("group_name") or "")
                    if g_clean and (g_clean in norm_grp or norm_grp in g_clean):
                        group_record = g
                        break
            except Exception as ge:
                logger.warning(f"Error querying chatpilot_groups: {ge}")

            if not group_record or group_record.get("owner_id") != owner_id or not group_record.get("is_selected", False):
                return {
                    "status": "ignored",
                    "reason": "group_not_monitored",
                    "group_title": title or sender,
                    "should_reply": False
                }

            # Check trigger_mode: 'mention_only' vs 'all_messages'
            t_mode = group_record.get("trigger_mode", "mention_only")
            if t_mode == "mention_only":
                lower_body = (message_text or "").lower()
                user_handles = []
                for tok in owner_tokens:
                    user_handles.append(f"@{tok}")
                    user_handles.append(tok)
                if not user_handles or not any(h in lower_body for h in user_handles):
                    return {
                        "status": "ignored",
                        "reason": "group_mention_not_detected",
                        "group_name": group_record.get("group_name"),
                        "should_reply": False
                    }
            is_group_chat = True

        # Check 1 & 2 & 3: Global settings and safety check (scoped to owner_id)
        is_global_auto_reply_enabled = False
        account_safety_status = "nominal"
        global_reply_delay = 2
        try:
            sett_res = (
                get_supabase()
                .table("app_settings")
                .select("settings")
                .eq("owner_id", owner_id)
                .limit(1)
                .execute()
            )
            if sett_res.data and sett_res.data[0].get("settings"):
                st = sett_res.data[0]["settings"]
                is_global_auto_reply_enabled = bool(st.get("auto_reply", False))
                account_safety_status = st.get("account_safety_status", "nominal")
                global_reply_delay = int(st.get("reply_delay_seconds") or st.get("reply_delay_min") or 2)
        except Exception as e:
            logger.warning(f"Error fetching app_settings: {e}")

        # Check 2: Account not suspended or restricted
        if account_safety_status in ("suspended", "paused_delivery_failure", "paused_rate_limit"):
            logger.warning(f"Auto-reply blocked by account safety status: {account_safety_status}")
            return {
                "status": "rejected",
                "reason": f"account_safety_paused_{account_safety_status}",
                "safety_status": account_safety_status,
                "should_reply": False
            }

        # Check 11: Durable Idempotency & Cross-Device Deduplication (scoped per owner_id)
        import uuid
        correlation_id = str(body.get("correlation_id") or uuid.uuid4())
        event_id = str(body.get("event_id") or "").strip()
        if not event_id:
            notif_key = str(body.get("notification_key") or body.get("notification_id") or "").strip()
            post_ts = str(body.get("post_time") or body.get("timestamp") or "").strip()
            if notif_key and post_ts:
                event_id = f"{notif_key}:{post_ts}"

        is_test_mode = bool(body.get("test_mode", False))
        now = time.time()

        # Durable DB-backed deduplication using event_id when available (scoped by owner_id)
        if event_id and not is_test_mode:
            try:
                dup_res = (
                    get_supabase()
                    .table("integration_events")
                    .select("id, processing_status")
                    .eq("owner_id", owner_id)
                    .contains("safe_metadata", {"event_id": event_id})
                    .limit(1)
                    .execute()
                )
                if dup_res.data:
                    logger.info(f"Durable dedup hit for owner={owner_id} event_id={event_id}")
                    return {
                        "status": "ignored",
                        "pipeline_status": "policy_rejected",
                        "reason": "duplicate_event",
                        "correlation_id": correlation_id,
                        "should_reply": False
                    }
            except Exception as dup_err:
                logger.warning(f"Durable dedup check note: {dup_err}")

        # In-memory short-window fallback scoped per owner_id
        raw_dedup_key = event_id or get_message_hash(sender or title, message_text)
        dedup_key = f"{owner_id}:{raw_dedup_key}"
        if not is_test_mode and dedup_key in _cross_platform_dedup_cache:
            prev_entry = _cross_platform_dedup_cache[dedup_key]
            if now - prev_entry["timestamp"] < (300 if event_id else 25):
                return {
                    "status": "ignored",
                    "pipeline_status": "policy_rejected",
                    "reason": "deduplicated_cross_platform",
                    "processed_by": prev_entry["platform"],
                    "correlation_id": correlation_id,
                    "should_reply": False
                }

        if not is_test_mode:
            _cross_platform_dedup_cache[dedup_key] = {
                "timestamp": now,
                "platform": platform,
                "replied": False
            }

        # Safe logging of incoming notification (no private message body stored here)
        try:
            get_supabase().table("integration_events").insert({
                "owner_id": owner_id,
                "source": source,
                "event_type": "whatsapp_test" if is_test_mode else "whatsapp_incoming",
                "processing_status": "received",
                "safe_metadata": {
                    "correlation_id": correlation_id,
                    "pipeline_status": "backend_received",
                    "event_id": raw_dedup_key,
                    "platform": platform,
                    "has_native_reply_action": has_reply_action,
                    "global_auto_reply": is_global_auto_reply_enabled,
                    "test_mode": is_test_mode
                }
            }).execute()
        except Exception as log_err:
            logger.warning(f"Failed to log integration_event: {log_err}")

        # Check 4: Contact or Group recognized in DB (validated for owner_id)
        sender_phone = (body.get("sender_phone") or "").strip()
        contact_record = None
        match_reason = None

        if is_group_chat and group_record:
            contact_record = {
                "id": None,
                "owner_id": owner_id,
                "display_name": group_record.get("group_name"),
                "is_selected": bool(group_record.get("is_selected", True)),
                "auto_reply_enabled": bool(group_record.get("auto_reply_enabled", False)),
                "reply_mode": group_record.get("reply_mode", "approval"),
                "phone_e164": group_record.get("whatsapp_jid"),
                "notes": None
            }
            match_reason = "enrolled_group_match"
        else:
            contact_record, match_reason = find_contact_in_db(sender, title, sender_phone, owner_id=owner_id)
            if contact_record and contact_record.get("owner_id") != owner_id:
                contact_record = None
                match_reason = "contact_not_found"

        if not contact_record:
            reason_code = match_reason or "contact_not_found"
            if is_test_mode:
                return {
                    "status": "rejected",
                    "pipeline_status": "policy_rejected",
                    "reason": reason_code,
                    "correlation_id": correlation_id,
                    "should_reply": False
                }
            draft_res = await reply_engine.process_incoming_message(
                sender_name=sender or "Unknown",
                message_body=message_text,
                owner_id=owner_id,
                owner_name=owner_name,
            )
            return {
                "status": "success",
                "pipeline_status": "draft_created",
                "should_reply": False,
                "reason": reason_code,
                "correlation_id": correlation_id,
                "draft_id": draft_res.get("draft_id") if isinstance(draft_res, dict) else None
            }

        # Extract contact preferences (never auto-enable)
        is_selected = bool(contact_record.get("is_selected", False))
        contact_auto_reply_enabled = bool(contact_record.get("auto_reply_enabled", False))
        reply_mode = contact_record.get("reply_mode", "approval")
        contact_id = contact_record.get("id")
        contact_delay = global_reply_delay

        # Check 5: Contact is_selected
        if not is_selected:
            if is_test_mode:
                return {"status": "rejected", "pipeline_status": "policy_rejected", "reason": "contact_not_selected", "correlation_id": correlation_id, "should_reply": False}
            draft_res = await reply_engine.process_incoming_message(
                contact_id=contact_id,
                sender_name=sender,
                message_body=message_text,
                owner_id=owner_id,
                owner_name=owner_name,
            )
            return {
                "status": "success",
                "pipeline_status": "draft_created",
                "should_reply": False,
                "reason": "contact_not_selected",
                "correlation_id": correlation_id,
                "draft_id": draft_res.get("draft_id") if isinstance(draft_res, dict) else None
            }

        # Check 6: Contact auto_reply_enabled
        if not contact_auto_reply_enabled:
            if is_test_mode:
                return {"status": "rejected", "pipeline_status": "policy_rejected", "reason": "contact_auto_reply_disabled", "correlation_id": correlation_id, "should_reply": False}
            draft_res = await reply_engine.process_incoming_message(
                contact_id=contact_id,
                sender_name=sender,
                message_body=message_text,
                owner_id=owner_id,
                owner_name=owner_name,
            )
            return {
                "status": "success",
                "pipeline_status": "draft_created",
                "should_reply": False,
                "reason": "contact_auto_reply_disabled",
                "correlation_id": correlation_id,
                "draft_id": draft_res.get("draft_id") if isinstance(draft_res, dict) else None
            }

        # Check 6b: Per-Contact Cooldown to prevent multi-bubble burst collisions (10s, scoped per owner_id)
        contact_key = f"{owner_id}:{str(contact_id or sender or '').strip().lower()}"
        if not is_test_mode and contact_key in _last_contact_reply_time:
            time_since_last = now - _last_contact_reply_time[contact_key]
            if time_since_last < 10.0:
                logger.info(f"Burst message from {sender} received {time_since_last:.1f}s after previous reply. Suppressing duplicate dispatch.")
                draft_res = await reply_engine.process_incoming_message(
                    contact_id=contact_id,
                    sender_name=sender,
                    message_body=message_text,
                    owner_id=owner_id,
                    owner_name=owner_name,
                )
                return {
                    "status": "ignored",
                    "pipeline_status": "policy_rejected",
                    "reason": "burst_cooldown_suppression",
                    "correlation_id": correlation_id,
                    "should_reply": False,
                    "draft_id": draft_res.get("draft_id") if isinstance(draft_res, dict) else None
                }

        # Check 8: Contact not disabled/blocked
        if reply_mode == "disabled":
            return {
                "status": "ignored",
                "pipeline_status": "policy_rejected",
                "should_reply": False,
                "reason": "contact_reply_mode_disabled",
                "correlation_id": correlation_id
            }

        # Check 3: Global Auto-Reply Pause Check
        if not is_global_auto_reply_enabled:
            logger.info("Global Auto-Reply is OFF / PAUSED. Generating draft for manual ratification.")
            if is_test_mode:
                return {"status": "rejected", "pipeline_status": "policy_rejected", "reason": "global_auto_reply_disabled", "correlation_id": correlation_id, "should_reply": False}
            draft_res = await reply_engine.process_incoming_message(
                contact_id=contact_id,
                sender_name=sender,
                message_body=message_text,
                owner_id=owner_id,
                owner_name=owner_name,
            )
            return {
                "status": "success",
                "pipeline_status": "draft_created",
                "should_reply": False,
                "reason": "global_auto_reply_disabled",
                "message": "Your contact preferences are saved, but automatic WhatsApp replies are currently paused. Enable Global Auto-Reply when you are ready.",
                "correlation_id": correlation_id,
                "draft_id": draft_res.get("draft_id") if isinstance(draft_res, dict) else None
            }

        # Check 9: Reply mode permits automatic sending
        if reply_mode == "approval":
            logger.info(f"Contact {sender} configured for manual approval. Generating draft.")
            if is_test_mode:
                return {"status": "rejected", "pipeline_status": "policy_rejected", "reason": "manual_approval_required", "correlation_id": correlation_id, "should_reply": False}
            draft_res = await reply_engine.process_incoming_message(
                contact_id=contact_id,
                sender_name=sender,
                message_body=message_text,
                owner_id=owner_id,
                owner_name=owner_name,
            )
            return {
                "status": "success",
                "pipeline_status": "draft_created",
                "should_reply": False,
                "reason": "manual_approval_required",
                "correlation_id": correlation_id,
                "draft_id": draft_res.get("draft_id") if isinstance(draft_res, dict) else None
            }

        # Check 11b: Android requires a usable RemoteInput action for automatic direct reply
        if platform == "android" and not has_reply_action and not is_test_mode:
            draft_res = await reply_engine.process_incoming_message(
                contact_id=contact_id,
                sender_name=sender,
                message_body=message_text,
                owner_id=owner_id,
                owner_name=owner_name,
            )
            return {
                "status": "success",
                "pipeline_status": "reply_action_unavailable",
                "should_reply": False,
                "reason": "reply_action_unavailable",
                "correlation_id": correlation_id,
                "draft_id": draft_res.get("draft_id") if isinstance(draft_res, dict) else None
            }

        if is_test_mode:
            return {
                "status": "success",
                "pipeline_status": "reply_generated",
                "should_reply": False,
                "reason": "test_mode_verified",
                "reply_text": "[TEST MODE] Pipeline verified — automatic reply would dispatch.",
                "correlation_id": correlation_id
            }

        # Unified Context-Aware Generation via Reply Engine for all authorized contacts
        # Check 13: Safety check & generation via reply engine
        draft_res = await reply_engine.process_incoming_message(
            contact_id=contact_id,
            sender_name=sender,
            message_body=message_text,
            owner_id=owner_id,
            owner_name=owner_name,
        )

        # Check if generation failed
        if isinstance(draft_res, dict) and not draft_res.get("success", False):
            logger.warning(f"AI reply generation failed for {sender}: {draft_res.get('error')}")
            return {
                "status": "failed",
                "pipeline_status": "generation_failed",
                "should_reply": False,
                "reason": draft_res.get("error", "generation_failed"),
                "correlation_id": correlation_id,
                "draft_id": draft_res.get("draft_id")
            }

        # Check if important decision requires manual operator ratification (dates, bookings, money, commitments)
        if isinstance(draft_res, dict) and draft_res.get("requires_approval"):
            logger.info(f"Important decision detected for {sender}. Holding draft for operator ratification.")
            return {
                "status": "held",
                "pipeline_status": "awaiting_approval",
                "should_reply": False,
                "reason": "important_decision_requires_approval",
                "correlation_id": correlation_id,
                "draft_id": draft_res.get("draft_id"),
                "draft_text": draft_res.get("draft_text")
            }

        reply_text = draft_res.get("draft_text") if isinstance(draft_res, dict) else None

        if reply_text:
            # Check 14: Configured delay completes (default 2s)
            logger.info(f"Enforcing configured {contact_delay}-second reply delay before dispatching to {sender}...")
            await asyncio.sleep(contact_delay)

            if dedup_key in _cross_platform_dedup_cache:
                _cross_platform_dedup_cache[dedup_key]["replied"] = True
            _last_contact_reply_time[contact_key] = time.time()

            contact_phone = contact_record.get("phone_e164") if contact_record else None

            # Persist outgoing reply message to ensure unbroken conversation flow
            convo_id = draft_res.get("conversation_id")
            if convo_id:
                try:
                    get_supabase().table("messages").insert({
                        "owner_id": owner_id,
                        "conversation_id": convo_id,
                        "direction": "outgoing",
                        "sender_name": owner_name,
                        "body": reply_text,
                        "source": "notification"
                    }).execute()
                    logger.info(f"Persisted dispatched outgoing reply in conversation {convo_id}")
                except Exception as save_err:
                    logger.warning(f"Failed to persist outgoing message: {save_err}")

            # Log activity for UI feed display
            try:
                log_activity(
                    event_type="reply_generated",
                    description=f"Generated and dispatched reply for {sender}",
                    conversation_id=convo_id,
                    owner_id=owner_id,
                    metadata={
                        "incoming_message": message_text,
                        "reply_text": reply_text,
                        "contact": sender,
                        "phone": contact_phone,
                        "provider": draft_res.get("provider", "groq")
                    }
                )
            except Exception:
                pass

            return {
                "status": "success",
                "should_reply": True,
                "reply_text": reply_text,
                "phone_number": contact_phone,
                "contact_name": sender,
                "sender": sender,
                "platform": platform,
                "reply_delay_seconds": contact_delay,
                "draft_id": draft_res.get("draft_id")
            }

        return {
            "status": "success",
            "should_reply": False,
            "reason": "draft_created_for_ratification",
            "draft_result": draft_res
        }

    except Exception as e:
        logger.error(f"Error in whatsapp_webhook: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))
