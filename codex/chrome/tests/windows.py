"""Exercise the Windows flow without touching the real registry or profile."""
from contextlib import contextmanager
import json
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch

sys.dont_write_bytecode = True
root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
import register
import native_host
sys.path.pop(0)


class Registry:
    HKEY_CURRENT_USER = 'HKCU'
    REG_SZ = 1
    value = None
    extra = 0

    def assert_key(self, scope, key):
        assert scope == self.HKEY_CURRENT_USER
        assert key == r'Software\Google\Chrome\NativeMessagingHosts\kr.deepseekchan.codex'

    def OpenKey(self, scope, key):
        self.assert_key(scope, key)
        if self.value is None:
            raise FileNotFoundError()
        return self.CreateKey(scope, key)

    @contextmanager
    def CreateKey(self, scope, key):
        self.assert_key(scope, key)
        yield self

    def QueryInfoKey(self, handle):
        return (0, int(self.value is not None) + self.extra, 0)

    def QueryValueEx(self, handle, name):
        assert name == ''
        return self.value, self.REG_SZ

    def SetValueEx(self, handle, name, reserved, kind, value):
        assert name == '' and reserved == 0 and kind == self.REG_SZ
        self.value = value

    def DeleteKey(self, scope, key):
        self.assert_key(scope, key)
        self.value = None


def rejected(fn, *args):
    try:
        fn(*args)
    except OSError:
        return
    raise AssertionError('unsafe operation accepted')


for unsafe in ('', '.', 'C:relative', 'C:' + chr(92), r'C:\tmp\..\data',
               r'\\server\share\user', r'\\?\C:\user', r'C:\tmp:alternate',
               r'C:\tmp\NUL', r'C:\tmp\%TEMP%', 'C:\\test\nline'):
    rejected(native_host.windows_appdata, unsafe)
assert native_host.windows_appdata(r'C:\Users\테스트 폴더\AppData\Roaming').name == 'Roaming'

with tempfile.TemporaryDirectory() as tmp:
    app = Path(tmp).resolve() / '한글 & 공백' / 'AppData' / 'Roaming'
    data = app / 'DeepSeekChan Codex'
    reg = Registry()
    reg.value = 'another manifest'
    for action in (True, False):
        rejected(register.register, action, app, reg)
    assert reg.value == 'another manifest' and not data.exists()
    reg.value = None
    base = data / 'chrome'
    base.mkdir(parents=True)
    unknown = base / 'chrome-native-host.bat'
    unknown.write_bytes(b'other file')
    rejected(register.register, True, app, reg)
    rejected(register.register, False, app, reg)
    assert unknown.read_bytes() == b'other file'
    unknown.unlink()
    register.register(True, app, reg)
    register.register(True, app, reg)
    manifest = Path(reg.value)
    assert manifest.parent == base
    cfg = json.loads(manifest.read_text(encoding='utf-8'))
    assert cfg['allowed_origins'] == [native_host.ORIGIN] and cfg['type'] == 'stdio'
    assert Path(cfg['path']) == unknown
    launcher = unknown.read_bytes().decode('ascii')
    assert '"%~dp0chrome-native-host.py" "%~1"' in launcher and 'pause' not in launcher
    assert (base / 'chrome-native-host.py').read_bytes() == (root / 'native_host.py').read_bytes()
    with patch.object(native_host, 'appdata', return_value=app):
        native_host.publish('hello')
    state = data / 'web-state.json'
    assert json.loads(state.read_text(encoding='ascii'))['state'] == 'hello'
    reg.extra = 1
    rejected(register.register, False, app, reg)
    reg.extra = 0
    original = manifest.read_bytes()
    manifest.write_text('{}', encoding='ascii')
    rejected(register.register, True, app, reg)
    rejected(register.register, False, app, reg)
    assert manifest.read_bytes() == b'{}' and reg.value is not None
    manifest.write_bytes(original)
    register.register(False, app, reg)
    register.register(False, app, reg)
    assert reg.value is None and not state.exists() and not list(base.iterdir())
    if sys.platform != 'win32':
        base.rmdir()
        base.symlink_to(Path(tmp), target_is_directory=True)
        rejected(register.register, True, app, reg)
        assert reg.value is None
print('PASS · mock HKCU / Unicode paths / collision checks / status location / removal')
