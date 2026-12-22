import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { PNG_2x3, sheetPng } from './fixtures.mjs';

/**
 * An OpenAI-compatible images endpoint: records the request, answers with one
 * inline PNG whatever it was asked for.
 */
function mockProvider(image = PNG_2x3) {
  const requests = [];
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      requests.push({ url: req.url, contentType: req.headers['content-type'] ?? '', body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ b64_json: image.toString('base64'), revised_prompt: 'a red square' }] }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, requests });
    });
  });
}

/** Spawn the MCP server and speak newline-delimited JSON-RPC to it. */
function mcpClient(env, cwd=process.cwd()) {
  const child = spawn(process.execPath, [join(process.cwd(), 'codex', 'mcp-server.mjs')], {
    env: { ...process.env, ...env },
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  const stderr = [];
  let nextId = 1;
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (line === '') continue;
      const message = JSON.parse(line);
      const entry = pending.get(message.id);
      if (!entry) continue;
      pending.delete(message.id);
      entry.resolve(message);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => stderr.push(chunk));

  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId;
      nextId += 1;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`no answer to ${method} in 12s; stderr: ${stderr.join('')}`));
      }, 12_000);
      pending.set(id, {
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  const close = () =>
    new Promise((resolve) => {
      child.once('exit', resolve);
      child.stdin.end();
    });

  const notify=(method,params)=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',method,params})+'\n');
  return { request, close, stderr, notify };
}

function tempDataDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-images-codex-'));
}

/** No community sources: the recipe test stays offline and quick. */
function localSources(dir) {
  mkdirSync(join(dir, 'recipes'), { recursive: true });
  writeFileSync(join(dir, 'recipes', 'sources.json'), JSON.stringify({ urls: [] }));
}

function configure(dir, port) {
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({ baseURL: `http://127.0.0.1:${port}/v1`, model: 'gpt-image-1', apiKey: 'test-key', size: '1024x1024' }),
  );
}

