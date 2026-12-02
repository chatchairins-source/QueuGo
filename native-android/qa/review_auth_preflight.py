"""Fail-closed password-grant preflight for QueueGo-Testing review accounts.

Only a status string is returned. Access tokens and response bodies are never
logged or persisted.
"""
from __future__ import annotations

import json
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

TESTING_AUTH_ENDPOINT = (
    "https://ddauuodnxnclabevwmgu.supabase.co/auth/v1/token?grant_type=password"
)


def check_testing_password_grant(
    publishable_key: str,
    phone: str,
    password: str,
    opener=None,
    timeout: int = 12,
) -> str:
    """Return a sanitized status after a QueueGo-Testing auth probe."""
    if not phone or not password:
        return "missing_credentials"
    if (
        not publishable_key.startswith("sb_publishable_")
        or len(publishable_key) < 24
        or any(character.isspace() for character in publishable_key)
    ):
        return "missing_testing_key"

    request = Request(
        TESTING_AUTH_ENDPOINT,
        data=json.dumps({"phone": phone, "password": password}).encode("utf-8"),
        headers={
            "apikey": publishable_key,
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        method="POST",
    )
    send = opener or urlopen
    try:
        with send(request, timeout=timeout) as response:
            status = getattr(response, "status", None) or response.getcode()
            payload = json.loads(response.read().decode("utf-8"))
        if (
            status == 200
            and isinstance(payload, dict)
            and isinstance(payload.get("access_token"), str)
            and payload["access_token"]
        ):
            return "valid"
        return "invalid_response"
    except HTTPError as error:
        try:
            raw_body = error.read()
        finally:
            error.close()
        try:
            payload = json.loads(raw_body.decode("utf-8", "replace"))
        except (ValueError, OSError):
            payload = {}
        error_code = payload.get("error_code") or payload.get("code") or payload.get("error")
        description = str(
            payload.get("error_description") or payload.get("message") or ""
        ).lower()
        if error_code == "phone_provider_disabled":
            return "phone_provider_disabled"
        if error_code in {"invalid_credentials", "invalid_grant"} or (
            error.code == 400 and "invalid login credentials" in description
        ):
            return "invalid_credentials"
        return f"http_{error.code}"
    except (URLError, TimeoutError, OSError, ValueError):
        return "unavailable"
