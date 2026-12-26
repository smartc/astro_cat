"""Login page, first-time setup, logout and password change."""

import logging
import sys
import threading
import time

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse
from pydantic import BaseModel

import auth
from models import Passkey, User
from web.login_gate import (
    SESSION_COOKIE,
    forget_logins,
    get_device_id,
    get_token,
    set_device_cookie,
    set_session_cookie,
)
from web.routes.dashboard import render_page

logger = logging.getLogger(__name__)

router = APIRouter()

# After this many wrong passwords from one address, it has to wait
MAX_FAILURES = 10
FAILURE_WINDOW_SECONDS = 15 * 60
_failures = {}
_setup_lock = threading.Lock()


class Credentials(BaseModel):
    username: str
    password: str


class PasswordChange(BaseModel):
    current_password: str
    new_password: str


class SessionName(BaseModel):
    name: str


def get_session():
    return sys.modules["web.app"].db_manager.get_session()


def get_address(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def check_failures(address: str) -> None:
    cutoff = time.monotonic() - FAILURE_WINDOW_SECONDS
    for key in list(_failures):
        recent = [t for t in _failures.get(key, []) if t > cutoff]
        if recent:
            _failures[key] = recent
        else:
            _failures.pop(key, None)
    if len(_failures.get(address, [])) >= MAX_FAILURES:
        raise HTTPException(429, "Too many wrong passwords. Try again in 15 minutes.")


def add_failure(address: str, what: str) -> None:
    _failures.setdefault(address, []).append(time.monotonic())
    logger.warning(f"{what} from {address}")


def logged_in(request: Request, session, user: User) -> JSONResponse:
    token, device_id = auth.start_session(
        session, user, get_address(request), request.headers.get("user-agent", ""), get_device_id(request.headers)
    )
    response = JSONResponse({"username": user.username})
    set_session_cookie(response, token, request.url.scheme == "https")
    set_device_cookie(response, device_id, request.url.scheme == "https")
    return response


@router.get("/login", response_class=HTMLResponse)
async def login_page():
    """Login page. Asks for a new username and password if there is no user yet."""
    return render_page("login.html")


@router.get("/api/auth/status")
def login_status(request: Request):
    """Who is logged in, and whether the first user still has to be created."""
    session = get_session()
    try:
        user = request.state.user
        return {
            "setup_needed": session.query(User.id).first() is None,
            "username": user["username"] if user else None,
            "has_passkeys": session.query(Passkey.id).first() is not None,
            "min_password_length": auth.MIN_PASSWORD_LENGTH,
        }
    finally:
        session.close()


@router.post("/api/auth/setup")
def set_up(credentials: Credentials, request: Request):
    """Create the first user and log them in. Only works while there are no users."""
    session = get_session()
    try:
        with _setup_lock:
            if session.query(User.id).first():
                raise HTTPException(409, "A user has already been created. Please log in.")
            user = auth.create_user(session, credentials.username, credentials.password)
        logger.info(f"Created the first user from {get_address(request)}")
        return logged_in(request, session, user)
    except auth.AuthError as e:
        raise HTTPException(400, str(e))
    finally:
        session.close()


@router.post("/api/auth/login")
def log_in(credentials: Credentials, request: Request):
    """Log in."""
    address = get_address(request)
    check_failures(address)
    session = get_session()
    try:
        user = auth.check_login(session, credentials.username, credentials.password)
        if not user:
            add_failure(address, "Failed login")
            raise HTTPException(400, "Wrong username or password")
        _failures.pop(address, None)
        return logged_in(request, session, user)
    finally:
        session.close()


@router.post("/api/auth/logout")
def log_out(request: Request):
    """Log out of this browser."""
    session = get_session()
    try:
        auth.end_session(session, get_token(request.headers))
    finally:
        session.close()
    forget_logins()
    response = JSONResponse({"message": "Logged out"})
    response.delete_cookie(SESSION_COOKIE, path="/")
    return response


@router.get("/api/auth/sessions")
def list_sessions(request: Request):
    """List the browsers you are logged in on."""
    session = get_session()
    try:
        return auth.list_sessions(session, request.state.user["id"], get_token(request.headers))
    finally:
        session.close()


@router.post("/api/auth/sessions/log-out-others")
def log_out_others(request: Request):
    """Log out everywhere except in this browser."""
    session = get_session()
    try:
        count = auth.end_sessions(session, request.state.user["id"], keep_token=get_token(request.headers))
    finally:
        session.close()
        forget_logins()
    return {"logged_out": count}


@router.put("/api/auth/sessions/{session_id}/name")
def rename_session(session_id: str, new_name: SessionName, request: Request):
    """Name the browser of a session. It keeps the name when it logs in again."""
    session = get_session()
    try:
        found = auth.rename_device(session, request.state.user["id"], session_id, new_name.name)
    finally:
        session.close()
        forget_logins()
    if not found:
        raise HTTPException(404, "That browser is logged out")
    return {"message": "Renamed"}


@router.delete("/api/auth/sessions/{session_id}")
def log_out_session(session_id: str, request: Request):
    """Log out one browser."""
    session = get_session()
    try:
        count = auth.end_sessions(session, request.state.user["id"], session_id=session_id)
    finally:
        session.close()
        forget_logins()
    if not count:
        raise HTTPException(404, "That browser is already logged out")
    return {"logged_out": count}


@router.post("/api/auth/password")
def change_password(change: PasswordChange, request: Request):
    """Change your password. Logs you out everywhere else."""
    address = get_address(request)
    check_failures(address)
    session = get_session()
    try:
        user = session.get(User, request.state.user["id"])
        if not auth.verify_password(change.current_password, user.password_hash):
            add_failure(address, "Wrong current password")
            raise HTTPException(400, "The current password is wrong")
        auth.set_password(session, user, change.new_password, keep_token=get_token(request.headers))
        _failures.pop(address, None)
        return {"message": "Password changed. You are logged out everywhere else."}
    except auth.AuthError as e:
        raise HTTPException(400, str(e))
    finally:
        session.close()
        forget_logins()
