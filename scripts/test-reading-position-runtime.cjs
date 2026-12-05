const { app }=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const Database=require('better-sqlite3');
const { createTsLoader }=require('./helpers/load-typescript.cjs');
const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'shuding-reading-position-'));
app.commandLine.appendSwitch('no-sandbox');
let exitCode=0;
try {
  for(const version of [10,11,12]) {
    const directory=path.join(temporary,'v'+version);fs.mkdirSync(directory);app.setPath('userData',directory);
    const old=new Database(path.join(directory,'shuding.sqlite3'));
    old.exec('create table schemaMigrations(version integer primary key,appliedAt text not null);create table readingStates(documentFingerprint text primary key,scale real not null,currentPage integer not null,scrollTop real not null,pageOffset real,updatedAt text not null);');
    // v10–12 also include the v6 keyword index. Keep the historical fixture
    // complete enough to exercise v13's additive content/vector migration.
    old.exec("create table documentChunks(id text primary key,documentFingerprint text not null,pageIndex integer not null,chunkIndex integer not null,text text not null,createdAt text not null,unique(documentFingerprint,pageIndex,chunkIndex));create virtual table documentChunksFts using fts5(text,content='documentChunks',content_rowid='rowid');create table bookIndexes(documentFingerprint text primary key,status text not null,chunkCount integer not null,updatedAt text not null);insert into documentChunks values('legacy-chunk','legacy',6,0,'Preserved searchable source','2026-11-19');insert into documentChunksFts(rowid,text)select rowid,text from documentChunks;");
    if(version>=11) old.exec('alter table readingStates add column locationJson text;alter table readingStates add column progress real;alter table readingStates add column pageCount integer;alter table readingStates add column completedAt text;');
    if(version===12) old.exec('alter table readingStates add column legacyCompletedAt text;alter table readingStates add column achievementSeenAt text;create table readingCatalog(documentFingerprint text primary key,kind text not null,pageCount integer not null,unitCfis text,readCount integer not null default 0);create table readingPages(documentFingerprint text not null,pageIndex integer not null,activeMs real not null,mask integer not null,basis text not null,readAt text,primary key(documentFingerprint,pageIndex));');
    for(let v=1;v<=version;v++)old.prepare('insert into schemaMigrations values(?,?)').run(v,new Date().toISOString());
    old.prepare('insert into readingStates(documentFingerprint,scale,currentPage,scrollTop,pageOffset,updatedAt)values(?,?,?,?,?,?)').run('legacy',1.25,7,3210,.3,new Date().toISOString());
    if(version>=11)old.exec("update readingStates set progress=1,completedAt='2026-11-19T00:00:00Z';");
    if(version===12) {
      old.exec("insert into readingCatalog values('legacy','pdf',12,null,12);insert into readingPages values('legacy',6,20000,4294967295,'text','2026-11-19T00:00:00Z');");
    }
    old.close();
    const store=createTsLoader()(path.resolve('src/db/store.ts'));
    const legacy=store.getReadingState('legacy');assert.equal(legacy.currentPage,7);assert.equal(legacy.scrollTop,3210);assert.equal(legacy.pageOffset,.3);
    for(const key of ['progress','positionProgress','readCount','completedAt','achievementSeenAt'])assert.equal(Object.hasOwn(legacy,key),false);
    const state={documentFingerprint:'book-a',scale:1.5,currentPage:2,scrollTop:1000,pageOffset:.2,pageCount:3,location:{kind:'pdf',pageIndex:1,pageOffset:.2}};
    assert.deepEqual(store.saveReadingState({...state,progress:1,readCount:3,completedAt:'untrusted'}),state);
    store.saveReadingState({...state,documentFingerprint:'book-b',currentPage:1,scrollTop:80,location:{kind:'pdf',pageIndex:0,pageOffset:.2}});
    assert.equal(store.getReadingState('book-a').scrollTop,1000);assert.equal(store.getReadingState('book-b').scrollTop,80);
    const epub={documentFingerprint:'epub',scale:1.25,currentPage:1,scrollTop:0,location:{kind:'epub',spineIndex:1,href:'two.xhtml',cfi:'epubcfi(/6/4!/4/2:0)',progression:.3}};
    store.saveReadingState({...epub,location:{...epub.location,bookProgression:.57}});assert.deepEqual(store.getReadingState('epub').location,epub.location);
    store.upsertRecentDocument({path:'/test/original.pdf',name:'Original.pdf',fingerprint:'book-a',kind:'pdf'});store.upsertRecentDocument({path:'/test/moved.pdf',name:'Moved.pdf',fingerprint:'book-a',kind:'pdf'});
    const recent=store.listRecentDocuments(8).find(row=>row.fingerprint==='book-a');assert.equal(Object.hasOwn(recent,'readingProgress'),false);assert.equal(recent.path,undefined);assert.equal(store.getReadingState('book-a').currentPage,2);
    assert.equal(store.getReadingCoverage,undefined);assert.equal(store.setReadingCompletion,undefined);
    const disk=new Database(path.join(directory,'shuding.sqlite3'),{readonly:true});
    assert.equal(disk.prepare('select max(version) as v from schemaMigrations').get().v,14);
    assert.equal(disk.prepare('select text from documentChunks where id=?').get('legacy-chunk').text,'Preserved searchable source');
    assert.equal(disk.prepare('select sourceRevision from documentChunks where id=?').get('legacy-chunk').sourceRevision,'');
    assert.equal(disk.prepare('select count(*) as n from documentChunksFts where documentChunksFts match ?').get('searchable').n,1);
    assert.equal(disk.prepare('select count(*) as n from documentVectors').get().n,0);
    assert.equal(disk.prepare('select count(*) as n from readingPages').get().n,version===12?1:0,'existing legacy data is preserved; new tracking records are never created');
    if(version===12)assert.equal(disk.prepare('select readCount from readingCatalog where documentFingerprint=?').get('legacy').readCount,12);
    assert.equal(disk.prepare('select scrollTop from readingStates where documentFingerprint=?').get('book-a').scrollTop,1000);disk.close();
  }
  console.log('Reading position storage passed: v10/v11/v12 compatibility, resume-only API, independent PDF/EPUB bookmarks, moved files, no tracking writes and retained legacy data.');
} catch(error) {exitCode=1;console.error(error);} finally {fs.rmSync(temporary,{recursive:true,force:true});app.exit(exitCode);}
