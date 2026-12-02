import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const directory = fs.mkdtempSync(path.resolve('work/desktop-wire-'));
const portFile = path.join(directory, 'port');
const requestLog = path.join(directory, 'requests.jsonl');
const imagePath = path.join(directory, 'synthetic image.png');
const mediaPython = process.env.CLOAKROOM_PYTHON || path.join(process.env.LOCALAPPDATA, 'CloakroomWindows/venv/Scripts/python.exe');
execFileSync(mediaPython, ['-c', `
import sys
from PIL import Image, ImageDraw, ImageFont
im = Image.new('RGB', (1100, 160), 'white')
ImageDraw.Draw(im).text((25, 45), 'Contact desktop-image@quillmere.net', fill='black', font=ImageFont.truetype('C:/Windows/Fonts/arial.ttf', 42))
im.save(sys.argv[1])
`, imagePath], { windowsHide: true });
const server = spawn(path.resolve('.venv/Scripts/python.exe'), [
  'tests/e2e_mock_model.py', '--port-file', portFile, '--log', requestLog, '--prompt-only',
], { windowsHide: true, stdio: 'ignore' });
let ws;
try {
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await delay(100);
  assert(fs.existsSync(portFile), 'fixture startup failed'); // pragma: allowlist secret
  const port = fs.readFileSync(portFile, 'utf8').trim();
  const targets = await (await fetch('http://127.0.0.1:9229/json/list')).json();
  const target = targets.find(item => item.url === 'app://-/index.html');
  assert(target, 'renderer unavailable');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const secret = 'fixture' + crypto.randomUUID().replaceAll('-', ''); // pragma: allowlist secret
  const text = 'Preserve this ordinary sentence. API_KEY=' + secret;
  const imageText = 'Summarize this image. API_KEY=' + secret;
  const expression = `(async () => {
    const state = await window.__codexSessionDeleteBridge('/extensions/backend/call', {
      key: 'user:cloakroom-windows-bridge', method: 'status', params: {} });
    const status = state.result;
    if (state.status !== 'ok' || !status?.ready || !status.protections?.enabled || status.hookCount !== 4) {
      throw new Error('Enable the worker and four native hooks before desktop verification.');
    }
    const options = {
      modelProvider: 'cloakroom_fixture', model: 'gpt-local-test', cwd: ${JSON.stringify(directory)}, ephemeral: true, // pragma: allowlist secret
      config: { 'model_providers.cloakroom_fixture': { name: 'Local fixture', // pragma: allowlist secret
        base_url: 'http://127.0.0.1:${port}/v1', wire_api: 'responses', requires_openai_auth: false, supports_websockets: false },
        'features.plugins': false, 'plugins._default.enabled': false }
    };
    const result = await window.__codexPlusSessionsCall('create', { options });
    const turn = await window.__codexPlusSessionsCall('startTurn', { id: result.thread.id,
      input: [{ type: 'text', text: ${JSON.stringify(text)}, text_elements: [] }] });
    const imageThread = await window.__codexPlusSessionsCall('create', { options });
    const imageTurn = await window.__codexPlusSessionsCall('startTurn', { id: imageThread.thread.id,
      input: [{ type: 'text', text: ${JSON.stringify(imageText)}, text_elements: [] },
        { type: 'localImage', path: ${JSON.stringify(imagePath)} }] });
    return { threadCreated: Boolean(result.thread.id), turnStarted: Boolean(turn?.id),
      imageTurnStarted: Boolean(imageTurn?.id), provider: result.thread.modelProvider,
      protectionEnabled: status.protections.enabled, nativeHooks: status.hookCount };
  })()`;
  const started = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('desktop request timed out')), 35000);
    ws.onmessage = ({data}) => {
      const reply = JSON.parse(data);
      if (reply.id !== 1) return;
      clearTimeout(timer);
      if (reply.result?.exceptionDetails) reject(new Error(JSON.stringify(reply.result.exceptionDetails)));
      else resolve(reply.result?.result?.value);
    };
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
  });
  for (let i = 0; i < 200; i++) {
    if (fs.existsSync(requestLog) && fs.readFileSync(requestLog, 'utf8').trim().split('\n').length >= 2) break;
    await delay(100);
  }
  assert(fs.existsSync(requestLog), 'desktop never contacted the local fixture'); // pragma: allowlist secret
  const requests = fs.readFileSync(requestLog, 'utf8');
  const requestBodies = requests.trim().split('\n').map(line => JSON.parse(line));
  const inputImage = requestBodies.flatMap(body => body.input)
    .filter(item => item?.role === 'user')
    .flatMap(item => item.content)
    .find(part => part?.type === 'input_image');
  const inlineImage = typeof inputImage?.image_url === 'string'
    && /^data:image\/[\w.+-]+;base64,([A-Za-z0-9+/=]+)$/.exec(inputImage.image_url);
  const imageBytes = inlineImage && Buffer.from(inlineImage[1], 'base64');
  const imageBytesPreserved = Boolean(imageBytes && imageBytes.equals(fs.readFileSync(imagePath)));
  const result = { ...started, requests: requests.trim().split('\n').length,
    rawSecretAbsent: !requests.includes(secret),
    signedSecret: requestBodies.every(body => /PII_SECRET_\d+_[a-z2-7]{6}/.test(JSON.stringify(body))),
    ordinaryTextPreserved: requests.includes('Preserve this ordinary sentence.') && requests.includes('Summarize this image.'),
    imageBytesPreserved };
  fs.writeFileSync(path.join(directory, 'result.json'), JSON.stringify(result));
  console.log(JSON.stringify(result));
  assert(result.requests >= 2 && result.rawSecretAbsent && result.signedSecret && result.ordinaryTextPreserved && result.imageBytesPreserved,
    'desktop model-input privacy check failed');
} finally {
  ws?.close();
  server.kill();
}
