import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import path from 'node:path';
const require=createRequire(import.meta.url),{fixture,load}=require('./helpers/knowledge-fixture.cjs');
const {PriorityTaskQueue}=load(path.resolve('src/platform/tasks/priority-queue.ts'));
const {knowledgeChunks}=load(path.resolve('src/shared/knowledge.ts'));
const schema=()=>({});
const {createKnowledgeTools}=require('./helpers/load-typescript.cjs').createTsLoader({'@earendil-works/pi-ai':{Type:{Object:schema,String:schema,Integer:schema,Optional:schema,Boolean:schema}}})(path.resolve('src/main/knowledge/tools.ts'));
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};}
test('priority queue shares work, promotes foreground requests and isolates consumer cancellation',async()=>{
  const queue=new PriorityTaskQueue(),hold=deferred(),started=deferred(),order=[];
  const first=queue.schedule('first',async()=>{order.push('first');started.resolve();await hold.promise;return 1;});await started.promise;
  const background=queue.schedule('background',async()=>{order.push('background');return 2;},20);
  const controller=new AbortController();const discarded=queue.schedule('urgent',async()=>{order.push('urgent');return 3;},20,controller.signal);
  const shared=queue.schedule('urgent',async()=>{throw Error('must share');},0);controller.abort();await assert.rejects(discarded,/取消/);hold.resolve();
  assert.deepEqual(await Promise.all([first,background,shared]),[1,2,3]);assert.deepEqual(order,['first','urgent','background']);queue.dispose();
});
test('cancelled queued work does not run and the same key can be requested again',async()=>{
  const queue=new PriorityTaskQueue(),hold=deferred(),started=deferred();let calls=0;
  const first=queue.schedule('hold',async()=>{started.resolve();await hold.promise;});await started.promise;
  const controller=new AbortController(),cancelled=queue.schedule('retry',async()=>{calls++;},0,controller.signal);controller.abort();await assert.rejects(cancelled,/取消/);
  const next=queue.schedule('retry',async()=>{calls++;return 9;});hold.resolve();await first;assert.equal(await next,9);assert.equal(calls,1);queue.dispose();
});
test('full book preparation preserves successful pages and retries only missing pages',async()=>{
  const h=fixture({texts:['Native page','OCR page',Error('bad scan')]});try{
    await h.service.prepare('book',false);await h.service.waitForPreparation('book');
    assert.equal(h.service.status('book').state,'error');assert.deepEqual(h.service.status('book').failedPages,[2]);assert.equal(h.service.status('book').prepared,2);
    h.texts[2]='Recovered page';await h.service.prepare('book',false);await h.service.waitForPreparation('book');
    assert.equal(h.service.status('book').state,'completed');assert.equal(h.service.status('book').prepared,3);assert.deepEqual(h.calls,[0,1,2,2]);
  }finally{h.service.dispose();}
});
test('on-demand range reading overtakes background preparation and reuses its page result',async()=>{
  const hold=deferred(),started=deferred();
  const h=fixture({async page(bookId,pageIndex){if(pageIndex===0){started.resolve();await hold.promise;}return{bookId,pageIndex,text:'page '+pageIndex,source:'native'};}});try{
    await h.service.prepare('book',false);await started.promise;const reading=h.service.readRange({bookId:'book',startPage:3});await tick();hold.resolve();
    assert.equal((await reading).pages[0].text,'page 2');await h.service.waitForPreparation('book');assert.deepEqual(h.calls,[0,2,1]);
  }finally{h.service.dispose();}
});
test('pausing preparation does not cancel a foreground consumer of the same page',async()=>{
  const hold=deferred(),started=deferred();const h=fixture({async page(bookId,pageIndex){started.resolve();await hold.promise;return{bookId,pageIndex,text:'shared source',source:'native'};}});try{
    await h.service.prepare('book',false);await started.promise;const foreground=h.service.readPage({bookId:'book',pageIndex:0});await tick();h.service.pause('book');hold.resolve();
    assert.equal((await foreground).text,'shared source');await h.service.waitForPreparation('book');assert.equal(h.service.status('book').state,'paused');assert.equal(h.calls.length,1);
  }finally{h.service.dispose();}
});
test('range cursors and evidence coverage distinguish preparation from complete reading',async()=>{
  const h=fixture({texts:['x'.repeat(1000),'second page']});try{
    await h.service.prepare('book',false);await h.service.waitForPreparation('book');assert.equal(h.service.evidenceCoverage('book',[]).complete,false);
    const a=await h.service.readRange({bookId:'book',startPage:1,characters:256});assert.equal(a.complete,false);assert.equal(a.pages[0].nextOffset,256);
    const b=await h.service.readRange({bookId:'book',startPage:1,offset:256,characters:1000});const c=await h.service.readRange({bookId:'book',startPage:2});
    assert.equal(h.service.evidenceCoverage('book',[...a.pages,...b.pages,...c.pages]).complete,true);
    await assert.rejects(h.service.readRange({bookId:'book',startPage:1,endPage:2,offset:20}),/游标/);
    h.texts[0]='new revision';await h.service.readPage({bookId:'book',pageIndex:0,force:true});assert.equal(h.service.evidenceCoverage('book',[...a.pages,...b.pages,...c.pages]).complete,false);
  }finally{h.service.dispose();}
});
test('semantic preparation actually embeds stored chunks and query vectors, then fuses candidates',async()=>{
  const embedded=[];const h=fixture({texts:['收敛判据与停止条件','函数递归'],embeddings:{async start(){return'fixture-model';},async embed(texts){embedded.push(...texts);return texts.map(text=>text.includes('递归')?[0,1]:[1,0]);}}});try{
    await h.service.prepare('book');await h.service.waitForPreparation('book');assert.equal(h.service.status('book').semantic.state,'ready');
    const result=await h.service.search('book','termination condition');assert.equal(result.strategy,'hybrid');assert.equal(result.results[0].pageIndex,0);assert.ok(embedded.includes('termination condition'));assert.equal(h.repository.vectorCount('book','fixture-model'),2);
    h.texts[0]='changed source';await h.service.readPage({bookId:'book',pageIndex:0,force:true});assert.equal(h.repository.vectorCount('book','fixture-model'),1);
  }finally{h.service.dispose();}
});
test('missing or failed semantic models leave source reading and lexical search usable',async()=>{
  const h=fixture({texts:['二分法停止条件'],embeddings:{async start(){throw Error('model unavailable');},async embed(){throw Error('must not run');}}});try{
    await h.service.prepare('book');await h.service.waitForPreparation('book');const result=await h.service.search('book','二分法');assert.equal(result.strategy,'lexical');assert.equal(result.results.length,1);assert.equal(h.service.status('book').prepared,1);assert.match(h.service.status('book').semantic.error,/model unavailable/);
  }finally{h.service.dispose();}
});
test('a cache-only scan probe cannot mark an unrecognized page as prepared',async()=>{
  const h=fixture({async page(bookId,pageIndex,options){return{bookId,pageIndex,text:options.ocr===false?'':'Recognized',source:options.ocr===false?'empty':'ocr'};}});try{
    assert.equal((await h.service.readPage({bookId:'book',pageIndex:0,ocr:false})).revision,'unprocessed');assert.equal(h.service.status('book').prepared,0);
    assert.equal((await h.service.readPage({bookId:'book',pageIndex:0})).text,'Recognized');assert.equal(h.service.status('book').prepared,1);
  }finally{h.service.dispose();}
});
test('text chunk windows preserve source offsets, boundaries and bounded overlap',()=>{
  const text=('First paragraph. '+String.fromCharCode(10,10)+'Second paragraph. ').repeat(90),chunks=knowledgeChunks(text);assert.ok(chunks.length>2);
  for(const chunk of chunks){assert.equal(text.slice(chunk.start,chunk.end),chunk.text);assert.ok(chunk.text.length<=1000);}assert.equal(chunks[0].start,0);assert.equal(chunks.at(-1).end,text.length);
});
test('chapter planning uses explicit numbers across nested outlines and exposes gaps',async()=>{
  const sections=[
    {id:'part',title:'Part I',level:1,startPage:1,endPage:3},
    {id:'one',title:'Chapter 1 Introduction',level:2,startPage:1,endPage:1},
    {id:'one-section',title:'1.1 Definitions',level:3,startPage:1,endPage:1},
    {id:'three',title:'第三章 收敛',level:2,startPage:2,endPage:3}
  ];
  const h=fixture({sections});
  try{
    const plan=createKnowledgeTools(h.service,'book',{evidence:[]}).find(tool=>tool.name==='plan_book_reading');
    const value=JSON.parse((await plan.execute('scope',{startChapter:1,endChapter:2})).content[0].text);
    assert.equal(value.status,'chapter_boundaries_incomplete');assert.deepEqual(value.missingOrAmbiguousChapters,[2]);assert.deepEqual(value.sections.map(item=>item.id),['one']);
    const third=JSON.parse((await plan.execute('scope',{startChapter:3,endChapter:3})).content[0].text);
    assert.equal(third.status,'scope_established');assert.equal(third.sections[0].id,'three');
  }finally{h.service.dispose();}
});
test('pausing and immediately resuming preparation preserves the queue and cached source',async()=>{
  const started=deferred(),hold=deferred();let first=true;
  const h=fixture({async page(bookId,pageIndex,settings,signal){
    if(first){first=false;started.resolve();await hold.promise;if(signal.aborted)throw Error('cancelled');}
    return{bookId,pageIndex,text:'source '+pageIndex,source:'native'};
  }});
  try{
    await h.service.prepare('book',false);await started.promise;h.service.pause('book');
    const resumed=h.service.prepare('book',false);hold.resolve();await resumed;await h.service.waitForPreparation('book');
    assert.equal(h.service.status('book').state,'completed');assert.equal(h.service.status('book').prepared,3);
  }finally{h.service.dispose();}
});
test('failed semantic service with saved vectors reports unavailable while lexical retrieval survives',async()=>{
  let available=true;
  const h=fixture({texts:['bisection'],embeddings:{async start(){return'fixture-model';},async embed(texts){if(!available)throw Error('server stopped');return texts.map(()=>[1,0]);}}});
  try{
    await h.service.prepare('book');await h.service.waitForPreparation('book');available=false;
    const result=await h.service.search('book','bisection');
    assert.equal(result.strategy,'lexical');assert.equal(result.results.length,1);assert.equal(result.coverage.semantic.state,'unavailable');
    assert.match(result.coverage.semantic.error,/server stopped/);
  }finally{h.service.dispose();}
});
test('disposing between metadata lookup and a cached read cannot write after shutdown',async()=>{
  const h=fixture({texts:['cached']});await h.service.readPage({bookId:'book',pageIndex:0});
  const put=h.repository.putPage;let writes=0;h.repository.putPage=function(page){writes++;return put.call(this,page);};
  const reading=h.service.readPage({bookId:'book',pageIndex:0});h.service.dispose();
  await assert.rejects(reading,/取消/);assert.equal(writes,0);
});
