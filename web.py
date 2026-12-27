"""Public hosting is opt-in. Browser sessions own all of their project files."""
import hashlib
import hmac
import os
import re
import secrets
import time
from collections import deque
from urllib.parse import urlsplit

from fastapi.responses import JSONResponse

ORIGIN = (os.getenv('RENDER_EXTERNAL_URL') or os.getenv('BEHAT_ORIGIN', '')).rstrip('/')
PUBLIC = bool(ORIGIN)
SITE = urlsplit(ORIGIN)
if PUBLIC and (SITE.scheme != 'https' or not SITE.hostname or SITE.path or SITE.query
               or SITE.username or SITE.fragment):
    raise RuntimeError('BEHAT_ORIGIN must be an HTTPS origin, e.g. https://studio.example.org')
COOKIE = '__Host-behat'
SECRET = secrets.token_bytes(32)
requests = {}
PROTECTED = {'job', 'stem', 'listen', 'project', 'original', 'render', 'cancel', 'mp3', 'zip', 'mix'}


def session(value):
    if not value or not re.fullmatch(r'[a-f0-9]{64}\.[a-f0-9]{64}', value):
        return None
    key, sig = value.split('.')
    if hmac.compare_digest(hmac.digest(SECRET, key.encode(), 'sha256').hex(), sig):
        return hashlib.sha256(key.encode()).hexdigest()
    return None


def allow_upload(ip):
    now = time.monotonic()
    entries = requests.setdefault(ip, deque())
    while entries and now-entries[0] > 60:
        entries.popleft()
    if len(entries) >= 10:
        return False
    entries.append(now)
    return True


def prune():
    now = time.monotonic()
    for ip, entries in list(requests.items()):
        if now-entries[-1] > 60:
            requests.pop(ip, None)


def error(code, text):
    return JSONResponse({'detail': text}, status_code=code, headers={'Cache-Control': 'no-store'})


async def guard(request, call_next, jobs):
    host = request.headers.get('host', '').lower()
    if not PUBLIC:
        if host.split(':')[0] not in ('localhost', '127.0.0.1'):
            return error(403, 'Chỉ hỗ trợ truy cập cục bộ.')
        request.state.owner = None
        return await call_next(request)
    if host != SITE.netloc.lower():
        return error(403, 'Địa chỉ truy cập không hợp lệ.')
    origin = request.headers.get('origin')
    if (origin and origin != ORIGIN) or request.headers.get('sec-fetch-site') == 'cross-site':
        return error(403, 'Yêu cầu ngoài trang bị từ chối.')
    if request.method not in ('GET', 'HEAD') and (origin != ORIGIN or request.headers.get('x-behat') != '1'):
        return error(403, 'Hãy mở lại trang rồi thử lại.')
    owner = session(request.cookies.get(COOKIE))
    request.state.owner = owner
    path = request.url.path.strip('/').split('/')
    if path[0] in PROTECTED or path[0] == 'source':
        if not owner:
            return error(401, 'Phiên đã hết hạn. Tải lại trang để bắt đầu.')
        if path[0] in PROTECTED:
            job = jobs.get(path[1]) if len(path) >= 2 else None
            if not job or job.owner != owner:
                return error(404, 'Không tìm thấy dự án hoặc dự án đã hết hạn.')
        if path[0] == 'source' and not allow_upload(request.client.host):
            return error(429, 'Bạn đã tải nhiều tệp. Vui lòng thử lại sau một phút.')
    response = await call_next(request)
    if request.url.path == '/' and not owner:
        key = secrets.token_hex(32)
        sig = hmac.digest(SECRET, key.encode(), 'sha256').hex()
        response.set_cookie(COOKIE, key+'.'+sig, secure=True, httponly=True, samesite='strict', path='/')
    response.headers['Cache-Control'] = 'private, no-store'
    response.headers['Referrer-Policy'] = 'no-referrer'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['X-Frame-Options'] = 'DENY'
    response.headers['Content-Security-Policy'] = (
        "default-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; "
        "img-src 'self' data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'"
    )
    return response

