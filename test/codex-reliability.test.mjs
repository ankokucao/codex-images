import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {createStore} from '../codex/store.mjs';
import {readLimited} from '../codex/network.mjs';
import {validate} from '../codex/validate.mjs';
import {generateImage,recoverImage,imageStatus} from '../codex/mcp-server.mjs';
import {sheetPng} from './fixtures.mjs';
import {installSkill} from '../codex/install-skill.mjs';

const sandbox=mkdtempSync(join(tmpdir(),'dsh-reliability-'));
process.env.DSH_IMAGES_DIR=sandbox;
process.env.DSH_IMAGES_BASE_URL='https://mock.invalid';
process.env.DSH_IMAGES_MODEL='requested-model';
process.env.DSH_IMAGES_API_KEY='offline-test-key';
test.after(()=>rmSync(sandbox,{recursive:true,force:true}));

test('status shows actual loaded version and model, never custom header secrets',()=>{
  writeFileSync(join(sandbox,'config.json'),JSON.stringify({headers:{'x-api-key':'custom-secret'}}));
  const status=imageStatus();
  assert.equal(status.version,'0.2.1');
  assert.equal(status.requestedModel,'requested-model');
  assert.equal(status.configured,true);
  assert.ok(!JSON.stringify(status).includes('custom-secret'));
  assert.ok(!JSON.stringify(status).includes('offline-test-key'));
});
test('stream limits cancel chunked bodies and reject oversized declared lengths',async()=>{
  let cancelled=false;
  const stream=new ReadableStream({pull(c){c.enqueue(new Uint8Array(8));},cancel(){cancelled=true;}});
  await assert.rejects(readLimited(new Response(stream),10),/大小限制/);
  assert.equal(cancelled,true);
  await assert.rejects(readLimited(new Response('abc',{headers:{'content-length':'100'}}),10),/大小限制/);
  assert.equal((await readLimited(new Response('abc'),3)).toString(),'abc');
});
test('concurrent process saves preserve every record and do not resurrect deletions',async()=>{
  const dir=join(sandbox,'concurrent');
  const uri=new URL('../codex/store.mjs',import.meta.url).href;
  await Promise.all(Array.from({length:6},(_,index)=>new Promise((resolve,reject)=>{
    const source=`import {createStore} from ${JSON.stringify(uri)}; const s=createStore(${JSON.stringify(dir)}); s.add({id:'item-${index}',createdAt:${index}}); await s.flush();`;
    const child=spawn(process.execPath,['--input-type=module','-e',source]);
    let error='';child.stderr.on('data',chunk=>error+=chunk);
    child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error(error)));
  })));
  assert.equal(createStore(dir).size(),6);
  const a=createStore(dir),b=createStore(dir);a.remove('item-0');await a.flush();
  b.add({id:'later'});await b.flush();
  assert.equal(createStore(dir).get('item-0'),undefined);
});
test('corrupt gallery is preserved instead of silently replaced',()=>{
  const dir=join(sandbox,'concurrent');writeFileSync(join(dir,'index.json'),'{broken');
  assert.throws(()=>createStore(dir),/索引读取失败/);
  assert.equal(readFileSync(join(dir,'index.json'),'utf8'),'{broken');
});
test('schema rejects invalid parameter types and ranges',()=>{
  const schema={type:'object',properties:{n:{type:'integer',minimum:1,maximum:4}},required:['n'],additionalProperties:false};
  for(const value of [null,[],{}, {n:'2'},{n:9},{n:2,extra:true}]) assert.throws(()=>validate(value,schema));
  validate({n:2},schema);
});
test('dry run previews both routes without contacting provider',async()=>{
  const original=globalThis.fetch;globalThis.fetch=()=>{throw Error('unexpected network');};
  try {
    const file=join(sandbox,'input.png');writeFileSync(file,await sheetPng(1,1));
    assert.equal((await generateImage({prompt:'cat',dryRun:true})).route,'/v1/images/generations');
    assert.equal((await generateImage({prompt:'cat',images:[file],dryRun:true})).route,'/v1/images/edits');
  } finally {globalThis.fetch=original;}
});
test('partial results retain successes and recovery never repeats a generation',async()=>{
  const original=globalThis.fetch,png=await sheetPng(1,1);let posts=0,downloadWorks=false;
  globalThis.fetch=async(url,options)=>{
    if(options.method==='POST') {posts++;return Response.json({model:'reported-model',data:[{url:'https://mock.invalid/fail'},{b64_json:png.toString('base64')}]},{headers:{'x-request-id':'request-123'}});}
    return downloadWorks?new Response(png):new Response('',{status:503});
  };
  try {
    const result=await generateImage({prompt:'cat',n:2});
    assert.equal(result.partial,true);assert.equal(result.images.length,1);
    assert.equal(result.responseModel,'reported-model');assert.equal(result.requestId,'request-123');
    assert.ok(existsSync(result.images[0].path));downloadWorks=true;
    const recovered=await recoverImage({recoveryId:result.recoveryId});
    assert.equal(recovered.images.length,2);assert.equal(recovered.partial,false);assert.equal(posts,1);
    assert.deepEqual((await recoverImage({recoveryId:result.recoveryId})).images,recovered.images);
  } finally {globalThis.fetch=original;}
});
test('pre-cancelled generation sends no provider request',async()=>{
  const original=globalThis.fetch;globalThis.fetch=()=>{throw Error('unexpected network');};
  try {const controller=new AbortController();controller.abort();await assert.rejects(generateImage({prompt:'cat'},controller.signal),{name:'AbortError'});}
  finally {globalThis.fetch=original;}
});

test('skill installation is repeatable and stores only a local server path',()=>{
  const home=join(sandbox,'skill-home');
  const result=installSkill(home);
  assert.equal(result.installed,true);
  const manifest=JSON.parse(readFileSync(join(result.skillPath,'local-server.json'),'utf8'));
  assert.deepEqual(Object.keys(manifest).sort(),['managedBy','serverPath']);
  assert.ok(existsSync(manifest.serverPath));
  const body=readFileSync(join(result.skillPath,'SKILL.md'),'utf8');
  assert.match(body,/name: codex-images/);
  assert.match(body,/Do not request an API URL/);
  writeFileSync(join(result.skillPath,'keep.txt'),'keep');
  installSkill(home);
  assert.equal(readFileSync(join(result.skillPath,'keep.txt'),'utf8'),'keep');
});
test('skill installer preserves an existing unmanaged skill',()=>{
  const home=join(sandbox,'unmanaged-home');
  const path=join(home,'skills','codex-images');
  mkdirSync(path,{recursive:true});writeFileSync(join(path,'SKILL.md'),'custom');
  assert.throws(()=>installSkill(home),/not managed/);
  assert.equal(readFileSync(join(path,'SKILL.md'),'utf8'),'custom');
});
