import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import createBackend from '../extension/cloakroom-windows-bridge/backend/main.mjs';

const directory = fs.mkdtempSync(path.resolve('work/attachment-timeout-'));
const module = path.join(directory, 'cloakroom');
fs.mkdirSync(module);
fs.writeFileSync(path.join(module, '__init__.py'), '');
fs.writeFileSync(path.join(module, 'bridge.py'), `
import json, sys, time
for line in sys.stdin:
    request = json.loads(line)
    if request['method'] == 'mask':
        time.sleep(3.8)
        result = {'messages': request['messages'], 'degraded': False, 'privacy': {'failure': 'send'}}
    else:
        result = {'ready': True, 'privacy': {'failure': 'send'}}
    print(json.dumps({'id': request['id'], 'result': result}), flush=True)
`);

process.env.CLOAKROOM_HOME = path.join(directory, 'home');
process.env.CLOAKROOM_PYTHON ||= path.resolve('.venv/Scripts/python.exe');
process.env.PYTHONPATH = directory;
const backend = createBackend({ config: {} });
const interceptors = new Map();
const notifications = [];
const context = {
  backend: {
    call: (method, params) => method === 'mask' ? backend.mask(params) : backend.health(),
  },
  intercept: (name, handler) => interceptors.set(name, handler),
  toast: (...args) => notifications.push(args),
};
vm.runInNewContext(fs.readFileSync('extension/cloakroom-windows-bridge/auto-send.js', 'utf8'), {
  window: { codexPlus: { extension: (register) => register(context) }, dispatchEvent: () => {} },
  CustomEvent,
  setTimeout,
  clearTimeout,
});

try {
  const rpc = interceptors.get('codex/request');
  const image = await rpc({ method: 'turn/start', params: {
    cwd: process.cwd(), input: [{ type: 'image', path: 'synthetic.png' }],
  } }, async request => request);
  assert(!JSON.stringify(image).includes('可能未脱敏'), 'attachment scan should survive OCR taking longer than three seconds');

  const text = await rpc({ method: 'turn/start', params: {
    cwd: process.cwd(), input: [{ type: 'text', text: 'synthetic text', text_elements: [] }],
  } }, async request => request);
  assert(JSON.stringify(text).includes('可能未脱敏'), 'plain-text fallback should retain its short timeout');
  assert(notifications.length > 0);
  console.log('PASS attachment scan gets its OCR budget while plain-text failures still send with a warning');
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
