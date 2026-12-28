import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const python = fileURLToPath(new URL('../whisperx/cpu/python/python.exe', import.meta.url));
const worker = fileURLToPath(new URL('../src/model-download-worker.py', import.meta.url));
const run = promisify(execFile);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('speech resources verify downloads, preserve good files, and reject unsafe paths', { skip: !existsSync(python) }, async () => {
  const code = String.raw`import hashlib, importlib.util, io, pathlib, sys, tempfile, zipfile
from unittest.mock import patch
spec = importlib.util.spec_from_file_location('worker', sys.argv[1])
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)
with tempfile.TemporaryDirectory() as directory:
 root = pathlib.Path(directory).resolve()
 staging = root / 'staging'
 staging.mkdir()
 name = 'models/alignment/test.pth'
 data = b'verified speech resource'
 manifest = {'url': 'https://example.test/resources.zip', 'files': {name: hashlib.sha256(data).hexdigest()}}
 def archive(content):
  payload = io.BytesIO()
  with zipfile.ZipFile(payload, 'w') as output:
   output.writestr(name, content)
  payload.seek(0)
  return payload
 with patch.object(worker.urllib.request, 'urlopen', return_value=archive(data)):
  worker.ensure_speech_resources(root, manifest, staging)
 target = root / name
 assert target.read_bytes() == data
 with patch.object(worker.urllib.request, 'urlopen', side_effect=AssertionError('Already verified files must work offline')):
  worker.ensure_speech_resources(root, manifest, staging)
 target.write_bytes(b'existing incomplete file')
 with patch.object(worker.urllib.request, 'urlopen', return_value=archive(b'corrupt download')):
  try:
   worker.ensure_speech_resources(root, manifest, staging)
   raise AssertionError('Corrupt resource accepted')
  except ValueError:
   pass
 assert target.read_bytes() == b'existing incomplete file'
 assert list(target.parent.iterdir()) == [target]
 manifest['files'] = {'../outside.pth': 'bad'}
 try:
  worker.ensure_speech_resources(root, manifest, staging)
  raise AssertionError('Unsafe resource path accepted')
 except ValueError:
  pass
print('speech-resources-ok')
`;
  const result = await run(python, ['-B', '-c', code, worker], { windowsHide: true, timeout: 10000 });
  assert.match(result.stdout, /speech-resources-ok/);
});

test('bundled Python worker uses anonymous snapshot_download and redacts its log streams', { skip: !existsSync(python) }, async () => {
  const code = `import sys, types
module = types.ModuleType('huggingface_hub')
def download(**kw):
 assert kw['token'] is False
 assert kw['revision'] == 'a' * 40
 assert kw['repo_id'] == 'Systran/faster-whisper-small'
 print('Authorization: Bearer verySecretToken')
 print('https://example.com/file?token=secretQuery')
 print('worker-ok')
module.snapshot_download = download
sys.modules['huggingface_hub'] = module
worker = sys.argv[1]
sys.argv = [worker, sys.argv[2], 'Systran/faster-whisper-small', 'a'*40, '.', '["model.bin"]']
exec(compile(open(worker, encoding='utf-8').read(), worker, 'exec'), {'__name__':'__main__'})`;
  const result = await run(python, ['-c', code, worker, String(process.pid)], { windowsHide: true, timeout: 5000 });
  assert.match(result.stdout, /worker-ok/);
  assert.doesNotMatch(result.stdout + result.stderr, /verySecretToken|secretQuery/);
});

test('worker exits when its parent is killed, leaving only resumable staged data', { skip: !existsSync(python), timeout: 7000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'caps-worker-parent-'));
  const heartbeat = join(root, 'heartbeat');
  let parent; let workerPid;
  const code = `import sys, types, time, pathlib
module=types.ModuleType('huggingface_hub')
heartbeat=pathlib.Path(sys.argv[3])
def download(**kw):
 while True:
  heartbeat.write_text(str(time.time()))
  time.sleep(.03)
module.snapshot_download=download
sys.modules['huggingface_hub']=module
worker=sys.argv[1]
sys.argv=[worker,sys.argv[2],'Systran/faster-whisper-small','a'*40,'.','["model.bin"]']
exec(compile(open(worker,encoding='utf-8').read(),worker,'exec'),{'__name__':'__main__'})`;
  const helper = join(root, 'parent.cjs');
  await writeFile(helper, `const {spawn}=require('node:child_process'); const child=spawn(${JSON.stringify(python)}, ['-c', ${JSON.stringify(code)}, ${JSON.stringify(worker)}, String(process.pid), ${JSON.stringify(heartbeat)}], {windowsHide:true,stdio:'ignore'}); console.log(child.pid); setInterval(()=>{},1000);`);
  try {
    parent = spawn(process.execPath, [helper], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const [data] = await once(parent.stdout, 'data'); workerPid = Number(data.toString().trim());
    for (let attempt = 0; !existsSync(heartbeat) && attempt < 50; attempt++) await delay(30);
    assert.equal(existsSync(heartbeat), true, 'Worker never started');
    parent.kill(); await once(parent, 'close');
    await delay(650);
    const first = await readFile(heartbeat, 'utf8'); await delay(250);
    assert.equal(await readFile(heartbeat, 'utf8'), first, 'Orphaned worker kept downloading');
  } finally {
    parent?.kill();
    if (workerPid) try { process.kill(workerPid); } catch { /* Already stopped by its parent monitor. */ }
    await rm(root, { recursive: true, force: true });
  }
});

