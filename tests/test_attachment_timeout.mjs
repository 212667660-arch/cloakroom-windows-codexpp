import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import vm from 'node:vm';
import createBackend from '../extension/cloakroom-windows-bridge/backend/main.mjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cloakroom-attachment-timeout-'));
const module = path.join(directory, 'cloakroom');
const home = path.join(directory, 'home');
fs.mkdirSync(module);
fs.mkdirSync(home);
fs.writeFileSync(path.join(module, '__init__.py'), '');
fs.writeFileSync(path.join(module, 'bridge.py'), `
import json, sys, time
for line in sys.stdin:
    request = json.loads(line)
    if request['method'] == 'mask':
        if request['session'] in ('hidden', 'slow-lookup'):
            time.sleep(8)
        else:
            time.sleep(3.1)
        result = {'messages': request['messages'], 'degraded': False, 'privacy': {'failure': 'send'}}
    else:
        result = {'ready': True, 'privacy': {'failure': 'send'}}
    print(json.dumps({'id': request['id'], 'result': result}), flush=True)
`);

const resolved = fs.realpathSync(directory);
const normalized = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
const projectHash = createHash('sha256').update(normalized).digest('hex');
fs.writeFileSync(path.join(home, 'privacy.bin'), JSON.stringify({ failurePolicies: { global: 'send', [projectHash]: 'hide' } }));
process.env.CLOAKROOM_HOME = home;
process.env.CLOAKROOM_PYTHON ||= path.resolve('.venv/Scripts/python.exe');
process.env.PYTHONPATH = directory;
const backend = createBackend({
  config: {},
  sessionQuery: { async filterSessions({ id }) {
    if (id === 'slow-lookup') await delay(1200);
    if (id === 'unresolved-project') return new Promise(() => {});
    return [{ id, cwd: directory }];
  } },
});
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
  CustomEvent: class {},
  setTimeout,
  clearTimeout,
});

try {
  const rpc = interceptors.get('codex/request');
  const pdf = await rpc({ method: 'turn/start', params: {
    cwd: process.cwd(), input: [{ type: 'file', path: 'synthetic.pdf' }],
  } }, async request => request);
  assert(!JSON.stringify(pdf).includes('可能未脱敏'), 'PDF scan should survive OCR taking longer than three seconds');

  for (const threadId of ['hidden', 'slow-lookup', 'unresolved-project']) {
    const image = { type: 'localImage', path: 'original.png' };
    const request = { method: 'turn/start', params: { threadId, clientUserMessageId: threadId, input: [
      { type: 'file', path: 'synthetic.pdf' },
      { type: 'text', text: 'synthetic private text', text_elements: [] },
      image,
    ] } };
    // Mirror the host's original-frame fallback for an overrun.
    let hostTimer;
    const responses = await Promise.race([
      (async () => {
        const start = await rpc(request, async item => item);
        const steer = await rpc({ ...request, method: 'turn/steer' }, async item => item);
        return [start, steer];
      })(),
      new Promise(resolve => { hostTimer = setTimeout(() => resolve(null), 5000); }),
    ]).finally(() => clearTimeout(hostTimer));
    assert(responses, `${threadId}: the host would send the original frame`);
    for (const response of responses) {
      assert.match(JSON.stringify(response), /隐藏未检查内容/, `${threadId}: use hide when set or unresolved`);
      assert.doesNotMatch(JSON.stringify(response), /synthetic\.pdf|synthetic private text/);
      assert.deepEqual(response.params.input[0], image);
      assert.equal(response.params.input.length, 2);
    }
  }

  const text = await rpc({ method: 'turn/start', params: {
    cwd: process.cwd(), input: [{ type: 'text', text: 'synthetic text', text_elements: [] }],
  } }, async request => request);
  assert(JSON.stringify(text).includes('可能未脱敏'), 'plain-text fallback should retain its short timeout');
  assert(notifications.length > 0);
  console.log('PASS short PDF scan budget, first-request project hide before host timeout, unchanged image, plain-text send warning');
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
