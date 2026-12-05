import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const load = require('./helpers/load-typescript.cjs').createTsLoader();
const { validateReadingState } = load(path.resolve('src/shared/reading-position.ts'));
const { createReadingStateWriter } = load(path.resolve('src/main/reader/position.ts'));
const input = (key, scrollTop = 0) => ({ documentFingerprint:key, scale:1.5, currentPage:1, scrollTop });

test('resume bookmarks preserve precise PDF offsets and discard withdrawn statistics', () => {
  const position = {...input('book',123),pageOffset:.35,pageCount:200,location:{kind:'pdf',pageIndex:0,pageOffset:.35}};
  assert.deepEqual(validateReadingState({...position,progress:1,readCount:200,completedAt:'legacy',achievementSeenAt:'legacy'}),position);
});
test('legacy EPUB bookmarks remain usable without whole-book progress metadata', () => {
  const position = {...input('epub'),location:{kind:'epub',spineIndex:3,href:'chapter.xhtml',cfi:'epubcfi(/6/8!/4/2:3)',progression:.3}};
  assert.deepEqual(validateReadingState({...position,location:{...position.location,bookProgression:.8}}),position);
});
test('invalid bookmarks and external EPUB references are rejected', () => {
  for (const patch of [{scrollTop:-1},{scrollTop:NaN},{scale:10},{currentPage:0},{currentPage:11,pageCount:10},{pageOffset:1.1}]) assert.throws(()=>validateReadingState({...input('book'),...patch}));
  for(const href of ['https://example.test/book','//example.test/book']) assert.throws(()=>validateReadingState({...input('epub'),location:{kind:'epub',spineIndex:0,href,progression:0}}));
});
test('rapid switches flush the correct book for each window', () => {
  const saved = new Map();
  const writer = createReadingStateWriter(value=>{saved.set(value.documentFingerprint,value);return value;},()=>{},10000);
  writer.stage(1,input('a',10)); writer.stage(1,input('a',40)); writer.stage(1,input('b',60)); writer.stage(2,input('c',30));
  writer.flush(1); assert.equal(saved.get('a').scrollTop,40); assert.equal(saved.get('b').scrollTop,60); assert.equal(saved.has('c'),false);
  writer.flush(); assert.equal(saved.get('c').scrollTop,30);
});
test('an explicit save supersedes a pending older bookmark', () => {
  const writes=[];
  const writer=createReadingStateWriter(value=>{writes.push(value.scrollTop);return value;},()=>{},10000);
  writer.stage(1,input('book',20)); writer.save(1,input('book',70)); writer.flush(); assert.deepEqual(writes,[70]);
});
test('a failed bookmark save can retry the last pending position', () => {
  let fail=true; const saved=[],errors=[];
  const writer=createReadingStateWriter(value=>{if(fail)throw new Error('disk unavailable');saved.push(value);return value;},(owner,error)=>errors.push([owner,error.message]),10000);
  writer.stage(4,input('book',60));writer.flush();assert.deepEqual(errors,[[4,'disk unavailable']]);assert.equal(saved.length,0);
  fail=false;writer.flush();assert.equal(saved[0].scrollTop,60);
});
