"""WhatsApp Business (Meta Cloud API) settings of a hospital, and the two calls used to set it up:
checking the connection and sending a test template message.

The settings live on the hospital's row in the control database and are managed by the platform admin only.
The access token is stored encrypted (tenant_secrets) and is never returned by any API.
"""
import json
import os
import re
from urllib import error as urllib_error
from urllib import request as urllib_request

import tenant_secrets
from phone import COUNTRY_CODE_RULES

GRAPH_HOST = "https://graph.facebook.com"
DEFAULT_GRAPH_VERSION = "v26.0"


class WhatsAppError(Exception):
    """WhatsApp refused the request or could not be reached. The message is safe to show to the admin."""


def _international(value, label: str) -> str:
    """'+91 98765-43210' -> '+919876543210'. The country code is required: WhatsApp has no default country."""
    raw = str(value or "").strip()
    digits = re.sub(r"\D", "", raw)
    if not raw.startswith("+") or not re.fullmatch(r"[1-9]\d{7,14}", digits) or re.search(r"[^\d+\s\-()]", raw):
        raise ValueError(f"{label} must start with + and the country code, for example +91 98765 43210.")
    # For the countries the app knows, the local number must have that country's length.
    for code, rule in sorted(COUNTRY_CODE_RULES.items(), key=lambda item: -len(item[0])):
        if digits.startswith(code[1:]):
            local = len(digits) - len(code) + 1
            if not rule["min"] <= local <= rule["max"]:
                size = rule["min"] if rule["min"] == rule["max"] else f"{rule['min']}-{rule['max']}"
                raise ValueError(f"{label} for {rule['label']} must be {size} digits.")
            break
    return "+" + digits


def _meta_id(value, label: str) -> str:
    cleaned = str(value or "").strip()
    if cleaned and not re.fullmatch(r"[0-9]{5,30}", cleaned):
        raise ValueError(f"{label} is the number shown in Meta's dashboard (digits only).")
    return cleaned


def settings_view(hospital) -> dict:
    return {
        "number": hospital.whatsapp_number or "",
        "phone_number_id": hospital.whatsapp_phone_number_id or "",
        "business_account_id": hospital.whatsapp_business_account_id or "",
        "token_saved": bool(hospital.whatsapp_token),
        "enabled": bool(hospital.whatsapp_enabled),
    }


def apply_settings(hospital, payload: dict) -> None:
    """Validate and put the new settings on the hospital row. A blank token keeps the saved one."""
    number = _international(payload["number"], "WhatsApp number") if str(payload.get("number") or "").strip() else ""
    phone_number_id = _meta_id(payload.get("phone_number_id"), "Phone number ID")
    business_account_id = _meta_id(payload.get("business_account_id"), "Business account ID")
    token = str(payload.get("access_token") or "").strip()
    if token and (len(token) < 20 or len(token) > 1000 or re.search(r"\s", token)):
        raise ValueError("The access token does not look complete. Copy it again from Meta.")
    enabled = payload.get("enabled") is True
    if enabled and not (number and phone_number_id and business_account_id and (token or hospital.whatsapp_token)):
        raise ValueError("Fill in the number, both IDs and the access token before switching WhatsApp on.")

    hospital.whatsapp_number = number or None
    hospital.whatsapp_phone_number_id = phone_number_id or None
    hospital.whatsapp_business_account_id = business_account_id or None
    if token:
        hospital.whatsapp_token = tenant_secrets.encrypt(token)
    hospital.whatsapp_enabled = enabled


def clear_settings(hospital) -> None:
    hospital.whatsapp_number = hospital.whatsapp_phone_number_id = None
    hospital.whatsapp_business_account_id = hospital.whatsapp_token = None
    hospital.whatsapp_enabled = False


def _credentials(hospital) -> tuple[str, str]:
    if not hospital.whatsapp_phone_number_id or not hospital.whatsapp_token:
        raise ValueError("Save the phone number ID and access token first.")
    return hospital.whatsapp_phone_number_id, tenant_secrets.decrypt(hospital.whatsapp_token)


def _graph(method: str, path: str, token: str, body: dict | None = None) -> dict:
    """One Graph API call. Tests replace this so that nothing is sent to Meta."""
    version = (os.getenv("WHATSAPP_GRAPH_API_VERSION") or DEFAULT_GRAPH_VERSION).strip()
    req = urllib_request.Request(
        f"{GRAPH_HOST}/{version}/{path}", method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    try:
        with urllib_request.urlopen(req, timeout=20) as response:
            return json.loads(response.read().decode() or "{}")
    except urllib_error.HTTPError as exc:
        try:
            reason = json.loads(exc.read().decode())["error"]["message"]
        except Exception:
            reason = f"HTTP {exc.code}"
        raise WhatsAppError(f"WhatsApp refused the request: {reason}"[:400]) from exc
    except (urllib_error.URLError, TimeoutError, ValueError) as exc:
        raise WhatsAppError("Could not reach WhatsApp. Check the server's internet connection.") from exc


def check_connection(hospital) -> dict:
    """Ask Meta who the saved phone number ID belongs to. Sends no message."""
    phone_number_id, token = _credentials(hospital)
    found = _graph("GET", f"{phone_number_id}?fields=display_phone_number,verified_name,quality_rating", token)
    shown = str(found.get("display_phone_number") or "")
    saved = re.sub(r"\D", "", hospital.whatsapp_number or "")
    return {
        "display_phone_number": shown,
        "verified_name": found.get("verified_name"),
        "quality_rating": found.get("quality_rating"),
        # False means the ID belongs to a different number than the one typed in.
        "number_matches": None if not (saved and shown) else re.sub(r"\D", "", shown) == saved,
    }


def send_test(hospital, to, template, language) -> str:
    """Send an approved template to `to`. Returns WhatsApp's message id."""
    phone_number_id, token = _credentials(hospital)
    recipient = _international(to, "The number to send to").lstrip("+")
    name = str(template or "").strip()
    code = str(language or "").strip()
    if not re.fullmatch(r"[a-z0-9_]{1,512}", name):
        raise ValueError("Enter the template name exactly as it appears in Meta (small letters, digits and _).")
    if not re.fullmatch(r"[a-z]{2,3}(_[A-Z]{2})?", code):
        raise ValueError("Enter the template language code, for example en or en_US.")
    sent = _graph("POST", f"{phone_number_id}/messages", token, {
        "messaging_product": "whatsapp", "to": recipient, "type": "template",
        "template": {"name": name, "language": {"code": code}},
    })
    return ((sent.get("messages") or [{}])[0]).get("id") or ""
