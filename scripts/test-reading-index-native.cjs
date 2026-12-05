const {app,BrowserWindow,dialog}=require('electron');
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'shuding-reading-index-'));
app.setPath('userData',temporary);app.commandLine.appendSwitch('no-sandbox');app.commandLine.appendSwitch('disable-gpu');app.commandLine.appendSwitch('disable-dev-shm-usage');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(read,label){const end=Date.now()+18000;while(Date.now()<end){if(await read())return;await wait(70);}throw Error('Timed out: '+label);}
function pdf(){
 const objects=['<< /Type /Catalog /Pages 2 0 R >>',null,'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],kids=[];
 for(let index=0;index<3;index++){
  const page=objects.length+1,stream=page+1;kids.push(page+' 0 R');
  const body='BT /F1 18 Tf 45 700 Td ('+['Original reading position and useful context.','A definition: bisection repeatedly halves an interval.','Another definition for a later navigation.'][index]+') Tj ET';
  objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents '+stream+' 0 R >>','<< /Length '+Buffer.byteLength(body)+' >>\nstream\n'+body+'\nendstream');
 }
 objects[1]='<< /Type /Pages /Count 3 /Kids ['+kids.join(' ')+'] >>';
 let data='%PDF-1.4\n';const offsets=[0];
 objects.forEach((object,index)=>{offsets.push(Buffer.byteLength(data));data+=(index+1)+' 0 obj\n'+object+'\nendobj\n';});
 const xref=Buffer.byteLength(data);return data+'xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.slice(1).map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';
}
(async()=>{
 let code=0;
 try{
  fs.writeFileSync(path.join(temporary,'Navigation.pdf'),pdf());dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path.join(temporary,'Navigation.pdf')]});
  await import(pathToFileURL(path.resolve('out/main/index.js')));await app.whenReady();
  await until(()=>BrowserWindow.getAllWindows().some(window=>window.isVisible()),'workbench');
  const window=BrowserWindow.getAllWindows().find(window=>window.isVisible());window.setContentSize(1360,960);
  const evaluate=source=>window.webContents.executeJavaScript(source,true);
  const ready=source=>until(()=>evaluate(source).catch(()=>false),source);
  const click=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+').click()');
  await ready('!!document.querySelector(".library-open-button")');await click('.library-open-button');
  await ready('!!document.querySelector(".page-frame[data-rendered=true]")');
  const book=(await evaluate('window.shuding.listRecentDocuments()'))[0].fingerprint;
  await click('.topbar [aria-label="问 AI"]');await ready('!!document.querySelector(".ai-view-tabs")');
  const conversation=await evaluate('window.shuding.openConversation({kind:"document",documentFingerprint:'+JSON.stringify(book)+'})');
  await click('.drawer-close');await wait(350);
  await evaluate('(()=>{const root=document.querySelector(".page-surface"),frame=root.querySelector(".page-frame");root.scrollTop=frame.offsetTop+frame.offsetHeight*.24;})()');
  await wait(700);
  const origin=await evaluate('window.shuding.getReadingState('+JSON.stringify(book)+')');
  assert.equal(origin.currentPage,1);assert.ok(origin.pageOffset>.15);
  const {createTsLoader}=require('./helpers/load-typescript.cjs'),load=createTsLoader();
  const {ReadingIndexService}=load(path.resolve('src/features/reading-index/service.ts'));
  const {readingIndexRepository:repository}=load(path.resolve('src/db/repositories/reading-index.ts'));
  const service=new ReadingIndexService(repository);
  const destination={documentFingerprint:book,scale:origin.scale,currentPage:2,scrollTop:0,pageOffset:0,pageCount:3,location:{kind:'pdf',pageIndex:1,pageOffset:0}};
  const send=result=>{window.webContents.send('reader:indexes-changed',book);window.webContents.send('conversation:event',{type:'reading_navigation',conversationId:conversation.conversationId,result});};
  const offset=()=>evaluate('(()=>{const root=document.querySelector(".page-surface"),frame=root.querySelector(".page-frame[data-page-index=\\"0\\"]");return (root.getBoundingClientRect().top-frame.getBoundingClientRect().top)/frame.offsetHeight;})()');
  send(service.execute({action:'navigate',origin,target:destination,title:'Bisection definition',quote:'A definition: bisection repeatedly halves an interval.'}));
  await ready('document.querySelector(".reading-navigation-notice")?.dataset.action==="navigate"');
  await ready('document.querySelector("input[aria-label=当前页码]").value==="2"');
  assert.equal((await evaluate('window.shuding.listReadingIndexes('+JSON.stringify(book)+')')).length,1);
  await click('.reading-navigation-notice button');
  await until(async()=>Math.abs((await offset())-origin.pageOffset)<.015,'return to exact original offset without AI');
  send(service.execute({action:'index',origin,target:destination,title:'Bisection definition',quote:'A definition: bisection repeatedly halves an interval.'}));
  await ready('document.querySelector(".reading-navigation-notice")?.dataset.action==="index"');
  assert.ok(Math.abs((await offset())-origin.pageOffset)<.015,'index-only never moves the viewport');
  assert.equal(repository.list(book).length,2,'origin is reused, destination is added');
  send(service.execute({action:'index-and-navigate',origin,target:destination,title:'Bisection definition',quote:'A definition: bisection repeatedly halves an interval.'}));
  await ready('document.querySelector(".reading-navigation-notice")?.dataset.action==="index-and-navigate"');
  await ready('document.querySelector("input[aria-label=当前页码]").value==="2"');
  assert.equal(repository.list(book).length,2,'repeated requests do not duplicate indexes');
  const db=load(path.resolve('src/db/connection.ts')).getDb();
  db.exec("create trigger reject_index_pair before insert on readingIndexes when new.title='Failure test' begin select raise(abort,'simulated index failure'); end");
  assert.throws(()=>service.execute({action:'index',origin:{...origin,pageOffset:.55,location:{kind:'pdf',pageIndex:0,pageOffset:.55}},target:destination,title:'Failure test'}),/simulated index failure/);
  assert.equal(repository.list(book).length,2,'failure of either entry rolls back the entire pair');
  db.exec('drop trigger reject_index_pair');
  await click('.topbar [aria-label="阅读索引"]');await ready('document.querySelectorAll(".reading-index-item").length===2');
  await click('.reading-index-item[data-index-kind=return] .reading-index-open');
  await until(async()=>Math.abs((await offset())-origin.pageOffset)<.015,'return using the standalone index panel');
  fs.writeFileSync('/tmp/shuding-reading-index.png',(await window.webContents.capturePage()).toPNG());
  await click('.drawer-close');window.webContents.reload();
  await ready('!!document.querySelector(".library-open-button")');await click('.library-open-button');await ready('!!document.querySelector(".page-frame[data-rendered=true]")');
  await click('.topbar [aria-label="阅读索引"]');await ready('document.querySelectorAll(".reading-index-item").length===2');
  const isolated=createTsLoader()(path.resolve('src/db/repositories/reading-index.ts')).readingIndexRepository;
  assert.equal(isolated.list(book).length,2,'indexes survive a new database connection');
  const first=repository.list(book)[0];await evaluate('window.shuding.removeReadingIndex("other",'+JSON.stringify(first.id)+')');assert.equal(repository.list(book).length,2,'delete is scoped by book');
  await click('.reading-index-item[data-index-kind=reference] .reading-index-delete');await ready('document.querySelectorAll(".reading-index-item").length===1');
  window.setContentSize(680,800);await wait(250);
  assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true);
  fs.writeFileSync('/tmp/shuding-reading-index-narrow.png',(await window.webContents.capturePage()).toPNG());
  const disk=new (require('better-sqlite3'))(path.join(temporary,'shuding.sqlite3'),{readonly:true});
  assert.equal(disk.prepare('select count(*) as n from anchors').get().n,0);assert.equal(disk.prepare('select count(*) as n from notes').get().n,0);
  assert.equal(disk.prepare('select count(*) as n from conversations where messagesJson<>'+String.fromCharCode(39)+'[]'+String.fromCharCode(39)).get().n,0,'index clicking sends no AI message');
  disk.close();
  console.log('Reading index native passed: three operations, exact return offset, independent panel, deduplication, durable storage, scoped removal, no extra AI turn, no highlights and narrow layout.');
 }catch(error){code=1;console.error(error);const window=BrowserWindow.getAllWindows().find(window=>window.isVisible());if(window&&!window.isDestroyed()){fs.writeFileSync('/tmp/shuding-reading-index-failure.png',(await window.webContents.capturePage()).toPNG());console.error(await window.webContents.executeJavaScript('({page:document.querySelector("input[aria-label=当前页码]")?.value,notices:[...document.querySelectorAll(".reading-navigation-notice")].map(n=>n.textContent),scroll:document.querySelector(".page-surface")?.scrollTop})'));}}
 finally{app.once('will-quit',event=>{event.preventDefault();fs.rmSync(temporary,{recursive:true,force:true});app.exit(code);});app.quit();}
})();
