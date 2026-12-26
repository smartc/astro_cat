"""
Reverse proxy routes to forward requests to secondary services.
This allows the main app to proxy requests to sqlite_web (8081),
WebDAV (8082), and S3 backup (8083) services, enabling operation
behind a single Apache/nginx reverse proxy.
"""

import logging
import os
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, Request, Response, HTTPException
from fastapi.responses import StreamingResponse

from web.login_gate import DEVICE_COOKIE, SESSION_COOKIE

logger = logging.getLogger(__name__)

router = APIRouter()


def get_services():
    """Get service configuration with ports from environment variables."""
    return {
        "db-browser": {
            "host": "127.0.0.1",
            "port": int(os.environ.get('ASTROCAT_DB_BROWSER_PORT', '8081')),
            # sqlite_web is started with this prefix, so its own links are right
            "prefix": "/db-browser"
        },
        "s3-backup": {
            "host": "127.0.0.1",
            "port": int(os.environ.get('ASTROCAT_S3_BACKUP_PORT', '8083')),
            "prefix": ""
        },
        "webdav": {
            "host": "127.0.0.1",
            "port": int(os.environ.get('ASTROCAT_WEBDAV_PORT', '8082')),
            "prefix": ""
        },
    }

# Timeout for proxy requests
PROXY_TIMEOUT = 30.0


def is_own_link(request: Request) -> bool:
    """Whether a request comes from one of our own pages, or was typed in or bookmarked."""
    site = request.headers.get('sec-fetch-site')
    if site:
        return site in ('same-origin', 'none')
    # Browsers leave that out without HTTPS
    return urlsplit(request.headers.get('referer', '')).netloc == request.headers.get('host')


async def proxy_request(request: Request, service_name: str, path: str) -> Response:
    """Proxy a request to an internal service."""
    services = get_services()
    if service_name not in services:
        raise HTTPException(status_code=404, detail=f"Unknown service: {service_name}")

    # The database browser runs SQL from links, such as to sort results. Only accept its own.
    if service_name == "db-browser" and "sql" in request.query_params and not is_own_link(request):
        raise HTTPException(status_code=403, detail="Queries can't be run from a link")

    service = services[service_name]
    target_url = f"http://{service['host']}:{service['port']}{service['prefix']}/{path}"

    logger.info(f"Proxying {request.method} {request.url.path} -> {target_url}")

    # Build headers, excluding hop-by-hop headers
    headers = {}
    for key, value in request.headers.items():
        key_lower = key.lower()
        if key_lower not in ('host', 'connection', 'keep-alive', 'transfer-encoding',
                             'te', 'trailer', 'upgrade', 'proxy-authorization',
                             'proxy-authenticate'):
            headers[key] = value

    # The other services don't need the login cookies
    if 'cookie' in headers:
        headers['cookie'] = '; '.join(
            cookie for cookie in headers['cookie'].split('; ') if not cookie.startswith((f'{SESSION_COOKIE}=', f'{DEVICE_COOKIE}='))
        )

    # Add forwarding headers
    client_host = request.client.host if request.client else "unknown"
    headers['X-Forwarded-For'] = client_host
    headers['X-Forwarded-Proto'] = request.url.scheme
    headers['X-Forwarded-Host'] = request.headers.get('host', '')

    try:
        async with httpx.AsyncClient(timeout=PROXY_TIMEOUT) as client:
            # Get request body
            body = await request.body()

            # Forward the request
            response = await client.request(
                method=request.method,
                url=target_url,
                headers=headers,
                content=body,
                params=request.query_params,
                follow_redirects=False
            )

            # Build response headers, excluding hop-by-hop headers
            response_headers = {}
            for key, value in response.headers.items():
                key_lower = key.lower()
                if key_lower not in ('transfer-encoding', 'connection', 'keep-alive', 'content-length'):
                    # Rewrite Location header for redirects
                    if key_lower == 'location' and response.status_code in (301, 302, 303, 307, 308):
                        original_value = value
                        # Replace internal URL with proxy URL
                        internal_base = f"http://{service['host']}:{service['port']}"
                        if value.startswith(internal_base):
                            value = value[len(internal_base):]
                        if value.startswith('/') and not service['prefix']:
                            # The service doesn't know its proxy path
                            value = f"/{service_name}{value}"
                        logger.info(f"Rewriting Location header: {original_value} -> {value}")
                    response_headers[key] = value

            # Get response content
            content = response.content
            content_type = response.headers.get('content-type', '')

            return Response(
                content=content,
                status_code=response.status_code,
                headers=response_headers,
                media_type=content_type
            )

    except httpx.TimeoutException:
        logger.error(f"Timeout proxying to {service_name}: {target_url}")
        raise HTTPException(status_code=504, detail=f"Service timeout: {service_name}")
    except httpx.ConnectError:
        logger.error(f"Connection error proxying to {service_name}: {target_url}")
        raise HTTPException(status_code=502, detail=f"Service unavailable: {service_name}")
    except Exception as e:
        logger.error(f"Error proxying to {service_name}: {e}")
        raise HTTPException(status_code=502, detail=str(e))


# Database Browser (sqlite_web) proxy
@router.api_route("/db-browser/{path:path}", methods=["GET", "POST", "PUT", "DELETE", "OPTIONS", "HEAD", "PATCH"])
async def proxy_db_browser(request: Request, path: str = ""):
    """Proxy requests to sqlite_web database browser."""
    return await proxy_request(request, "db-browser", path)


@router.get("/db-browser")
async def proxy_db_browser_root(request: Request):
    """Proxy root request to sqlite_web."""
    return await proxy_request(request, "db-browser", "")


# S3 Backup proxy
@router.api_route("/s3-backup/{path:path}", methods=["GET", "POST", "PUT", "DELETE", "OPTIONS", "HEAD", "PATCH"])
async def proxy_s3_backup(request: Request, path: str = ""):
    """Proxy requests to S3 backup web interface."""
    return await proxy_request(request, "s3-backup", path)


@router.get("/s3-backup")
async def proxy_s3_backup_root(request: Request):
    """Proxy root request to S3 backup."""
    return await proxy_request(request, "s3-backup", "")


# WebDAV proxy - browser access methods
@router.get("/webdav/{path:path}")
async def proxy_webdav_get(request: Request, path: str):
    """Proxy GET requests to WebDAV server."""
    logger.info(f"WebDAV proxy route hit: path={path}")
    return await proxy_request(request, "webdav", path)


@router.get("/webdav")
async def proxy_webdav_root(request: Request):
    """Proxy root GET request to WebDAV."""
    return await proxy_request(request, "webdav", "")


@router.options("/webdav/{path:path}")
async def proxy_webdav_options(request: Request, path: str):
    """Proxy OPTIONS requests to WebDAV server."""
    return await proxy_request(request, "webdav", path)


@router.options("/webdav")
async def proxy_webdav_root_options(request: Request):
    """Proxy root OPTIONS request to WebDAV."""
    return await proxy_request(request, "webdav", "")


# API endpoint to get proxy configuration (useful for frontend)
@router.get("/api/proxy/config")
async def get_proxy_config():
    """Return proxy configuration for frontend use."""
    return {
        "db_browser_path": "/db-browser",
        "s3_backup_path": "/s3-backup",
        "s3_backup_api_path": "/s3-backup/api",
        "enabled": True
    }
