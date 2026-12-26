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

# Open without a login
PUBLIC_PATHS = {
    "/login", "/health", "/api/auth/status", "/api/auth/login", "/api/auth/setup",
    "/api/auth/passkeys/login/options", "/api/auth/passkeys/login",
}
PUBLIC_PREFIXES = ("/static/",)

# Remember a valid login for this long, instead of reading the database each time
CACHE_SECONDS = 30
_cache = {}


def forget_logins() -> None:
    """Check every login against the database again."""
    _cache.clear()


def get_token(headers) -> Optional[str]:
    """Get the login token from a request's cookies."""
    try:
        cookie = SimpleCookie(headers.get("cookie", "")).get(SESSION_COOKIE)
    except CookieError:
        return None
    return cookie.value if cookie else None


def set_session_cookie(response, token: str, secure: bool) -> None:
    """Store a login token in the browser."""
    response.set_cookie(
        SESSION_COOKIE, token, max_age=int(auth.SESSION_LIFETIME.total_seconds()),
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
    user = await run_in_threadpool(_look_up, token, address, user_agent)
    if user:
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

        headers = Headers(scope=scope)
        path = scope["path"]

        # Browsers say when another website sends a request. The login cookie isn't
        # sent then either (SameSite), except from sites on the same domain.
        if (scope["method"] not in ("GET", "HEAD", "OPTIONS")
                and headers.get("sec-fetch-site", "same-origin") not in ("same-origin", "none")):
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

        if not (user and user["renewed"]):
            return await self.app(scope, receive, send)

        async def send_with_cookie(message):
            if message["type"] == "http.response.start":
                renewed = Response()
                set_session_cookie(renewed, token, scope["scheme"] == "https")
                MutableHeaders(scope=message).append("set-cookie", renewed.headers["set-cookie"])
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
