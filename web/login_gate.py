"""Requires a login for every page and API call, including the proxied services."""

import logging
import sys
import time
from http.cookies import CookieError, SimpleCookie
from typing import Optional
from urllib.parse import quote

from starlette.concurrency import run_in_threadpool
from starlette.datastructures import Headers, MutableHeaders
from starlette.responses import JSONResponse, RedirectResponse, Response

import auth

logger = logging.getLogger(__name__)

SESSION_COOKIE = "astrocat_session"
# Recognizes a browser when it logs in again, to keep its name. Doesn't log anyone in.
DEVICE_COOKIE = "astrocat_device"
DEVICE_COOKIE_SECONDS = 400 * 24 * 60 * 60  # The most browsers allow

# Open without a login
PUBLIC_PATHS = {
    "/login", "/health", "/api/auth/status", "/api/auth/login", "/api/auth/setup",
    "/api/auth/passkeys/login/options", "/api/auth/passkeys/login",
}
PUBLIC_PREFIXES = ("/static/",)
# Only for use by AstroCat's own pages. Other websites may link to the pages, but not to these,
# as a link to the database browser can hold an SQL command.
INTERNAL_PATHS = {"api", "db-browser", "s3-backup", "webdav"}

SECURITY_HEADERS = {"X-Frame-Options": "SAMEORIGIN", "X-Content-Type-Options": "nosniff"}

# Remember a valid login for this long, instead of reading the database each time
CACHE_SECONDS = 30
_cache = {}
_cache_generation = 0


def forget_logins() -> None:
    """Check every login against the database again."""
    global _cache_generation
    _cache_generation += 1
    _cache.clear()


def get_token(headers) -> Optional[str]:
    """Get the login token from a request's cookies."""
    return _get_cookie(headers, SESSION_COOKIE)


def get_device_id(headers) -> Optional[str]:
    """Get the browser's device ID from a request's cookies."""
    return _get_cookie(headers, DEVICE_COOKIE)


def _get_cookie(headers, name: str) -> Optional[str]:
    try:
        cookie = SimpleCookie(headers.get("cookie", "")).get(name)
    except CookieError:
        return None
    return cookie.value if cookie else None


def set_session_cookie(response, token: str, secure: bool) -> None:
    """Store a login token in the browser."""
    response.set_cookie(
        SESSION_COOKIE, token, max_age=int(auth.SESSION_LIFETIME.total_seconds()),
        httponly=True, samesite="lax", secure=secure, path="/",
    )


def set_device_cookie(response, device_id: str, secure: bool) -> None:
    """Store a device ID in the browser."""
    response.set_cookie(
        DEVICE_COOKIE, device_id, max_age=DEVICE_COOKIE_SECONDS,
        httponly=True, samesite="lax", secure=secure, path="/",
    )


def _look_up(token: str, address: str, user_agent: str) -> Optional[dict]:
    session = sys.modules["web.app"].db_manager.get_session()
    try:
        return auth.use_session(session, token, address, user_agent)
    finally:
        session.close()


async def _get_user(token: Optional[str], address: str, user_agent: str) -> Optional[dict]:
    if not token:
        return None
    cached = _cache.get(token)
    if cached and cached[0] > time.monotonic():
        return cached[1]
    _cache.pop(token, None)
    generation = _cache_generation
    user = await run_in_threadpool(_look_up, token, address, user_agent)
    # Don't remember a login that may have ended during the lookup
    if user and generation == _cache_generation:
        _cache[token] = (time.monotonic() + CACHE_SECONDS, {**user, "renewed": False})
    return user


class LoginGate:
    """ASGI middleware that lets only logged-in users through."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "lifespan":
            return await self.app(scope, receive, send)
        if scope["type"] != "http":
            # The app has no websockets
            return await send({"type": "websocket.close", "code": 1008})

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message).update(SECURITY_HEADERS)
            await send(message)

        await self._handle(scope, receive, send_with_headers)

    async def _handle(self, scope, receive, send):
        headers = Headers(scope=scope)
        path = scope["path"]

        # Browsers say when another website sends a request. The login cookie isn't
        # sent then either (SameSite), except from sites on the same domain and for links.
        if (headers.get("sec-fetch-site", "same-origin") not in ("same-origin", "none")
                and (scope["method"] not in ("GET", "HEAD", "OPTIONS") or path.split("/")[1] in INTERNAL_PATHS)):
            logger.warning(f"Refused {scope['method']} {path} from another website")
            return await JSONResponse({"detail": "Request from another website"}, 403)(scope, receive, send)

        token = get_token(headers)
        try:
            address = scope["client"][0] if scope.get("client") else "unknown"
            user = await _get_user(token, address, headers.get("user-agent", ""))
        except Exception as e:
            logger.error(f"Could not check the login: {e}")
            if path not in PUBLIC_PATHS and not path.startswith(PUBLIC_PREFIXES):
                return await JSONResponse({"detail": "Could not check your login"}, 503)(scope, receive, send)
            user = None
        scope.setdefault("state", {})["user"] = user

        if not user and path not in PUBLIC_PATHS and not path.startswith(PUBLIC_PREFIXES):
            return await self._refuse(scope, headers)(scope, receive, send)

        new_device_id = user and user["device_id"] != get_device_id(headers)
        if not user or not (user["renewed"] or new_device_id):
            return await self.app(scope, receive, send)

        async def send_with_cookie(message):
            if message["type"] == "http.response.start":
                renewed = Response()
                secure = scope["scheme"] == "https"
                if user["renewed"]:
                    set_session_cookie(renewed, token, secure)
                set_device_cookie(renewed, user["device_id"], secure)
                response_headers = MutableHeaders(scope=message)
                # Logging in or out sets its own cookies
                already_set = {value.split("=")[0] for value in response_headers.getlist("set-cookie")}
                for value in renewed.headers.getlist("set-cookie"):
                    if value.split("=")[0] not in already_set:
                        response_headers.append("set-cookie", value)
            await send(message)

        await self.app(scope, receive, send_with_cookie)

    @staticmethod
    def _refuse(scope, headers):
        path = scope["path"]
        if scope["method"] == "GET" and "text/html" in headers.get("accept", "") and not path.startswith("/api/"):
            query = scope["query_string"].decode("latin-1")
            target = path + (f"?{query}" if query else "")
            return RedirectResponse(f"/login?next={quote(target, safe='')}", 303, headers={"Cache-Control": "no-store"})
        # The header tells the page's scripts that this came from here, not from a proxied service
        return JSONResponse({"detail": "Please log in"}, 401, headers={"X-Login-Required": "1"})
