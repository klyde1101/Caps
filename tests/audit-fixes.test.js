import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {createQueueTranscriber} from '../src/queue-transcriber.js';
import {modelCompatibility} from '../src/model-catalog.js';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPreviewStore} from '../src/desktop/preview-store.js';
import {runWhisperxProcess} from '../src/whisperx-runner.js';
import {ERROR_CODES} from '../src/errors.js';

test('Automatic retries a VRAM failure on CPU once and replays prior transcripts exactly once', async()=>{
 const created=[];
 const queue=await createQueueTranscriber({createWorker:async({device})=>{
  created.push(device); const items=[];
  return {async transcribe(request,index){if(device==='auto' && index===1)throw Error('CUDA out of memory');items.push({fileIndex:index,srt:'aligned'});},async align(){return items;},async release(){},async close(){}};
 }});
 try{for(let i=0;i<3;i++)await queue.transcribe({inputPath:i+'.wav',device:'cuda',processingPolicy:'auto'},i);
 assert.deepEqual(created,['auto','cpu']);assert.deepEqual((await queue.align()).map(x=>x.fileIndex),[0,1,2]);}finally{await queue.close();}
});
test('explicit CUDA never retries on CPU',async()=>{
 const devices=[];const queue=await createQueueTranscriber({createWorker:async({device})=>{devices.push(device);return{async transcribe(){throw Error('CUDA out of memory');},async close(){}};}});
 try{await assert.rejects(queue.transcribe({device:'cuda'},0),/out of memory/);assert.deepEqual(devices,['cuda']);}finally{await queue.close();}
});
test('Automatic uses CPU when free VRAM is insufficient; GPU readiness does not invent a RAM/VRAM warning',()=>{
 const d={memory:{totalBytes:16*1024**3},runtimes:{cpu:{available:true},cuda:{available:true}},cuda:{devices:[{index:0,totalMemoryBytes:8*1024**3,freeMemoryBytes:1024**3}]}};
 assert.equal(modelCompatibility('large-v3-turbo',d).device,'cpu');d.memory.totalBytes=6*1024**3;d.cuda.devices[0].freeMemoryBytes=8*1024**3;
 assert.equal(modelCompatibility('large-v3-turbo',d,{device:'cuda'}).supported,true);
});
test('caption saves reject an external edit that occurs after the first read',async()=>{
 const root=await mkdtemp(join(tmpdir(),'caps-save-race-'));const outputPath=join(root,'out.srt');const original='1\n00:00:00,000 --> 00:00:01,000\nOriginal\n';let reads=0;
 try{await writeFile(outputPath,original);const store=createPreviewStore({readFile:async(p,e)=>{const content=await readFile(p,e);if(++reads===1)await writeFile(p,original.replace('Original','External'));return content;}});
 const {previewToken}=store.register({outputPath});await assert.rejects(store.save({previewToken,original,changes:[{index:1,text:'Local'}]}),{code:'OUTPUT_CONFLICT'});assert.match(await readFile(outputPath,'utf8'),/External/);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('CUDA-to-CPU fallback reuses one default-computeType CPU worker across explicit computeType requests',async()=>{
 const created=[];
 const queue=await createQueueTranscriber({createWorker:async({device,computeType})=>{
  created.push({device,computeType}); const items=[];
  return {async transcribe(_request,index){if(device==='auto' && index===1)throw Error('CUDA out of memory');items.push({fileIndex:index,srt:'aligned'});},async align(){return items;},async release(){},async close(){}};
 }});
 try{
  await queue.transcribe({inputPath:'0.wav',device:'cuda',processingPolicy:'auto',computeType:'float16'},0);
  await queue.transcribe({inputPath:'1.wav',device:'cuda',processingPolicy:'auto',computeType:'float16'},1);
  await queue.transcribe({inputPath:'2.wav',device:'cuda',processingPolicy:'auto',computeType:'default'},2);
  await queue.transcribe({inputPath:'3.wav',device:'cuda',processingPolicy:'auto',computeType:'float16'},3);
  assert.deepEqual(created,[{device:'auto',computeType:'float16'},{device:'cpu',computeType:'default'}]);
  assert.deepEqual((await queue.align()).map(x=>x.fileIndex),[0,1,2,3]);
 }finally{await queue.close();}
});

test('previewStore lazy-loads SRT timelines and evicts inactive timelines under memory budget', async () => {
  let diskReads = 0;
  const files = {
    'C:\\clips\\a.srt': '1\n00:00:00,000 --> 00:00:01,000\nalpha beta\n',
    'C:\\clips\\b.srt': '1\n00:00:00,000 --> 00:00:01,000\ngamma delta\n'
  };
  const store = createPreviewStore({
    maxMemoryBytes: 1,
    readFile: async (filePath) => {
      diskReads += 1;
      return files[filePath];
    }
  });
  const first = store.register({ outputPath: 'C:\\clips\\a.srt' }, 'C:\\clips\\a.srt');
  assert.equal(diskReads, 0);
  const firstTimeline = await store.karaokeTimeline(first.previewToken);
  assert.equal(diskReads, 1);
  assert.equal(firstTimeline.cues[0].text, 'alpha beta');
  // Active entry remains cached even when budget is 1 byte.
  const firstAgain = store.karaokeTimeline(first.previewToken);
  assert.equal(firstAgain.cues[0].text, 'alpha beta');
  assert.equal(diskReads, 1);

  // Loading a second entry evicts the inactive first entry, which reconstructs on demand.
  const second = store.register({ outputPath: 'C:\\clips\\b.srt' }, 'C:\\clips\\b.srt');
  const secondTimeline = await store.karaokeTimeline(second.previewToken);
  assert.equal(secondTimeline.cues[0].text, 'gamma delta');
  assert.equal(diskReads, 2);

  const reloadedFirst = await store.karaokeTimeline(first.previewToken);
  assert.equal(reloadedFirst.cues[0].text, 'alpha beta');
  assert.equal(diskReads, 3);
});

test('previewStore preserves aligned word timings after eviction and an edit to an evicted result', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'caps-preview-alignment-'));
  const firstOutput = join(root, 'first.srt');
  const original = '1\n00:00:00,000 --> 00:00:01,000\nOne two\n';
  const store = createPreviewStore({
    maxMemoryBytes: 1,
    lockedSave: async (path, _previous, next) => writeFile(path, next, 'utf8')
  });
  t.after(async () => {
    try { await store.close(); } finally { await rm(root, { recursive: true, force: true }); }
  });
  await writeFile(firstOutput, original, 'utf8');
  const words = [{ text: 'One', start: 20, end: 200 }, { text: 'two', start: 450, end: 970 }];
  const cues = [{ start: 0, end: 1000, text: 'One two', words }];
  const first = store.register({ outputPath: firstOutput, cues }, join(root, 'first.mp4'));
  const second = store.register({ outputPath: join(root, 'second.srt'), cues }, join(root, 'second.mp4'));

  const reopened = store.karaokeTimeline(first.previewToken);
  assert.deepEqual((await reopened).cues[0].words, words);
  assert.ok(reopened instanceof Promise, 'the inactive timeline was evicted');

  await store.karaokeTimeline(second.previewToken);
  await store.save({ previewToken: first.previewToken, original, changes: [{ index: 1, text: 'Won two' }] });
  const updated = await store.karaokeTimeline(first.previewToken);
  assert.equal(updated.cues[0].text, 'Won two');
  assert.deepEqual(updated.cues[0].words, [{ ...words[0], text: 'Won' }, words[1]]);
});

test('runWhisperxProcess cancellation awaits confirmed child close before rejecting CANCELLED', async () => {
  const controller = new AbortController();
  const child = new EventEmitter();
  child.pid = 4321;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  let rejected = false;
  const running = runWhisperxProcess('whisperx.exe', [], {
    signal: controller.signal,
    spawnProcess: () => child,
    terminate: async () => {},
    exitTimeoutMs: 2000
  });
  running.catch(() => { rejected = true; });

  controller.abort();
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(rejected, false, 'must wait for child close before settling CANCELLED');

  child.emit('close', null);
  await assert.rejects(running, { name: 'AbortError', code: ERROR_CODES.CANCELLED });
});