test('Happy Eyeballs falls back from stalled IPv6 candidates to IPv4 within ~250ms', { skip: !existsSync(python) }, async () => {
  const code = String.raw`import errno, importlib.util, selectors, socket, sys, threading, time
from unittest.mock import patch
spec = importlib.util.spec_from_file_location('worker', sys.argv[1])
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)

server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
server.bind(('127.0.0.1', 0))
server.listen(4)
port = server.getsockname()[1]
stop = False
def accept_loop():
  server.settimeout(0.1)
  while not stop:
    try:
      conn, _ = server.accept()
      conn.close()
    except socket.timeout:
      pass
    except OSError:
      break
t = threading.Thread(target=accept_loop, daemon=True)
t.start()

class StalledIPv6Socket:
  def __init__(self):
    self.closed = False
    self.timeout = None
  def setsockopt(self, *args): pass
  def setblocking(self, flag): pass
  def settimeout(self, t): self.timeout = t
  def bind(self, addr): pass
  def connect_ex(self, sa): return errno.EINPROGRESS
  def getsockopt(self, level, opt): return 0
  def close(self): self.closed = True

real_socket = socket.socket
real_selector_cls = selectors.DefaultSelector
real_getaddrinfo = socket.getaddrinfo
stalled_sockets = []

class HybridSelector:
  def __init__(self):
    self._real = real_selector_cls()
    self._fake = set()
  def register(self, fileobj, events, data=None):
    if isinstance(fileobj, StalledIPv6Socket):
      self._fake.add(fileobj)
      return None
    return self._real.register(fileobj, events, data)
  def unregister(self, fileobj):
    if isinstance(fileobj, StalledIPv6Socket):
      self._fake.discard(fileobj)
      return None
    return self._real.unregister(fileobj)
  def select(self, timeout=None):
    if not self._real.get_map():
      if timeout:
        time.sleep(min(timeout, 0.3))
      return []
    return self._real.select(timeout)
  def close(self):
    self._fake.clear()
    self._real.close()

def fake_socket(af=socket.AF_INET, *args, **kwargs):
  if af == socket.AF_INET6:
    s = StalledIPv6Socket()
    stalled_sockets.append(s)
    return s
  return real_socket(af, *args, **kwargs)

def fake_getaddrinfo(host, p, family=0, socktype=0, proto=0, flags=0):
  return [
    (socket.AF_INET6, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', ('::1', p, 0, 0)),
    (socket.AF_INET6, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', ('::1', p, 0, 0)),
    (socket.AF_INET6, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', ('::1', p, 0, 0)),
    (socket.AF_INET6, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', ('::1', p, 0, 0)),
    (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', ('127.0.0.1', port)),
  ]

import urllib3.util.connection as u3_conn
orig_sock_cc = socket.create_connection
orig_u3_cc = u3_conn.create_connection
try:
  worker.install_happy_eyeballs()
  with patch.object(socket, 'socket', side_effect=fake_socket), \
       patch.object(selectors, 'DefaultSelector', HybridSelector), \
       patch.object(socket, 'getaddrinfo', side_effect=fake_getaddrinfo):
    t0 = time.monotonic()
    s1 = socket.create_connection(('huggingface.test', port), timeout=10)
    d1 = time.monotonic() - t0
    s1.close()
    assert d1 < 1.0, f'socket.create_connection too slow: {d1:.3f}s'

    t0 = time.monotonic()
    s2 = u3_conn.create_connection(('huggingface.test', port), timeout=10)
    d2 = time.monotonic() - t0
    s2.close()
    assert d2 < 1.0, f'urllib3 create_connection too slow: {d2:.3f}s'

    assert stalled_sockets and all(s.closed for s in stalled_sockets), 'Abandoned IPv6 sockets must be closed'
    print(f'happy-eyeballs-ok d1={d1:.3f}s d2={d2:.3f}s')
finally:
  socket.create_connection = orig_sock_cc
  u3_conn.create_connection = orig_u3_cc
  stop = True
  server.close()
  t.join(timeout=1.0)
`;
  const result = await run(python, ['-B', '-c', code, worker], { windowsHide: true, timeout: 10000 });
  assert.match(result.stdout, /happy-eyeballs-ok/);
});

test('configure_tls_certificates populates SSL_CERT_FILE from certifi when missing or invalid and preserves custom bundles', { skip: !existsSync(python) }, async () => {
  const code = String.raw`import importlib.util, os, pathlib, sys, tempfile, certifi
spec = importlib.util.spec_from_file_location('worker', sys.argv[1])
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)

expected = certifi.where()
assert os.path.isfile(expected)

for bad in (None, '/var/empty/cert.pem'):
  os.environ.pop('SSL_CERT_FILE', None)
  os.environ.pop('REQUESTS_CA_BUNDLE', None)
  if bad is not None:
    os.environ['SSL_CERT_FILE'] = bad
  worker.configure_tls_certificates()
  assert os.environ['SSL_CERT_FILE'] == expected
  assert os.environ['REQUESTS_CA_BUNDLE'] == expected

with tempfile.NamedTemporaryFile(delete=False) as custom:
  custom_path = custom.name
try:
  os.environ['SSL_CERT_FILE'] = custom_path
  os.environ.pop('REQUESTS_CA_BUNDLE', None)
  worker.configure_tls_certificates()
  assert os.environ['SSL_CERT_FILE'] == custom_path
  print('tls-certs-ok')
finally:
  os.unlink(custom_path)
`;
  const result = await run(python, ['-B', '-c', code, worker], { windowsHide: true, timeout: 10000 });
  assert.match(result.stdout, /tls-certs-ok/);
});
