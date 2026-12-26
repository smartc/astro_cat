"""User accounts and login sessions.

There is one user for now. Users and login sessions have their own tables, so
more users can be added later.
"""

import hashlib
import hmac
import re
import secrets
import threading
import unicodedata
from base64 import b64decode, b64encode
from datetime import datetime, timedelta
from typing import List, Optional, Tuple

from sqlalchemy import func, text
from sqlalchemy.exc import OperationalError
from zxcvbn import zxcvbn

from models import LoginDevice, LoginSession, Passkey, User

# NIST's minimum for a password used on its own. Length helps more than required symbols.
MIN_PASSWORD_LENGTH = 15
MAX_PASSWORD_LENGTH = 1024
# zxcvbn scores passwords from 0 (guessed at once) to 4
MIN_PASSWORD_SCORE = 3
ZXCVBN_MAX_LENGTH = 72

# A login lasts this long after its last use
SESSION_LIFETIME = timedelta(days=30)
# but never longer than this after logging in
SESSION_MAX_AGE = timedelta(days=60)
# How often using a session moves its end date
SESSION_RENEW_INTERVAL = timedelta(days=1)
# How often using a session updates when and where it was last used
SESSION_TOUCH_INTERVAL = timedelta(minutes=5)

# scrypt settings. Each hash stores the ones it was made with, so they can change.
SCRYPT_N, SCRYPT_R, SCRYPT_P = 2 ** 15, 8, 3

# scrypt needs about 32 MB a time, so check one password at a time
_hash_lock = threading.Lock()


class AuthError(ValueError):
    """A problem to show to the user."""


def _scrypt(password: str, salt: bytes, n: int, r: int, p: int) -> bytes:
    # Systems type accented letters in different ways
    password = unicodedata.normalize("NFC", password)
    with _hash_lock:
        return hashlib.scrypt(password.encode(), salt=salt, n=n, r=r, p=p, maxmem=256 * n * r, dklen=32)


def hash_password(password: str) -> str:
    """Hash a password for storage."""
    salt = secrets.token_bytes(16)
    digest = _scrypt(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P)
    return "$".join(["scrypt", str(SCRYPT_N), str(SCRYPT_R), str(SCRYPT_P),
                     b64encode(salt).decode(), b64encode(digest).decode()])


def verify_password(password: str, password_hash: str) -> bool:
    """Check a password against its stored hash."""
    try:
        _, n, r, p, salt, digest = password_hash.split("$")
        expected = b64decode(digest)
        return hmac.compare_digest(_scrypt(password, b64decode(salt), int(n), int(r), int(p)), expected)
    except ValueError:
        return False


# Checked when the username is unknown, so that takes as long as a wrong password
_UNKNOWN_USER_HASH = "$".join(["scrypt", str(SCRYPT_N), str(SCRYPT_R), str(SCRYPT_P),
                               b64encode(bytes(16)).decode(), b64encode(bytes(32)).decode()])


def check_password_rules(password: str, username: str) -> None:
    """Raise AuthError if a new password is too short, too long or easy to guess."""
    if len(password) < MIN_PASSWORD_LENGTH:
        raise AuthError(f"Use a password of at least {MIN_PASSWORD_LENGTH} characters")
    if len(password) > MAX_PASSWORD_LENGTH:
        raise AuthError(f"Use a password of at most {MAX_PASSWORD_LENGTH} characters")
    result = zxcvbn(password[:ZXCVBN_MAX_LENGTH], user_inputs=[username, "astrocat"])
    if result["score"] < MIN_PASSWORD_SCORE:
        reason = result["feedback"]["warning"].rstrip(".")
        raise AuthError("This password is too easy to guess" + (f": {reason[0].lower()}{reason[1:]}" if reason else "")
                        + ". Try a few unrelated words, or one made by a password manager.")


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def find_user(session, username: str) -> Optional[User]:
    """Find a user by name, ignoring upper and lower case."""
    return session.query(User).filter(func.lower(User.username) == username.strip().lower()).first()


def create_user(session, username: str, password: str) -> User:
    """Add a user."""
    username = username.strip()
    if not username or len(username) > 50:
        raise AuthError("Enter a username of up to 50 characters")
    check_password_rules(password, username)
    if find_user(session, username):
        raise AuthError(f"There is already a user called {username}")
    user = User(username=username, password_hash=hash_password(password))
    session.add(user)
    session.commit()
    return user


def set_password(session, user: User, password: str, keep_token: Optional[str] = None) -> None:
    """Change a user's password and log them out everywhere, except for the session of keep_token."""
    check_password_rules(password, user.username)
    user.password_hash = hash_password(password)
    sessions = session.query(LoginSession).filter(LoginSession.user_id == user.id)
    if keep_token:
        sessions = sessions.filter(LoginSession.token_hash != _token_hash(keep_token))
    sessions.delete(synchronize_session=False)
    session.commit()


def remove_passkeys(session, user: User, passkeys: List[Passkey]) -> None:
    """Remove some of a user's passkeys and log them out everywhere."""
    for passkey in passkeys:
        session.delete(passkey)
    session.query(LoginSession).filter(LoginSession.user_id == user.id).delete(synchronize_session=False)
    session.commit()


def check_login(session, username: str, password: str) -> Optional[User]:
    """Return the user if the username and password are right."""
    user = find_user(session, username)
    password_ok = verify_password(password[:MAX_PASSWORD_LENGTH + 1], user.password_hash if user else _UNKNOWN_USER_HASH)
    return user if user and password_ok else None


