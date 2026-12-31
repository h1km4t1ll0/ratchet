"""Recognize direct messages from one Telegram user and their dedicated bot."""

import re

from .reply_text import clean_input


def _positive(value):
    return type(value) is int and value > 0


def _sender(sender, identity, bot=False):
    return (isinstance(sender, dict) and _positive(identity) and _positive(sender.get("id"))
            and sender["id"] == identity and sender.get("is_bot") is bot)


def _private(message, user):
    if not isinstance(message, dict) or any(key in message for key in (
        "sender_chat", "forward_origin", "forward_from", "forward_from_chat", "forward_from_message_id",
        "forward_signature", "forward_sender_name", "forward_date", "via_bot", "is_from_offline",
        "business_connection_id", "sender_business_bot", "guest_bot_caller_user", "guest_bot_caller_chat",
        "write_access_allowed", "direct_messages_topic", "is_automatic_forward", "edit_date",
    )):
        return False
    chat = message.get("chat")
    return (isinstance(chat, dict) and chat.get("type") == "private" and _positive(chat.get("id"))
            and chat["id"] == user and _positive(message.get("message_id")) and _positive(message.get("date")))


# A new Telegram message type must not silently become a private Inbox write.
_TEXT_FIELDS = {"message_id", "date", "chat", "from", "text", "entities", "link_preview_options",
                "has_protected_content"}
_REPLY_FIELDS = _TEXT_FIELDS | {"reply_to_message", "quote"}
_DELIVERY_FIELDS = _TEXT_FIELDS | {"reply_markup"}


def _incoming(update, user, fields):
    if (not isinstance(update, dict) or update.keys() != {"update_id", "message"}
            or not _positive(update["update_id"])):
        return None
    message = update["message"]
    if (not _private(message, user) or not _sender(message.get("from"), user)
            or not message.keys() <= fields):
        return None
    return message


def direct_command(update: object, user: int) -> str:
    """Return unmodified standalone command text for exact matching by the bridge."""
    message = _incoming(update, user, _TEXT_FIELDS)
    if message is None or not isinstance(message.get("text"), str):
        return ""
    text = message["text"]
    token = text.partition(" ")[0]
    if not re.fullmatch(r"/[a-zA-Z0-9_]{1,32}", token):
        return ""
    entities = message.get("entities", [])
    if not isinstance(entities, list) or len(entities) > 1:
        return ""
    if entities:
        entity = entities[0]
        if (not isinstance(entity, dict) or type(entity.get("offset")) is not int
                or type(entity.get("length")) is not int
                or entity != {"type": "bot_command", "offset": 0, "length": len(token)}):
            return ""
    return text


def reply_target(update: object, user: int, bot_id: int) -> dict | None:
    """Return a direct text reply's bot target. The caller must match its live receipt."""
    message = _incoming(update, user, _REPLY_FIELDS)
    if message is None or user == bot_id:
        return None
    entities = message.get("entities", [])
    if (clean_input(message.get("text")) is None
            or not isinstance(entities, list)
            or any(not isinstance(entity, dict) or not isinstance(entity.get("type"), str)
                   or entity["type"] == "bot_command" for entity in entities)):
        return None
    target = message.get("reply_to_message")
    if (not _private(target, user) or not _sender(target.get("from"), bot_id, True)
            or not target.keys() <= _DELIVERY_FIELDS or message["message_id"] == target["message_id"]):
        return None
    if not isinstance(target.get("text"), str) or not target["text"].strip():
        return None
    return target


def consistent_batch(updates: list[dict], user: int) -> bool:
    """Distinguish exact redelivery from two conflicting accounts of one event."""
    events, messages = {}, {}
    for update in updates:
        if events.setdefault(update["update_id"], update) != update:
            return False
        message = update.get("message")
        if _private(message, user) and _sender(message.get("from"), user):
            if messages.setdefault(message["message_id"], message) != message:
                return False
    return True
