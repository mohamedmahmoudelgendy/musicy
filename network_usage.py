"""In-memory totals of observed external HTTP response bodies, without request identities."""

from contextlib import contextmanager
from contextvars import ContextVar
from ipaddress import ip_address
from threading import Lock
from urllib.parse import urlsplit
import uuid

import requests


private_request = ContextVar("private_request", default=False)
_SESSION = uuid.uuid4().hex
_LOCK = Lock()
_BYTES = {}
_LIMIT = 2 ** 53 - 1


def external_response(url):
    try:
        parsed = urlsplit(url)
        host = (parsed.hostname or '').rstrip('.').lower()
    except (TypeError, ValueError):
        return False
    if parsed.scheme not in ('http', 'https') or not host or host == 'localhost' or host.endswith('.localhost'):
        return False
    try:
        address = ip_address(host)
        address = getattr(address, 'ipv4_mapped', None) or address
        return not (address.is_loopback or address.is_unspecified)
    except ValueError:
        return True


def observe_response(category, response):
    if private_request.get() or not external_response(response.url):
        return
    try:
        observed = response.raw.tell()
    except (AttributeError, OSError, TypeError, ValueError):
        return
    if type(observed) is not int or not 0 <= observed <= _LIMIT:
        return
    with _LOCK:
        # A paced stream reports progress before it closes. The final sample
        # includes unread-at-last-check bytes only, including on disconnect.
        previous = getattr(response, '_musicy_observed', 0)
        if observed < previous:
            return
        response._musicy_observed = observed
        _BYTES[category] = min(_LIMIT, _BYTES.get(category, 0) + observed - previous)


def snapshot():
    with _LOCK:
        return {'session': _SESSION, 'bytes': dict(_BYTES)}


@contextmanager
def stream(category, url, **kwargs):
    with requests.get(url, stream=True, **kwargs) as response:
        try:
            yield response
        finally:
            for completed in [*response.history, response]:
                observe_response(category, completed)


def get(category, url, **kwargs):
    with stream(category, url, **kwargs) as response:
        _ = response.content
        return response


class MetadataSession(requests.Session):
    def request(self, method, url, **kwargs):
        kwargs.setdefault('timeout', (4, 7))
        response = super().request(method, url, **kwargs)
        for completed in [*response.history, response]:
            observe_response('metadata', completed)
        return response
