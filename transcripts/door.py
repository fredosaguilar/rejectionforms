"""Who may reach this service at all.

People come in through the hub, which passes their requests here. The phone
workflow comes in directly, to three addresses. Nobody else has any business
here, so everything not named below is refused before it reaches a page.

CBI_HUB_KEY       the hub proves itself with this. Until it is set, a signed-in
                  session is still required, but the address is not closed.
CBI_WORKFLOW_KEY  the phone workflow proves itself with this. Until it is set,
                  its three addresses answer as they always have.
"""
import hmac
import os
import re

from starlette.requests import Request
from starlette.responses import JSONResponse, PlainTextResponse, RedirectResponse
from starlette.staticfiles import StaticFiles

import auth
from cbi_central_sso import HUB_COOKIE, hub_origin

HUB_HEADER = "x-cbi-hub-key"
WORKFLOW_HEADER = "x-cbi-workflow-key"
VIA_HUB = "x-cbi-via-hub"

# Part of signing in or out, so there is no session yet.
SIGN_IN = {"/sso", "/logout", "/portal/logout"}


def _matches(sent: str | None, expected: str) -> bool:
    return hmac.compare_digest((sent or "").encode(), expected.encode())


def _key(name: str) -> str:
    return (os.getenv(name) or "").strip()


def is_workflow(method: str, path: str) -> bool:
    if method == "POST":
        return path in ("/api/transcripts", "/api/transcribe-recording")
    return method == "GET" and re.fullmatch(r"/api/transcripts/check-recording/[^/]+", path) is not None


def signed_in(request: Request) -> bool:
    token = request.cookies.get("access_token")
    if not token or not auth.SECRET_KEY:
        return False
    try:
        return bool(auth.jwt.decode(token, auth.SECRET_KEY, algorithms=[auth.ALGORITHM]).get("sub"))
    except auth.JWTError:
        return False


def decide(request: Request):
    """The refusal to send, or None to let the request in."""
    method, path = request.method, request.scope["path"]
    if path == "/healthz":
        return None

    hub_key = _key("CBI_HUB_KEY")
    from_hub = bool(hub_key) and _matches(request.headers.get(HUB_HEADER), hub_key)

    if is_workflow(method, path) and not (from_hub and signed_in(request)):
        key = _key("CBI_WORKFLOW_KEY")
        if key and not _matches(request.headers.get(WORKFLOW_HEADER), key):
            return JSONResponse({"detail": "Not authorized"}, status_code=401)
        return None

    # Logos and styles: no client information, and emails link to the logos.
    if path.startswith("/static/") and method in ("GET", "HEAD"):
        return None

    via_hub = from_hub or VIA_HUB in request.headers
    page = method == "GET" and "text/html" in request.headers.get("accept", "")
    if hub_key and not from_hub:
        if via_hub:
            # Redirecting would only bring them straight back.
            return PlainTextResponse("The hub's key does not match this service's CBI_HUB_KEY.", status_code=403)
        return _to_hub(request) if page else JSONResponse({"detail": "Not available here"}, status_code=403)

    if path in SIGN_IN or (path != "/" and path != "/admin/login" and signed_in(request)):
        return None
    if path == "/" and via_hub:
        return RedirectResponse("/transcripts", status_code=303)
    if page:
        # Through the hub, "/" means "sign in again"; see transcriptsProxy.js.
        return RedirectResponse("/", status_code=303) if via_hub else _to_hub(request)
    return JSONResponse({"detail": "Not authenticated"}, status_code=401)


def _to_hub(request: Request) -> RedirectResponse:
    hub = hub_origin(request.cookies.get(HUB_COOKIE), os.getenv("PORTAL_BASE_URL"))
    path = request.scope["path"]
    # An emailed link to a call opens that call, after signing in at the hub.
    target = path if re.fullmatch(r"/(user/transcripts|admin)/[\w/-]+", path) else "/transcripts"
    return RedirectResponse(hub + target, status_code=303, headers={"Cache-Control": "no-store"})


class Door:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            refusal = decide(Request(scope))
            if refusal is not None:
                return await refusal(scope, receive, send)
        elif scope["type"] == "websocket":
            return await send({"type": "websocket.close", "code": 1008})
        return await self.app(scope, receive, send)


class PublicFiles(StaticFiles):
    """Static files without the saved call recordings kept in the same folder."""

    async def get_response(self, path, scope):
        if os.path.normpath(path).split(os.sep)[0].lower() == "audio_cache":
            return PlainTextResponse("Not Found", status_code=404)
        return await super().get_response(path, scope)
