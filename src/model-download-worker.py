"""Hidden, public Hub downloads. Arguments are supplied by Caps, never a shell."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import tempfile
import urllib.request
import zipfile
from pathlib import Path

import ctypes
import errno
import json
import os
import re
import selectors
import socket
import sys
import threading
import time
import traceback


_UNSET = object()
_IN_PROGRESS = {errno.EINPROGRESS, errno.EWOULDBLOCK, errno.EALREADY, 10035, 10036, 10037}


def configure_tls_certificates():
    current = os.environ.get('SSL_CERT_FILE')
    if not current or not os.path.isfile(current):
        try:
            import certifi
            cafile = certifi.where()
            if cafile and os.path.isfile(cafile):
                os.environ['SSL_CERT_FILE'] = cafile
                if not os.environ.get('REQUESTS_CA_BUNDLE') or not os.path.isfile(os.environ['REQUESTS_CA_BUNDLE']):
                    os.environ['REQUESTS_CA_BUNDLE'] = cafile
        except ImportError:
            pass


def _interleave_addrinfos(infos):
    groups = {}
    for info in infos:
        groups.setdefault(info[0], []).append(info)
    interleaved = []
    buckets = list(groups.values())
    index = 0
    while True:
        added = False
        for bucket in buckets:
            if index < len(bucket):
                interleaved.append(bucket[index])
                added = True
        if not added:
            break
        index += 1
    return interleaved


def happy_eyeballs_connect(
    address,
    timeout=_UNSET,
    source_address=None,
    socket_options=None,
    *,
    family=socket.AF_UNSPEC,
    all_errors=False,
    attempt_delay=0.25,
):
    effective_timeout = (
        timeout
        if (timeout is None or isinstance(timeout, (int, float)))
        else socket.getdefaulttimeout()
    )
    host, port = address
    if isinstance(host, str) and host.startswith('[') and host.endswith(']'):
        host = host[1:-1]
    infos = _interleave_addrinfos(socket.getaddrinfo(host, port, family, socket.SOCK_STREAM))
    if not infos:
        raise OSError('getaddrinfo returns an empty list')

    deadline = (time.monotonic() + effective_timeout) if effective_timeout is not None else None
    selector = selectors.DefaultSelector()
    pending = {}
    errors = []
    next_idx = 0
    next_start_at = time.monotonic()

    def _close_quietly(sock):
        try:
            selector.unregister(sock)
        except Exception:
            pass
        try:
            sock.close()
        except OSError:
            pass

    def _start_one(res):
        af, socktype, proto, _canonname, sa = res
        sock = socket.socket(af, socktype, proto)
        try:
            for opt in (socket_options or ()):
                sock.setsockopt(*opt)
            sock.setblocking(False)
            if source_address:
                sock.bind(source_address)
            err = sock.connect_ex(sa)
        except OSError as exc:
            _close_quietly(sock)
            errors.append(exc)
            return None
        if err == 0:
            return sock
        if err in _IN_PROGRESS:
            selector.register(sock, selectors.EVENT_WRITE)
            pending[sock] = True
            return None
        _close_quietly(sock)
        errors.append(OSError(err, os.strerror(err)))
        return None

    try:
        while next_idx < len(infos) or pending:
            now = time.monotonic()
            if deadline is not None and now >= deadline:
                errors.append(TimeoutError('timed out'))
                break
            while next_idx < len(infos) and (not pending or time.monotonic() >= next_start_at):
                winner = _start_one(infos[next_idx])
                next_idx += 1
                if winner is not None:
                    for other in list(pending):
                        _close_quietly(other)
                    pending.clear()
                    winner.settimeout(effective_timeout)
                    return winner
                if pending:
                    next_start_at = time.monotonic() + attempt_delay
                    break
            if not pending:
                if next_idx < len(infos):
                    continue
                break
            wait = None
            if next_idx < len(infos):
                wait = max(0.0, next_start_at - time.monotonic())
            if deadline is not None:
                rem = max(0.0, deadline - time.monotonic())
                wait = rem if wait is None else min(wait, rem)
            for key, _ in selector.select(wait):
                sock = key.fileobj
                try:
                    selector.unregister(sock)
                except Exception:
                    pass
                pending.pop(sock, None)
                try:
                    so_err = sock.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR)
                except OSError as exc:
                    _close_quietly(sock)
                    errors.append(exc)
                    continue
                if so_err == 0:
                    try:
                        sock.getpeername()
                    except OSError as exc:
                        _close_quietly(sock)
                        errors.append(exc)
                        continue
                    for other in list(pending):
                        _close_quietly(other)
                    pending.clear()
                    sock.settimeout(effective_timeout)
                    return sock
                _close_quietly(sock)
                errors.append(OSError(so_err, os.strerror(so_err)))
    finally:
        for sock in list(pending):
            _close_quietly(sock)
        pending.clear()
        selector.close()

    last_err = errors[-1] if errors else OSError('getaddrinfo returns an empty list')
    if all_errors:
        raise ExceptionGroup('create_connection failed', errors or [last_err])
    raise last_err


def install_happy_eyeballs():
    def _socket_create_connection(address, timeout=_UNSET, source_address=None, *, all_errors=False):
        return happy_eyeballs_connect(
            address,
            timeout=timeout,
            source_address=source_address,
            all_errors=all_errors,
        )

    socket.create_connection = _socket_create_connection

    try:
        import urllib3.util.connection as _u3_conn
        from urllib3.exceptions import LocationParseError
    except ImportError:
        return

    def _urllib3_create_connection(address, timeout=_UNSET, source_address=None, socket_options=None):
        host, port = address
        if isinstance(host, str) and host.startswith('[') and host.endswith(']'):
            host = host[1:-1]
        try:
            host.encode('idna')
        except UnicodeError:
            raise LocationParseError(f"'{host}', label empty or too long") from None
        return happy_eyeballs_connect(
            (host, port),
            timeout=timeout,
            source_address=source_address,
            socket_options=socket_options,
            family=_u3_conn.allowed_gai_family(),
        )

    _u3_conn.create_connection = _urllib3_create_connection


class RedactedStream:
    def __init__(self, stream):
        self.stream = stream

    def write(self, value):
        value = re.sub(r'(https?://)[^/@\s]+@', r'\1[redacted]@', str(value))
        value = re.sub(r'https?://[^\s\x27\x22<>]+', lambda m: m[0].split('?')[0] + ('?[redacted]' if '?' in m[0] else ''), str(value))
        value = re.sub(r'(?i)(authorization\s*[:=]\s*)(?:bearer\s+)?\S+', r'\1[redacted]', value)
        value = re.sub(r'(?i)(bearer\s+|(?:access_)?token\s*[:=]\s*)\S+', r'\1[redacted]', value)
        value = re.sub(r'hf_[A-Za-z0-9]+', '[redacted]', value)
        return self.stream.write(value)

    def flush(self):
        self.stream.flush()

    def isatty(self):
        return False


def watch_parent(pid):
    if os.name == 'nt':
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel.OpenProcess.argtypes = [ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]
        kernel.OpenProcess.restype = ctypes.c_void_p
        kernel.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
        handle = kernel.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE, no elevated access.
        if not handle:
            os._exit(75)
        kernel.WaitForSingleObject(handle, 0xFFFFFFFF)
        os._exit(75)
    while True:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            os._exit(75)
        time.sleep(.5)


def _map_resource_destination(root, name):
    if os.name != 'nt':
        if name.startswith('whisperx/cuda/'):
            return None
        win_prefix = 'whisperx/cpu/python/Lib/site-packages/'
        if name.startswith(win_prefix):
            py_ver = f'python{sys.version_info.major}.{sys.version_info.minor}'
            mapped = f'whisperx/cpu/python/lib/{py_ver}/site-packages/' + name[len(win_prefix):]
            return (root / mapped).resolve()
    return (root / name).resolve()


def ensure_speech_resources(root, manifest, staging):
    configure_tls_certificates()
    missing = {}
    for name, expected in manifest['files'].items():
        target = _map_resource_destination(root, name)
        if target is None:
            continue
        if not target.is_relative_to(root):
            raise ValueError('Invalid resource path')
        if target.is_file():
            with target.open('rb') as stream:
                if hashlib.file_digest(stream, 'sha256').hexdigest() == expected:
                    continue
        missing[name] = target
    if not missing:
        return
    # Any interrupted download stays in the model staging area, never at a live path.
    with tempfile.TemporaryFile(dir=staging) as payload:
        with urllib.request.urlopen(manifest['url'], timeout=90) as response:
            import shutil
            shutil.copyfileobj(response, payload, length=1024 * 1024)
        with zipfile.ZipFile(payload) as archive:
            for name, target in missing.items():
                target.parent.mkdir(parents=True, exist_ok=True)
                with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as output:
                    temporary = Path(output.name)
                try:
                    digest = hashlib.sha256()
                    with archive.open(name) as source, temporary.open('wb') as output:
                        while chunk := source.read(1024 * 1024):
                            digest.update(chunk)
                            output.write(chunk)
                    if digest.hexdigest() != manifest['files'][name]:
                        raise ValueError('Downloaded speech resource failed verification: ' + name)
                    os.replace(temporary, target)
                finally:
                    temporary.unlink(missing_ok=True)


def main():
    parent, repo, revision, destination, files = sys.argv[1:]
    threading.Thread(target=watch_parent, args=(int(parent),), daemon=True).start()
    sys.stdout = RedactedStream(sys.stdout)
    sys.stderr = RedactedStream(sys.stderr)
    configure_tls_certificates()
    install_happy_eyeballs()
    from huggingface_hub import snapshot_download
    # Shared speech files and the pinned model have independent destinations.
    with ThreadPoolExecutor(max_workers=1) as pool:
        resources = None
        if 'CAPS_SPEECH_RESOURCES' in os.environ:
            resources = pool.submit(ensure_speech_resources, Path(os.environ['CAPS_RESOURCES_ROOT']).resolve(),
                                    json.loads(os.environ['CAPS_SPEECH_RESOURCES']), destination)
        snapshot_download(repo_id=repo, revision=revision, local_dir=destination,
                          allow_patterns=json.loads(files), token=False, max_workers=2)
        if resources is not None:
            resources.result()


if __name__ == '__main__':
    try:
        main()
    except Exception:
        traceback.print_exc()
        sys.exit(1)
