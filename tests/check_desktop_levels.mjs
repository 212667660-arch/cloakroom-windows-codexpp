import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const directory = fs.mkdtempSync(path.resolve('work/desktop-levels-'));
const portFile = path.join(directory, 'port');
const log = path.join(directory, 'requests.jsonl');
const server = spawn(path.resolve('.venv/Scripts/python.exe'), [
  'tests/e2e_mock_model.py', '--port-file', portFile, '--log', log, '--prompt-only',
], { windowsHide: true, stdio: 'ignore' });
let ws;
const value = crypto.randomBytes(24).toString('hex');
const email = 'level-contact@quillmere.net';
const ordinary = '版本已经更新为2.8.0了';
const projects = Object.fromEntries(['highest', 'medium', 'lowest'].map(level => [level, path.join(directory, level)]));
for (const project of Object.values(projects)) fs.mkdirSync(project);
try {
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await delay(100);
  assert(fs.existsSync(portFile));
  const port = fs.readFileSync(portFile, 'utf8').trim();
  const target = (await (await fetch('http://127.0.0.1:9229/json/list')).json()).find(item => item.url === 'app://-/index.html');
  assert(target);
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const text = ordinary + ' ' + email + ' IP=10.20.30.40 domain=server.internal IdentityFile ~/.ssh/id_ed25519 API_KEY=' + value;
  const expression = '(async()=>{' +
    'for(let attempt=0;attempt<30;attempt++){try{await window.__codexPlusSessionsCall("list",{limit:1});break;}catch(e){if(attempt===29)throw e;await new Promise(r=>setTimeout(r,200));}}' +
    'const call=(method,params)=>window.__codexSessionDeleteBridge("/extensions/backend/call",{key:"user:cloakroom-windows-bridge",method,params});' +
    'const projects=' + JSON.stringify(projects) + ';const ids=[];' +
    'for(const [level,cwd] of Object.entries(projects)){' +
      'const saved=await call("savePrivacy",{project:cwd,policy:{level,types:level==="highest"?undefined:level==="medium"?["EMAIL"]:[]}});if(saved.status!=="ok")throw Error("policy save failed");' +
      'const options={cwd,modelProvider:"cloakroom_levels",model:"gpt-local-"+level,config:{"model_providers.cloakroom_levels":{name:"Local levels",base_url:"http://127.0.0.1:' + port + '/v1",wire_api:"responses",requires_openai_auth:false,supports_websockets:false},"features.plugins":false,"plugins._default.enabled":false}};' +
      'const created=await window.__codexPlusSessionsCall("create",{options});' +
      'const turn=await window.__codexPlusSessionsCall("startTurn",{id:created.thread.id,options:{cwd},input:[{type:"text",text:"VERIFY_LEVEL="+level+" "+' + JSON.stringify(text) + ',text_elements:[]}]});ids.push({level,id:created.thread.id,status:turn?.status});' +
    '}return {threads:ids.length,turns:ids};})()';
  let requestId = 0;
  const evaluate = expression => new Promise((resolve, reject) => {
    const id = ++requestId;
    const timer = setTimeout(() => reject(Error('desktop level check timed out')), 50000);
    ws.onmessage = ({ data }) => {
      const reply = JSON.parse(data);
      if (reply.id !== id) return;
      clearTimeout(timer);
      if (reply.error) reject(Error(JSON.stringify(reply.error)));
      else if (reply.result?.exceptionDetails) reject(Error(JSON.stringify(reply.result.exceptionDetails)));
      else resolve(reply.result?.result?.value);
    };
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
  });
  const result = await evaluate(expression);
  fs.writeFileSync(path.join(directory, 'started.json'), JSON.stringify(result));
  for (let i = 0; i < 400; i++) {
    const sent = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
    if (Object.keys(projects).every(level => sent.includes('VERIFY_LEVEL=' + level))) break;
    await delay(100);
  }
  const records = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert(records.every(record => !JSON.stringify(record).includes(value)), 'credential leaked in model request');
  const checks = [];
  for (const level of Object.keys(projects)) {
    const record = records.find(item => JSON.stringify(item.input).includes('VERIFY_LEVEL=' + level));
    assert(record, 'missing model request for ' + level);
    const wire = JSON.stringify((record.body || record).input);
    const check = { level, versionPreserved: wire.includes(ordinary), secretMasked: !wire.includes(value),
      emailMatchesScope: wire.includes(email) === (level === 'lowest'),
      serverMatchesScope: wire.includes('10.20.30.40') === (level !== 'highest') };
    checks.push(check);
    assert(Object.entries(check).filter(([key]) => key !== 'level').every(([, passed]) => passed), JSON.stringify(check));
  }
  const followup = await evaluate('(async()=>{const threads=' + JSON.stringify(result.turns) + ';for(const {level,id} of threads){await window.__codexPlusSessionsCall("startTurn",{id,options:{model:"gpt-local-"+level},input:[{type:"text",text:"VERIFY_FOLLOWUP="+level+" "+' + JSON.stringify(text) + ',text_elements:[]}]});}return true;})()');
  assert(followup);
  for (let i = 0; i < 400; i++) {
    const sent = fs.readFileSync(log, 'utf8');
    if (Object.keys(projects).every(level => sent.includes('VERIFY_FOLLOWUP=' + level))) break;
    await delay(100);
  }
  const followupRecords = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert(followupRecords.every(record => !JSON.stringify(record).includes(value)), 'credential leaked in followup');
  for (const level of Object.keys(projects)) {
    const record = followupRecords.find(item => JSON.stringify(item.input).includes('VERIFY_FOLLOWUP=' + level));
    assert(record, 'missing followup for ' + level);
    const wire = JSON.stringify(record.input);
    assert(wire.includes(ordinary));
    assert.equal(wire.includes(email), level === 'lowest');
    assert.equal(wire.includes('10.20.30.40'), level !== 'highest');
  }
  await evaluate('(async()=>{const projects=' + JSON.stringify(projects) + ';for(const project of Object.values(projects)){await window.__codexSessionDeleteBridge("/extensions/backend/call",{key:"user:cloakroom-windows-bridge",method:"savePrivacy",params:{project,inherit:true}});}return true;})()');
  result.followupProjectScope = true;
  fs.writeFileSync(path.join(directory, 'result.json'), JSON.stringify({ ...result, checks }));
  console.log(JSON.stringify({ ...result, checks }));
} finally {
  ws?.close();
  server.kill();
}