def _device_id_for(token_hash: str) -> str:
    """Device ID for a session that has none yet. Always the same one, as requests can overlap."""
    return hashlib.sha256(f"device:{token_hash}".encode()).hexdigest()


def start_session(session, user: User, address: str, user_agent: str, device_id: Optional[str]) -> Tuple[str, str]:
    """
    Log a user in.

    Returns:
        The token for their browser, of which only the hash is stored, and the
        browser's device ID. That only remembers its name, and doesn't log anyone in.
    """
    now = datetime.utcnow()
    token = secrets.token_urlsafe(32)
    if not device_id or not re.fullmatch(r"[0-9a-f]{64}", device_id):
        device_id = secrets.token_hex(32)
    session.query(LoginSession).filter(LoginSession.expires_at < now).delete(synchronize_session=False)
    session.add(LoginSession(token_hash=_token_hash(token), user_id=user.id, renewed_at=now,
                             expires_at=now + SESSION_LIFETIME, last_used_at=now,
                             address=address, user_agent=user_agent[:300], device_id=device_id))
    user.last_login_at = now
    session.commit()
    return token, device_id


def use_session(session, token: str, address: str, user_agent: str) -> Optional[dict]:
    """
    Get the user a token belongs to.

    Returns:
        Dict with id, username, device_id and renewed (True if the end date moved,
        so the browser's cookie needs a new one too), or None if the token isn't valid
    """
    now = datetime.utcnow()
    row = session.query(LoginSession, User).join(User, User.id == LoginSession.user_id).filter(
        LoginSession.token_hash == _token_hash(token), LoginSession.expires_at > now,
        LoginSession.created_at > now - SESSION_MAX_AGE
    ).first()
    if not row:
        return None
    login, user = row
    device_id = login.device_id or _device_id_for(login.token_hash)
    result = {"id": user.id, "username": user.username, "device_id": device_id, "renewed": False}
    if login.last_used_at is None or now - login.last_used_at > SESSION_TOUCH_INTERVAL:
        renew = now - login.renewed_at > SESSION_RENEW_INTERVAL
        changes = {"last_used_at": now, "device_id": device_id, "address": address, "user_agent": user_agent[:300]}
        if renew:
            changes["renewed_at"] = now
            changes["expires_at"] = min(now + SESSION_LIFETIME, login.created_at + SESSION_MAX_AGE)
        # Don't hold up the page if the database is busy, for example with an import
        timeout = session.execute(text("PRAGMA busy_timeout")).scalar()
        session.execute(text("PRAGMA busy_timeout = 250"))
        try:
            updated = session.query(LoginSession).filter(
                LoginSession.token_hash == login.token_hash
            ).update(changes, synchronize_session=False)
        except OperationalError:
            # The login is still valid, so update it next time
            updated = None
        session.execute(text(f"PRAGMA busy_timeout = {int(timeout)}"))
        if updated is None:
            session.rollback()
        else:
            session.commit()
            if not updated:
                return None  # Logged out at this moment
            result["renewed"] = renew
    return result


def list_sessions(session, user_id: int, current_token: str) -> List[dict]:
    """List where a user is logged in, the current session first and then the last used."""
    current = _token_hash(current_token)
    rows = session.query(LoginSession).filter(
        LoginSession.user_id == user_id, LoginSession.expires_at > datetime.utcnow()
    ).all()
    names = dict(session.query(LoginDevice.id, LoginDevice.name).filter(LoginDevice.user_id == user_id).all())
    rows.sort(key=lambda row: (row.token_hash == current, row.last_used_at or row.renewed_at), reverse=True)
    return [{
        "id": row.token_hash,
        "current": row.token_hash == current,
        "name": names.get(row.device_id),
        "created_at": row.created_at.isoformat() + "Z",
        "last_used_at": (row.last_used_at or row.renewed_at).isoformat() + "Z",
        "address": row.address,
        "user_agent": row.user_agent,
    } for row in rows]


def rename_device(session, user_id: int, session_id: str, name: str) -> bool:
    """Name the browser of a session. An empty name removes it. Returns False if there is no such session."""
    login = session.query(LoginSession).filter(
        LoginSession.user_id == user_id, LoginSession.token_hash == session_id
    ).first()
    if not login:
        return False
    login.device_id = login.device_id or _device_id_for(login.token_hash)
    name = name.strip()[:100]
    if name:
        session.merge(LoginDevice(id=login.device_id, user_id=user_id, name=name))
    else:
        session.query(LoginDevice).filter_by(id=login.device_id, user_id=user_id).delete()
    session.commit()
    return True


def end_sessions(session, user_id: int, session_id: Optional[str] = None, keep_token: Optional[str] = None) -> int:
    """Log a user out of one session, or of all except that of keep_token. Returns how many ended."""
    rows = session.query(LoginSession).filter(LoginSession.user_id == user_id)
    if session_id:
        rows = rows.filter(LoginSession.token_hash == session_id)
    if keep_token:
        rows = rows.filter(LoginSession.token_hash != _token_hash(keep_token))
    count = rows.delete(synchronize_session=False)
    session.commit()
    return count


def end_session(session, token: str) -> None:
    """Log out."""
    session.query(LoginSession).filter(LoginSession.token_hash == _token_hash(token)).delete(synchronize_session=False)
    session.commit()