test('generate_image draws, saves and returns the picture', async () => {
  const dir = tempDataDir();
  const { server, port, requests } = await mockProvider();
  configure(dir, port);
  const client = mcpClient({ DSH_IMAGES_DIR: dir });
  try {
    const initialized = await client.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(initialized.result.serverInfo.name, 'dsh-images');

    const listed = await client.request('tools/list', {});
    const names = listed.result.tools.map((tool) => tool.name);
    assert.deepEqual(names, ['images_status','recover_image','generate_image', 'image_recipes']);

    const called = await client.request('tools/call', {
      name: 'generate_image',
      arguments: { prompt: 'a red square on white', size: '1024x1024' },
    });
    assert.equal(called.result.isError ?? false, false, called.result.content[0].text);
    const content = called.result.content;
    assert.equal(content[0].type, 'text');
    assert.match(content[0].text, /Generated 1 image with gpt-image-1/);

    const image = content.find((part) => part.type === 'image');
    assert.ok(image, 'the result carries the image');
    assert.equal(image.mimeType, 'image/png');
    assert.equal(image.data, PNG_2x3.toString('base64'));

    const saved = /^- (.+?) — id /m.exec(content[0].text);
    assert.ok(saved, 'the text names the saved file');
    assert.ok(existsSync(saved[1]));
    assert.deepEqual(readFileSync(saved[1]), PNG_2x3);

    assert.equal(requests.length, 1);
    assert.match(requests[0].url, /\/v1\/images\/generations$/);
    const body = JSON.parse(requests[0].body);
    assert.equal(body.model, 'gpt-image-1');
    assert.equal(body.prompt, 'a red square on white');
    assert.equal(body.size, '1024x1024');
  } finally {
    await client.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('image_recipes saves a recipe, finds it, and reports the prompt', async () => {
  const dir = tempDataDir();
  localSources(dir);
  const client = mcpClient({ DSH_IMAGES_DIR: dir });
  try {
    await client.request('initialize', { protocolVersion: '2024-11-05', capabilities: {} });

    const saved = await client.request('tools/call', {
      name: 'image_recipes',
      arguments: {
        action: 'save',
        recipe: {
          title: 'A cup on a table',
          category: 'editorial',
          prompt: 'a {{object}} on a wooden table, soft window light',
          slots: [{ name: 'object', label: { en: 'object', zh: '物体' }, default: 'cup' }],
        },
      },
    });
    const stored = JSON.parse(saved.result.content[0].text);
    assert.equal(stored.ok, true);
    assert.match(stored.saved.ref, /^mine:/);
    assert.equal(stored.saved.title, 'A cup on a table');

    const found = await client.request('tools/call', {
      name: 'image_recipes',
      arguments: { action: 'search', query: 'cup table' },
    });
    const listed = JSON.parse(found.result.content[0].text);
    assert.ok(listed.recipes.some((recipe) => recipe.ref === stored.saved.ref));

    const read = await client.request('tools/call', {
      name: 'image_recipes',
      arguments: { action: 'get', ref: stored.saved.ref },
    });
    const recipe = JSON.parse(read.result.content[0].text);
    assert.equal(recipe.recipe.title, 'A cup on a table');
    assert.match(recipe.code, /^dshimg1\./);
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('generate_image with frames turns the sprite sheet into a GIF', async () => {
  const dir = tempDataDir();
  const sheet = await sheetPng(2, 2);
  const { server, port, requests } = await mockProvider(sheet);
  configure(dir, port);
  const client = mcpClient({ DSH_IMAGES_DIR: dir });
  try {
    await client.request('initialize', { protocolVersion: '2024-11-05', capabilities: {} });
    const called = await client.request('tools/call', {
      name: 'generate_image',
      arguments: { prompt: 'a bouncing ball, 4 frames', frames: 4, frameMs: 120 },
    });
    const content = called.result.content;
    assert.equal(called.result.isError ?? false, false, content[0].text);
    assert.match(content[0].text, /animated GIF: 4 frames, 120 ms each/);

    const image = content.find((part) => part.type === 'image');
    assert.equal(image.mimeType, 'image/gif');
    const gif = /^- (.+?\.gif) — id /m.exec(content[0].text);
    assert.ok(gif, 'the GIF was saved');
    assert.equal(readFileSync(gif[1]).subarray(0, 6).toString('latin1'), 'GIF89a');
    const sprite = /sprite sheet at (.+?)$/m.exec(content[0].text);
    assert.ok(sprite && existsSync(sprite[1]), 'the sprite sheet stays on disk');

    const body = JSON.parse(requests[0].body);
    assert.notEqual(body.prompt, 'a bouncing ball, 4 frames');
    assert.match(body.prompt, /frame/i);
  } finally {
    await client.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed call is an MCP tool error, not a crash', async () => {
  const dir = tempDataDir();
  const client = mcpClient({ DSH_IMAGES_DIR: dir });
  try {
    await client.request('initialize', { protocolVersion: '2024-11-05', capabilities: {} });
    const called = await client.request('tools/call', {
      name: 'generate_image',
      arguments: { prompt: 'a red square' },
    });
    assert.equal(called.result.isError, true);
    assert.match(called.result.content[0].text, /not configured \(missing model, baseURL\)/);
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP cancellation bypasses the generation queue',async()=>{
  const dir=tempDataDir();
  let arrived;const arrival=new Promise(resolve=>arrived=resolve);
  const server=createServer((req,res)=>{req.resume();arrived();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  configure(dir,server.address().port);
  const client=mcpClient({DSH_IMAGES_DIR:dir});
  try {
    // First request uses id 1. Cancel only after it has reached the mock provider.
    const response=client.request('tools/call',{name:'generate_image',arguments:{prompt:'cat'}});
    await arrival;client.notify('notifications/cancelled',{requestId:1});
    const result=await response;
    assert.equal(result.result.isError,true);assert.match(result.result.content[0].text,/cancelled/);
    assert.ok((await client.request('ping',{})).result);
  } finally {await client.close();server.closeAllConnections();server.close();rmSync(dir,{recursive:true,force:true});}
});
test('MCP errors and check output redact API keys and custom headers',async()=>{
  const dir=tempDataDir();
  const server=createServer((req,res)=>{req.resume();res.writeHead(401,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:'test-key custom-header-secret'}}));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  configure(dir,server.address().port);
  const config=JSON.parse(readFileSync(join(dir,'config.json'),'utf8'));config.headers={'x-api-key':'custom-header-secret'};
  writeFileSync(join(dir,'config.json'),JSON.stringify(config));
  const client=mcpClient({DSH_IMAGES_DIR:dir});
  try {
    const status=await client.request('tools/call',{name:'images_status',arguments:{}});
    assert.ok(!JSON.stringify(status).includes('custom-header-secret'));
    const result=await client.request('tools/call',{name:'generate_image',arguments:{prompt:'cat'}});
    assert.equal(result.result.isError,true);
    assert.ok(!JSON.stringify(result).includes('test-key'));assert.ok(!JSON.stringify(result).includes('custom-header-secret'));
    assert.match(result.result.content[0].text,/hidden/);
  } finally {await client.close();server.close();rmSync(dir,{recursive:true,force:true});}
});

test('new chats reuse saved configuration from any working directory without credential arguments',async()=>{
  const dir=tempDataDir();
  const {server,port,requests}=await mockProvider();
  configure(dir,port);
  const env={DSH_IMAGES_DIR:dir,DSH_IMAGES_CONFIG:'',DSH_IMAGES_API_KEY:'',OPENAI_API_KEY:'',DSH_IMAGES_BASE_URL:'',DSH_IMAGES_MODEL:''};
  try {
    for(let chat=0;chat<2;chat++) {
      const client=mcpClient(env,chat===0?process.cwd():tmpdir());
      try {
        const initialized=await client.request('initialize',{protocolVersion:'2024-11-05'});
        assert.equal(initialized.result.serverInfo.version,'0.2.1');
        assert.match(initialized.result.instructions,/across new chats and restarts/);
        assert.match(initialized.result.instructions,/do not ask the user for the API URL/);
        const listed=await client.request('tools/list',{});
        const generate=listed.result.tools.find(tool=>tool.name==='generate_image');
        assert.match(generate.description,/loaded automatically/);
        assert.equal(generate.inputSchema.properties.apiKey,undefined);
        const status=JSON.parse((await client.request('tools/call',{name:'images_status',arguments:{}})).result.content[0].text);
        assert.equal(status.configured,true);
        assert.equal(status.configurationScope,'persistent-local');
        assert.match(status.nextAction,/Do not ask/);
        const result=await client.request('tools/call',{name:'generate_image',arguments:{prompt:'kitten'}});
        assert.equal(result.result.isError,false,result.result.content[0].text);
      } finally {await client.close();}
    }
    assert.equal(requests.length,2);
    assert.equal(JSON.parse(requests[1].body).model,'gpt-image-1');
  } finally {server.close();rmSync(dir,{recursive:true,force:true});}
});
