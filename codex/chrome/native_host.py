#!/usr/bin/python3 -I
"""Chrome native messaging. Accept exactly one allowlisted state per frame."""
import json
import ntpath
import os
from pathlib import Path, PureWindowsPath
import stat
import struct
import sys
import tempfile
import time

ORIGIN = 'chrome-extension://onmoafecldphffcabaolhdkmfdnmiifi/'
ALLOWED = {'idle', 'thinking', 'working', 'done', 'error', 'hello'}


def windows_appdata(raw):
    # Chrome launches .bat hosts via cmd.exe. Do not expand shell environment
    # variables or traverse UNC shares, device paths or alternate data streams.
    path = PureWindowsPath(raw)
    reserved = getattr(ntpath, 'isreserved', lambda p: PureWindowsPath(p).is_reserved())
    if (not path.is_absolute() or len(path.drive) != 2 or not path.drive[0].isalpha()
            or len(path.parts) < 2 or any(c in raw[2:] for c in '%!:"<>|?*')
            or any(ord(c) < 32 for c in raw)
            or any(p.endswith((' ', '.')) or reserved(p)
                   for p in path.parts[1:])):
        raise OSError('안전한 로컬 APPDATA 폴더가 필요합니다.')
    return path


def appdata():
    if os.name == 'nt':
        return Path(windows_appdata(os.environ.get('APPDATA', '')))
    return Path.home() / 'Library/Application Support'


def check_path(path, directory=False):
    # lstat also detects broken links. A Windows junction is a reparse point.
    try:
        st = path.lstat()
    except FileNotFoundError:
        return False
    if (getattr(st, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
            or not (stat.S_ISDIR if directory else stat.S_ISREG)(st.st_mode)
            or (os.name != 'nt' and st.st_uid != os.getuid())):
        raise OSError('안전하지 않은 연결 경로입니다. ' + str(path))
    return True


def ensure_directory(path, create=True):
    if os.name == 'nt':
        for parent in reversed(path.parents):
            check_path(parent, True)
    if not check_path(path, True) and create:
        path.mkdir(parents=True, mode=0o700, exist_ok=True)
        check_path(path, True)


def publish(state):
    directory = appdata() / 'DeepSeekChan Codex'
    ensure_directory(directory)
    check_path(directory / 'web-state.json')
    fd, draft = tempfile.mkstemp(prefix='.web-state-', dir=directory)
    try:
        with os.fdopen(fd, 'w', encoding='ascii') as stream:
            json.dump({'state': state, 'at': time.time_ns() // 1_000_000}, stream, separators=(',', ':'))
        os.replace(draft, directory / 'web-state.json')
    finally:
        try:
            os.unlink(draft)
        except FileNotFoundError:
            pass


def main():
    if len(sys.argv) < 2 or sys.argv[1] != ORIGIN:
        return 1
    os.umask(0o077)
    if os.name == 'nt':
        # Native Messaging uses binary length prefixes, including byte 0x0a.
        import msvcrt
        for stream in (sys.stdin, sys.stdout):
            msvcrt.setmode(stream.fileno(), os.O_BINARY)
    source = sys.stdin.buffer
    sink = sys.stdout.buffer
    while True:
        header = source.read(4)
        if not header:
            return 0
        if len(header) != 4:
            return 1
        size = struct.unpack('<I', header)[0]
        if size < 2 or size > 128:
            return 1
        raw = source.read(size)
        if len(raw) != size:
            return 1
        ok = False
        try:
            message = json.loads(raw.decode('utf-8'))
            if (type(message) is dict and set(message) == {'state'} and
                    type(message['state']) is str and message['state'] in ALLOWED):
                publish(message['state'])
                ok = True
        except (OSError, ValueError):
            pass
        reply = b'{"ok":true}' if ok else b'{"ok":false}'
        sink.write(struct.pack('<I', len(reply)) + reply)
        sink.flush()


if __name__ == '__main__':
    sys.exit(main())
