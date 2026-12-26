"""Passkeys: logging in with a fingerprint, face, PIN or security key instead of a password.

Browsers tie a passkey to the address it was made on, and only allow passkeys over
HTTPS (or on localhost). The password always works too.
"""

import json
import logging
import secrets
import time
from datetime import datetime
from typing import Optional
from urllib.parse import urlsplit

import webauthn
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel
from webauthn.helpers import bytes_to_base64url
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from models import Passkey, User
from web.routes.login import clear_attempts, count_attempt, get_address, get_session, logged_in

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/auth/passkeys")

# Each challenge can be used once, for the purpose it was made for
CHALLENGE_SECONDS = 5 * 60
MAX_CHALLENGES = 1000
_challenges = {}


class NewPasskey(BaseModel):
    name: str
    credential: dict


class PasskeyLogin(BaseModel):
    credential: dict


def _hostname(request: Request) -> str:
    return urlsplit(f"//{request.headers.get('host', '')}").hostname or ""


def _origin(request: Request) -> str:
    return f"{request.url.scheme}://{request.headers.get('host', '')}"


def _new_challenge(purpose: str) -> bytes:
    now = time.monotonic()
    for key, (_, expires) in list(_challenges.items()):
        if expires < now:
            _challenges.pop(key, None)
    while len(_challenges) >= MAX_CHALLENGES:
        _challenges.pop(next(iter(_challenges)), None)
    challenge = secrets.token_bytes(32)
    _challenges[challenge] = (purpose, now + CHALLENGE_SECONDS)
    return challenge


def _take_challenge(credential: dict, purpose: str) -> bytes:
    """Get the challenge a browser answered, if it is one of ours. Raises ValueError if not."""
    try:
        client_data = json.loads(webauthn.base64url_to_bytes(credential["response"]["clientDataJSON"]))
        challenge = webauthn.base64url_to_bytes(client_data["challenge"])
    except (KeyError, TypeError, ValueError) as e:
        raise ValueError("Unreadable passkey response") from e
    made_for, expires = _challenges.pop(challenge, (None, 0))
    if made_for != purpose or expires < time.monotonic():
        raise ValueError("Unknown or expired challenge")
    return challenge


def _as_dict(passkey: Passkey) -> dict:
    return {
        "id": passkey.id,
        "name": passkey.name,
        "hostname": passkey.hostname,
        "created_at": passkey.created_at.isoformat() + "Z",
        "last_used_at": passkey.last_used_at.isoformat() + "Z" if passkey.last_used_at else None,
    }


@router.get("")
def list_passkeys(request: Request):
    """List your passkeys."""
    session = get_session()
    try:
        rows = session.query(Passkey).filter_by(user_id=request.state.user["id"]).order_by(Passkey.created_at).all()
        return [_as_dict(row) for row in rows]
    finally:
        session.close()


@router.post("/new")
def start_adding(request: Request):
    """Options for the browser to make a passkey with."""
    user = request.state.user
    hostname = _hostname(request)
    session = get_session()
    try:
        existing = session.query(Passkey.id).filter_by(user_id=user["id"], hostname=hostname).all()
    finally:
        session.close()
    options = webauthn.generate_registration_options(
        rp_id=hostname,
        rp_name="AstroCat",
        user_id=f"astrocat-user-{user['id']}".encode(),
        user_name=user["username"],
        challenge=_new_challenge(f"add:{user['id']}"),
        # Kept on the device, and checks who is using it, so no username or password is needed
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED,
            require_resident_key=True,
            user_verification=UserVerificationRequirement.REQUIRED,
        ),
        exclude_credentials=[PublicKeyCredentialDescriptor(id=webauthn.base64url_to_bytes(row.id)) for row in existing],
    )
    return Response(webauthn.options_to_json(options), media_type="application/json")


@router.post("")
def finish_adding(passkey: NewPasskey, request: Request):
    """Check and store a new passkey."""
    user = request.state.user
    hostname = _hostname(request)
    try:
        verified = webauthn.verify_registration_response(
            credential=passkey.credential,
            expected_challenge=_take_challenge(passkey.credential, f"add:{user['id']}"),
            expected_rp_id=hostname,
            expected_origin=_origin(request),
            require_user_verification=True,
        )
    except (WebAuthnException, ValueError) as e:
        logger.warning(f"Could not add a passkey: {e}")
        raise HTTPException(400, "The passkey could not be added. Please try again.")

    session = get_session()
    try:
        passkey_id = bytes_to_base64url(verified.credential_id)
        if session.get(Passkey, passkey_id):
            raise HTTPException(409, "That passkey has already been added")
        row = Passkey(
            id=passkey_id,
            user_id=user["id"],
            name=passkey.name.strip()[:100] or "Passkey",
            hostname=hostname,
            public_key=verified.credential_public_key,
            sign_count=verified.sign_count,
        )
        session.add(row)
        session.commit()
        logger.info(f"Added a passkey for {user['username']}")
        return _as_dict(row)
    finally:
        session.close()


@router.delete("/{passkey_id}")
def remove_passkey(passkey_id: str, request: Request):
    """Remove one of your passkeys, so it can't be used to log in any more."""
    session = get_session()
    try:
        removed = session.query(Passkey).filter_by(id=passkey_id, user_id=request.state.user["id"]).delete()
        session.commit()
    finally:
        session.close()
    if not removed:
        raise HTTPException(404, "Passkey not found")
    return {"message": "Passkey removed"}


@router.post("/login/options")
def start_login(request: Request):
    """Options for the browser to log in with a passkey."""
    options = webauthn.generate_authentication_options(
        rp_id=_hostname(request),
        challenge=_new_challenge("login"),
        user_verification=UserVerificationRequirement.REQUIRED,
    )
    return Response(webauthn.options_to_json(options), media_type="application/json")


@router.post("/login")
def finish_login(login: PasskeyLogin, request: Request):
    """Log in with a passkey."""
    address = get_address(request)
    count_attempt(address)
    session = get_session()
    try:
        passkey: Optional[Passkey] = session.get(Passkey, str(login.credential.get("id")))
        if not passkey:
            logger.warning(f"Unknown passkey from {address}")
            raise HTTPException(400, "AstroCat doesn't know this passkey. It may have been removed.")
        try:
            verified = webauthn.verify_authentication_response(
                credential=login.credential,
                expected_challenge=_take_challenge(login.credential, "login"),
                expected_rp_id=passkey.hostname,
                expected_origin=_origin(request),
                credential_public_key=passkey.public_key,
                credential_current_sign_count=passkey.sign_count,
                require_user_verification=True,
            )
        except (WebAuthnException, ValueError) as e:
            logger.warning(f"Failed passkey login from {address}: {e}")
            raise HTTPException(400, "The passkey was not accepted. Please try again.")
        passkey.sign_count = verified.new_sign_count
        passkey.last_used_at = datetime.utcnow()
        clear_attempts(address)
        return logged_in(request, session, session.get(User, passkey.user_id))
    finally:
        session.close()
