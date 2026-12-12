"""Register one Chrome native messaging host for the current OS user."""
import base64
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile

HERE = Path(__file__).resolve().parent
# The launchers use isolated mode, so explicitly import only the adjacent helper.
sys.dont_write_bytecode = True
sys.path.insert(0, str(HERE))
from native_host import ORIGIN, appdata, check_path, ensure_directory
sys.path.pop(0)

HOST = 'kr.deepseekchan.codex'
KEY = rf'Software\Google\Chrome\NativeMessagingHosts\{HOST}'
CONFLICT = '같은 이름의 다른 연결이나 파일이 있어 변경하지 않았습니다.'


def atomic(path, content, mode):
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix='.chan-')
    try:
        with os.fdopen(fd, 'wb') as f:
            if os.name != 'nt':
                os.fchmod(f.fileno(), mode)
            f.write(content)
        os.replace(tmp, path)
    finally:
        Path(tmp).unlink(missing_ok=True)


def check_key(reg, config):
    try:
        key = reg.OpenKey(reg.HKEY_CURRENT_USER, KEY)
    except FileNotFoundError:
        return False
    with key:
        if reg.QueryInfoKey(key)[:2] != (0, 1):
            raise OSError(CONFLICT)
        try:
            value, kind = reg.QueryValueEx(key, '')
        except FileNotFoundError:
            raise OSError(CONFLICT) from None
        if kind != reg.REG_SZ or value != str(config):
            raise OSError(CONFLICT)
        return True


def register(install, app, reg=None):
    os.umask(0o077)
    data = app / 'DeepSeekChan Codex'
    base = data / 'chrome' if reg else data
    native = base / 'chrome-native-host.py'
    entry = base / 'chrome-native-host.bat' if reg else native
    folder = base if reg else app / 'Google/Chrome/NativeMessagingHosts'
    config = folder / (HOST + '.json')
    state = data / 'web-state.json'
    for directory in (data, base, folder):
        ensure_directory(directory, create=False)
    registered = check_key(reg, config) if reg else False
    manifest = {'name': HOST, 'description': 'DeepSeek Chan for Codex and ChatGPT',
                'path': str(entry), 'type': 'stdio', 'allowed_origins': [ORIGIN]}
    # Never take ownership of another host's files, even on removal.
    managed = check_path(config)
    if managed and (config.stat().st_size > 8192 or json.loads(config.read_text(encoding='utf-8')) != manifest):
        raise OSError(CONFLICT)
    for file in {native, entry}:
        if check_path(file) and not managed:
            raise OSError(CONFLICT)
    check_path(state)
    if not install:
        if registered:
            reg.DeleteKey(reg.HKEY_CURRENT_USER, KEY)
        if managed:
            for file in {native, entry}:
                file.unlink(missing_ok=True)
            config.unlink()
            state.unlink(missing_ok=True)
        print('ChatGPT 웹 연결을 해제했어요. Chrome에서도 확장 프로그램을 삭제해 주세요.')
        return
    public = json.loads((HERE / 'extension/manifest.json').read_text(encoding='utf-8'))['key']
    digest = hashlib.sha256(base64.b64decode(public, validate=True)).hexdigest()[:32]
    expected_id = ''.join(chr(97 + int(n, 16)) for n in digest)
    if ORIGIN != 'chrome-extension://' + expected_id + '/':
        raise ValueError('확장 프로그램 키가 일치하지 않습니다.')
    native_code = (HERE / 'native_host.py').read_bytes()
    for directory in (base, folder):
        ensure_directory(directory)
    if not managed:
        atomic(config, json.dumps(manifest, indent=2).encode('ascii'), 0o600)
    atomic(native, native_code, 0o700)
    if reg:
        # Static ASCII batch code uses %~dp0 so Korean usernames remain intact.
        atomic(entry, (HERE / 'native_host.bat').read_bytes(), 0o700)
        if not registered:
            with reg.CreateKey(reg.HKEY_CURRENT_USER, KEY) as key:
                if reg.QueryInfoKey(key)[:2] != (0, 0):
                    raise OSError(CONFLICT)
                reg.SetValueEx(key, '', 0, reg.REG_SZ, str(config))
    print('현재 사용자에게 웹 연결을 등록했어요. Chrome에서 extension 폴더를 불러온 뒤 ChatGPT 탭을 새로고침해 주세요.')


if __name__ == '__main__':
    if sys.argv[1:] not in (['install'], ['remove']):
        sys.exit('register.py 뒤에 install 또는 remove를 지정해 주세요.')
    try:
        winreg = None
        if os.name == 'nt':
            import winreg
        register(sys.argv[1] == 'install', appdata(), winreg)
    except (ValueError, OSError, KeyError, AttributeError) as error:
        sys.exit('웹 연결 설정 실패 · ' + str(error))
