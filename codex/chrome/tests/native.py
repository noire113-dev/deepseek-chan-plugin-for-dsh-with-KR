"""End-to-end registration and native protocol checks using only a temporary HOME."""
import json
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import time

root = Path(__file__).resolve().parents[1]


def packet(data):
    raw = json.dumps(data).encode('utf-8')
    return struct.pack('<I', len(raw)) + raw


with tempfile.TemporaryDirectory() as home:
    env = dict(os.environ, HOME=home)
    app = Path(home) / 'Library/Application Support'
    directory = app / 'DeepSeekChan Codex'
    registry = app / 'Google/Chrome/NativeMessagingHosts/kr.deepseekchan.codex.json'
    state = directory / 'web-state.json'
    run = lambda script: subprocess.run([root / script], env=env, check=True, capture_output=True)
    run('웹_연동_등록.command')
    cfg = json.loads(registry.read_text())
    program = Path(cfg['path'])
    assert program.parent == directory
    assert program.stat().st_mode & 0o777 == 0o700
    assert registry.stat().st_mode & 0o777 == 0o600
    origin, = cfg['allowed_origins']
    invalid = subprocess.run([program, 'chrome-extension://wrong/'], env=env, input=packet({'state':'done'}))
    assert invalid.returncode == 1 and not state.exists()
    host = subprocess.Popen([program, origin], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE)

    def send(data):
        host.stdin.write(packet(data))
        host.stdin.flush()
        n, = struct.unpack('<I', host.stdout.read(4))
        return json.loads(host.stdout.read(n))['ok']

    for msg in [{}, {'state':'other'}, {'state':['idle']}, {'state':'idle','text':'invalid'}, None]:
        assert not send(msg) and not state.exists()
    for name in ['thinking', 'working', 'done', 'error', 'idle', 'hello']:
        assert send({'state': name})
        value = json.loads(state.read_text())
        assert set(value) == {'state', 'at'} and value['state'] == name
        assert abs(value['at'] - time.time()*1000) < 3000
        assert state.stat().st_mode & 0o777 == 0o600
    assert not list(directory.glob('.web-state-*'))
    host.stdin.close()
    assert host.wait(timeout=2) == 0
    run('웹_연동_해제.command')
    assert not registry.exists() and not program.exists() and not state.exists()
    print('PASS · native host / isolated registration / privacy / permissions / removal')
