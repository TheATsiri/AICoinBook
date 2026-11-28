"""Server-side access to Supabase Auth and the private Coinbook media bucket."""

import json
import os
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import HTTPRedirectHandler, Request, build_opener

PROJECT_URL = os.environ.get("COINBOOK_SUPABASE_URL", "").strip().rstrip("/")
SECRET_KEY = os.environ.get("COINBOOK_SUPABASE_SECRET_KEY", "").strip()
MEDIA_BUCKET = os.environ.get("COINBOOK_SUPABASE_MEDIA_BUCKET", "coinbook-media")


class SupabaseError(RuntimeError):
    def __init__(self, status=503):
        self.status = status
        super().__init__(f"Supabase request failed ({status})")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request(path, *, method="GET", data=None, content_type="application/json", client_ip=None):
    headers = {"apikey": SECRET_KEY, "Authorization": f"Bearer {SECRET_KEY}"}
    if data is not None:
        headers["Content-Type"] = content_type
    if client_ip:
        headers["Sb-Forwarded-For"] = client_ip
    try:
        with build_opener(NoRedirect).open(
            Request(PROJECT_URL + path, data=data, headers=headers, method=method), timeout=15,
        ) as response:
            return response.read()
    except HTTPError as exc:
        status = exc.code
        with exc:
            if status == 400 and path.startswith("/storage/v1/object/authenticated/"):
                try:
                    details = json.loads(exc.read(4096))
                except (ValueError, OSError):
                    details = None
                if isinstance(details, dict) and details.get("code") == "NoSuchKey":
                    status = 404
        raise SupabaseError(status) from None
    except (URLError, OSError) as exc:
        raise SupabaseError() from exc


def auth(action, payload, client_ip=None):
    response = request(f"/auth/v1/{action}", method="POST", data=json.dumps(payload).encode(), client_ip=client_ip)
    return json.loads(response) if response else {}


def media_path(filename, *, authenticated=False):
    prefix = "authenticated/" if authenticated else ""
    return f"/storage/v1/object/{prefix}{quote(MEDIA_BUCKET, safe='')}/{quote(filename, safe='')}"


def read_media(filename):
    return request(media_path(filename, authenticated=True))


def write_media(filename, data):
    request(media_path(filename), method="POST", data=data, content_type="image/jpeg")


def delete_media(filename):
    request(
        f"/storage/v1/object/{quote(MEDIA_BUCKET, safe='')}", method="DELETE",
        data=json.dumps({"prefixes": [filename]}).encode(),
    )
