// Production main/preload/processing renderer/PDF.js/Tesseract/SQLite integration.
const { app, BrowserWindow, dialog } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(),'shuding-knowledge-native-'));
app.setPath('userData',temporary); process.env.SHUDING_LLAMA_PORT=String(25000+process.pid%20000);
app.commandLine.appendSwitch('no-sandbox');app.commandLine.appendSwitch('disable-gpu');app.commandLine.appendSwitch('disable-dev-shm-usage');
if(process.platform==='linux')app.commandLine.appendSwitch('ozone-platform','x11');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(read,label,milliseconds=30000){const end=Date.now()+milliseconds;while(Date.now()<end){if(await read())return;await wait(100);}throw Error('Timed out: '+label);}
const NL=String.fromCharCode(10);
function makePdf(images,nativeText){
  const objects=[null,null,Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')],kids=[];
  images.forEach((image,index)=>{
    const page=objects.length+1,picture=page+1,content=page+2;kids.push(page+' 0 R');
    objects.push(Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> /XObject << /Im0 '+picture+' 0 R >> >> /Contents '+content+' 0 R >>'));
    objects.push(Buffer.concat([Buffer.from('<< /Type /XObject /Subtype /Image /Width 1200 /Height 1600 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+image.length+' >>'+NL+'stream'+NL),image,Buffer.from(NL+'endstream')]));
    const source='q 600 0 0 800 0 0 cm /Im0 Do Q'+NL+'BT /F1 10 Tf 30 780 Td ('+nativeText[index]+') Tj ET';
    objects.push(Buffer.from('<< /Length '+Buffer.byteLength(source)+' >>'+NL+'stream'+NL+source+NL+'endstream'));
  });
  objects[0]=Buffer.from('<< /Type /Catalog /Pages 2 0 R >>');objects[1]=Buffer.from('<< /Type /Pages /Kids ['+kids.join(' ')+'] /Count '+kids.length+' >>');
  const output=[Buffer.from('%PDF-1.4'+NL)],offsets=[0];let position=output[0].length;
  objects.forEach((object,index)=>{offsets.push(position);const value=Buffer.concat([Buffer.from((index+1)+' 0 obj'+NL),object,Buffer.from(NL+'endobj'+NL)]);output.push(value);position+=value.length;});
  output.push(Buffer.from('xref'+NL+'0 '+(objects.length+1)+NL+'0000000000 65535 f '+NL+offsets.slice(1).map(offset=>String(offset).padStart(10,'0')+' 00000 n '+NL).join('')+'trailer'+NL+'<< /Size '+(objects.length+1)+' /Root 1 0 R >>'+NL+'startxref'+NL+position+NL+'%%EOF'));return Buffer.concat(output);
}
(async()=>{
  let code=0;
  try{
    await import(pathToFileURL(path.resolve('out/main/index.js')));
    await app.whenReady();
    const drawing=new BrowserWindow({show:false,webPreferences:{sandbox:true}});await drawing.loadURL('about:blank');
    const images=[];
    for(const lines of [['Numerical Analysis','A local knowledge fixture.'],['Chapter 1','Bisection method','Input interval a and b.','The stopping condition bounds the error.','二分法用于求解非线性方程。'],['Chapter 2','Haskell recursion','Recursive functions process a list.','A function has a type signature.']]){
      const draw=function(lines){const canvas=document.createElement('canvas');canvas.width=1200;canvas.height=1600;const c=canvas.getContext('2d');c.fillStyle='#fff';c.fillRect(0,0,1200,1600);c.fillStyle='#111';c.font='48px DejaVu Sans';lines.forEach((line,index)=>{if(index===4)c.font='48px Noto Sans CJK SC';c.fillText(line,65,180+index*110);});return canvas.toDataURL('image/jpeg',.96).split(',')[1];};
      images.push(Buffer.from(await drawing.webContents.executeJavaScript('('+draw.toString()+')('+JSON.stringify(lines)+')'),'base64'));
    }
    drawing.destroy(); console.log('Knowledge fixture images generated.');
    const fixture=path.join(temporary,'Scanned.pdf'),other=path.join(temporary,'Other.pdf');
    fs.writeFileSync(fixture,makePdf(images,['Native cover text that is deliberately long enough to remain native.','2','3']));
    fs.writeFileSync(other,makePdf(images.slice(0,1),['A different document with usable native text and no OCR dependency.']));
    let selected=fixture;dialog.showOpenDialog=async()=>({canceled:false,filePaths:[selected]});

    await waitFor(()=>BrowserWindow.getAllWindows().some(window=>window.isVisible()),'workbench');
    const window=BrowserWindow.getAllWindows().find(window=>window.isVisible());window.setContentSize(1360,960);window.focus();
    const evaluate=source=>window.webContents.executeJavaScript(source,true).catch(error=>{throw new Error(source.slice(0,180)+': '+error.message);});
    await waitFor(()=>evaluate('!!document.querySelector(".library-open-button")').catch(()=>false),'reader ready');
    await evaluate('document.querySelector(".library-open-button").click()');
    await waitFor(()=>evaluate('!!document.querySelector(".page-frame[data-rendered=true]")'),'rendered PDF');
    const book=(await evaluate('window.shuding.listRecentDocuments()'))[0].fingerprint;
    const quoted=JSON.stringify(book);
    const first=await evaluate('window.shuding.readKnowledgePage({bookId:'+quoted+',pageIndex:0})');assert.equal(first.source,'native');
    await evaluate('window.shuding.setBookIndexConsent({documentFingerprint:'+quoted+',allowed:true})');
    await evaluate('window.shuding.prepareBookKnowledge('+quoted+',false)');
    await waitFor(async()=>(await evaluate('window.shuding.getKnowledgeStatus('+quoted+')')).state==='running','background processing');
    // Switch reading documents while the original book continues in its independent instance.
    selected=other;await evaluate('document.querySelector(".library-open-button").click()');
    await waitFor(()=>evaluate('document.querySelector(".doc-title")?.textContent==="Other"'),'switched reader');
    const pages=await evaluate('window.shuding.readKnowledgeRange({bookId:'+quoted+',startPage:2,endPage:3,characters:16000})');
    assert.equal(pages.document.bookId,book);assert.equal(pages.pages.length,2);assert.match(pages.pages[0].text,/bisection/i);assert.match(pages.pages[1].text,/recursi/i);assert.equal(pages.pages[0].source,'ocr','sparse native page number does not suppress body OCR');
    await waitFor(async()=>{const status=await evaluate('window.shuding.getKnowledgeStatus('+quoted+')');if(status.error)throw Error(status.error);return status.state==='completed';},'full preparation',90000);
    const status=await evaluate('window.shuding.getKnowledgeStatus('+quoted+')');assert.equal(status.prepared,3);assert.equal(status.indexed,3);assert.equal(await evaluate('window.shuding.getBookIndexStatus('+quoted+')'),'ready');
    const hits=await evaluate('window.shuding.searchBook({documentFingerprint:'+quoted+',query:"bisection"})');assert.ok(hits.some(hit=>hit.pageIndex===1));
    assert.equal(await evaluate('document.querySelector(".doc-title").textContent'),'Other','AI reads do not navigate the current reader');
    if(fs.existsSync(path.resolve('resources/llama/bge-m3.gguf'))&&fs.existsSync(path.resolve('resources/llama/llama-server'))){
      await evaluate('window.shuding.prepareBookKnowledge('+quoted+',true)');
      await waitFor(async()=>{const value=await evaluate('window.shuding.getKnowledgeStatus('+quoted+')');return value.state!=='running';},'real semantic preparation',90000);
      const semantic=await evaluate('window.shuding.getKnowledgeStatus('+quoted+')');assert.equal(semantic.semantic.state,'ready',JSON.stringify(semantic.semantic));assert.ok(semantic.semantic.indexed>0);
      const answer=await evaluate('window.shuding.searchKnowledge({documentFingerprint:'+quoted+',query:'+JSON.stringify('区间减半的终止判据')+'})');assert.equal(answer.strategy,'hybrid');assert.equal(answer.results[0].pageIndex,1);
      console.log('Real BGE-M3 semantic indexing and cross-language query passed.');
    }
    const {createTsLoader}=require('./helpers/load-typescript.cjs');const sourceRepository=createTsLoader()(path.resolve('src/db/repositories/knowledge.ts')).knowledgeRepository;
    const chunks=sourceRepository.chunks(book);assert.ok(chunks.length>=3);sourceRepository.putVectors('fixture-profile',chunks,chunks.map(chunk=>chunk.pageIndex===1?[1,0]:[0,1]));
    assert.equal((await sourceRepository.nearest(book,'fixture-profile',[1,0],3))[0].pageIndex,1);
    const before=sourceRepository.vectorCount(book,'fixture-profile');const old=sourceRepository.getPage(book,1);
    const refreshed=await evaluate('window.shuding.readKnowledgePage({bookId:'+quoted+',pageIndex:1,force:true})');assert.notEqual(refreshed.revision,old.revision);assert.ok(sourceRepository.vectorCount(book,'fixture-profile')<before,'new OCR invalidates only affected vectors');
    assert.ok(refreshed.ocr.words.length>10);assert.equal(sourceRepository.getPage(book,1).revision,refreshed.revision);
    const structure=await evaluate('window.shuding.getKnowledgeDocument('+quoted+')');assert.ok(structure.sections.length>=1,'recognized chapter headings become explicitly inferred structure');
    // Reopening uses persisted page results and reconstructs selectable OCR text.
    selected=fixture;await evaluate('document.querySelector(".library-open-button").click()');
    await waitFor(()=>evaluate('document.querySelector(".doc-title")?.textContent==="Scanned"'),'reopened scan');
    await waitFor(()=>evaluate('!!document.querySelector("input[aria-label=当前页码]")'),'reopened reader controls');
    await evaluate('(()=>{const input=document.querySelector("input[aria-label=当前页码]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"2");input.dispatchEvent(new Event("input",{bubbles:true}));})()');
    await wait(100);
    await evaluate('document.querySelector("input[aria-label=当前页码]").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))');
    await waitFor(()=>evaluate('!!document.querySelector(".text-layer[data-ocr=true] span")'),'OCR selection layer');
    await evaluate('document.querySelector(".book-knowledge-status").open=true');await wait(300);
    fs.writeFileSync('/tmp/shuding-knowledge-ready.png',(await window.webContents.capturePage()).toPNG());
    await evaluate('window.shuding.setReaderFocus(true)');
    await waitFor(()=>evaluate('document.querySelector(".shell").classList.contains("focus-mode")'),'native focus');
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".book-knowledge-status")).display'),'none','background preparation does not clutter focus mode');
    await evaluate('window.shuding.setReaderFocus(false)');
    window.setContentSize(720,800);await wait(250);
    assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true,'knowledge row fits a narrow reader');
    fs.writeFileSync('/tmp/shuding-knowledge-narrow.png',(await window.webContents.capturePage()).toPNG());
    const epub=path.join(temporary,'Knowledge.epub');fs.writeFileSync(epub,await require('./helpers/create-epub-fixture.cjs')());selected=epub;
    await evaluate('document.querySelector(".library-open-button").click()');
    await waitFor(()=>evaluate('!!document.querySelector(".epub-container iframe")'),'EPUB reader');
    const epubBook=(await evaluate('window.shuding.listRecentDocuments()'))[0].fingerprint,epubId=JSON.stringify(epubBook);
    const epubContent=await evaluate('window.shuding.readKnowledgeRange({bookId:'+epubId+',startPage:1,endPage:2,characters:16000})');
    assert.equal(epubContent.document.kind,'epub');assert.equal(epubContent.document.pageCount,2);assert.equal(epubContent.pages[0].source,'empty');
    assert.match(epubContent.pages[1].text,/Reading carefully/);assert.ok(epubContent.pages[1].text.includes(NL));assert.equal(epubContent.pages[1].locator,'chapter.xhtml');
    assert.ok((await evaluate('window.shuding.searchKnowledge({documentFingerprint:'+epubId+',query:"Reading carefully"})')).results.some(hit=>hit.pageIndex===1));
    assert.match(await evaluate('document.querySelector(".book-knowledge-status summary small").textContent'),/2.*2.*节/);
    console.log('Knowledge native passed: independent background scan processing, cross-page reads, sparse-native detection, shared corpus, FTS without a vector model, persisted OCR/selection, actual vector storage/ranking, selective invalidation, chapter metadata, EPUB content, focus and narrow layout.');
  }catch(error){code=1;console.error(error);}
  finally{
    // Production before-quit stops workers before their database is removed.
    app.once('will-quit',event=>{event.preventDefault();fs.rmSync(temporary,{recursive:true,force:true});app.exit(code);});
    app.quit();
  }
})();
