// Production main/preload/renderer integration. Run under Xvfb on headless Linux.
const { app, BrowserWindow, dialog, shell } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'shuding-appearance-'));
const output = process.env.SHUDING_THEME_SCREENSHOTS || '/tmp/shuding-themes'; fs.mkdirSync(output,{recursive:true});
app.setPath('userData', temporary);
app.commandLine.appendSwitch('no-sandbox'); app.commandLine.appendSwitch('disable-gpu');
if(process.platform==='linux') app.commandLine.appendSwitch('ozone-platform','x11');
const reduced = process.argv.includes('--reduced-motion');
if (reduced) app.commandLine.appendSwitch('force-prefers-reduced-motion');
const pdf = (() => {
  const text='BT /F1 18 Tf 40 510 Td (Numerical Analysis) Tj 0 -34 Td (A workspace for careful reading.) Tj ET';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 560] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+Buffer.byteLength(text)+' >>\nstream\n'+text+'\nendstream'];
  let result='%PDF-1.4\n'; const offsets=[0]; objects.forEach((o,i)=>{offsets.push(Buffer.byteLength(result));result+=(i+1)+' 0 obj\n'+o+'\nendobj\n';});
  const xref=Buffer.byteLength(result); return result+'xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';
})();
const pdfPath=path.join(temporary,'Numerical Analysis.pdf'); fs.writeFileSync(pdfPath,pdf);
let selectedPath=pdfPath; const opened=[];
dialog.showOpenDialog=async()=>({canceled:false,filePaths:[selectedPath]});
shell.openPath=async directory=>{opened.push(directory);return '';};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  let code=0;
  try {
    await import(pathToFileURL(path.resolve(__dirname,'../out/main/index.js')));
    await app.whenReady();
    let win;
    for(let n=0;n<100;n++){ win=BrowserWindow.getAllWindows()[0]; if(win)break; await wait(100); }
    assert.ok(win,'production window exists'); win.setContentSize(1360,960);
    const errors=[]; win.webContents.on('console-message',e=>{if(e.level==='error') errors.push(e.message);});
    const evaluate=source=>win.webContents.executeJavaScript(source,true);
    const waitFor=async(source)=>{const end=Date.now()+12000;while(Date.now()<end){try{if(await evaluate(source))return;}catch{} await wait(80);}throw new Error('Timed out: '+source);};
    const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const setValue=(selector,value)=>evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(e instanceof HTMLSelectElement?HTMLSelectElement.prototype:e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(String(value))});e.dispatchEvent(new Event(e instanceof HTMLSelectElement?'change':'input',{bubbles:true}));})()`);
    const capture=async name=>{await wait(250);fs.writeFileSync(path.join(output,(reduced?'reduced-':'')+name+'.png'),(await win.webContents.capturePage()).toPNG());};
    await waitFor(`!!window.shuding && !!document.querySelector('.shell') && document.documentElement.dataset.theme==='paper'`);
    await click('.library-open-button'); await waitFor(`!!document.querySelector('.page-frame[data-rendered="true"]')`);
    await click('.sidebar-settings-button'); await waitFor(`!!document.querySelector('.appearance-panel')`);
    assert.equal(await evaluate(`document.querySelectorAll('.theme-choice').length`),5);
    await capture('01-paper-settings');
    const choose=async id=>{await evaluate(`(()=>{const buttons=[...document.querySelectorAll('.theme-choice')];buttons.find(b=>b.textContent.includes(${JSON.stringify({paper:'纸白',sepia:'暖砂',midnight:'夜航',neon:'荧光',aurora:'极光'}[id])})).click();})()`);await waitFor(`document.documentElement.dataset.theme===${JSON.stringify(id)} && document.querySelector('.appearance-save-status')?.textContent==='已保存'`);};
    for(const id of ['sepia','midnight','neon','aurora']) {
      await choose(id);
      const metrics=await evaluate(`(()=>{const p=document.querySelector('.settings-modal'),s=getComputedStyle(p),r=p.getBoundingClientRect();return {bg:s.backgroundColor,ink:s.color,width:r.width,scroll:document.documentElement.scrollWidth,viewport:innerWidth,mode:document.documentElement.dataset.themeMode};})()`);
      assert.equal(metrics.scroll,metrics.viewport); assert.ok(metrics.width<=620.1); assert.notEqual(metrics.bg,metrics.ink);
      await capture('02-'+id+'-settings');
    }
    const animation=await evaluate(`getComputedStyle(document.documentElement).animationName`);
    assert.equal(animation,reduced?'none':'shuding-spectrum');
    await setValue('input[aria-label="强调色"]','#aaff55');
    await evaluate(`document.querySelector('input[aria-label="强调色"]').dispatchEvent(new Event('blur',{bubbles:true}))`);
    // React's onBlur uses the bubbling focusout event.
    await evaluate(`document.querySelector('input[aria-label="强调色"]').dispatchEvent(new FocusEvent('focusout',{bubbles:true}))`);
    await waitFor(`getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()==='#aaff55' && document.querySelector('.appearance-save-status').textContent==='已保存'`);
    await setValue('input[aria-label="效果强度"]','.8');
    await waitFor(`getComputedStyle(document.documentElement).getPropertyValue('--effect-intensity').trim()==='0.8'`);
    await evaluate(`document.querySelector('.appearance-advanced').open=true`);
    await setValue('textarea[aria-label="自定义 CSS"]','.sidebar-brand { letter-spacing: 2px; }');
    await click('.appearance-css-actions button');
    await waitFor(`getComputedStyle(document.querySelector('.sidebar-brand')).letterSpacing==='2px'`);
    await setValue('textarea[aria-label="自定义 CSS"]','body { background-image:url(https://bad.test/never); }');
    await click('.appearance-css-actions button'); await waitFor(`!!document.querySelector('.appearance-advanced [role="alert"]')`);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.sidebar-brand')).letterSpacing`),'2px');
    await click('.drawer-close[aria-label="关闭设置"]'); await capture('03-aurora-reader');
    assert.equal(await evaluate(`document.querySelector('.reading-progress-footer,.page-read-marker,.reading-map-popover,.reading-achievement')`),null);
    const disk=JSON.parse(fs.readFileSync(path.join(temporary,'appearance.json'),'utf8'));
    assert.equal(disk.themeId,'aurora'); assert.equal(disk.themes.aurora.colors.accent,'#aaff55');
    assert.match(disk.themes.aurora.css,/letter-spacing: 2px/);
    await win.webContents.reload(); await waitFor(`!!document.querySelector('.shell') && document.documentElement.dataset.theme==='aurora'`);
    await click('.sidebar-settings-button'); await waitFor(`!!document.querySelector('.appearance-panel')`);
    win.setContentSize(390,844); await wait(200);
    const geometry=await evaluate(`(()=>{const d=document.querySelector('.settings-modal').getBoundingClientRect();return [...document.querySelectorAll('.theme-choice,.appearance-color,.appearance-row')].map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,limit:d.right};}).filter(r=>r.left<d.left-1||r.right>d.right+1);})()`);
    assert.deepEqual(geometry,[],'appearance controls fit a narrow window'); await capture('05-narrow');
    win.setContentSize(1360,960);
    // Import through the real dialog/IPC contract and exercise all author-defined controls.
    const external=path.join(temporary,'authored');fs.mkdirSync(external);
    const manifest={schemaVersion:1,id:'author-theme',name:'Author theme',mode:'dark',styles:'theme.css',controls:[
      {id:'glow',label:'Author glow',variable:'--author-glow',type:'range',default:12,min:0,max:30,step:1,unit:'px'},
      {id:'tint',label:'Author tint',variable:'--author-tint',type:'color',default:'#bbff99'},
      {id:'case',label:'Author case',variable:'--author-case',type:'select',default:'none',options:[{label:'Normal',value:'none'},{label:'Uppercase',value:'uppercase'}]},
      {id:'decor',label:'Author decor',variable:'--author-decor',type:'toggle',default:false,on:'underline',off:'none'}]};
    fs.writeFileSync(path.join(external,'manifest.json'),JSON.stringify(manifest));
    fs.writeFileSync(path.join(external,'theme.css'),'.sidebar-brand{letter-spacing:3px;filter:drop-shadow(0 0 var(--author-glow) var(--author-tint))}');
    selectedPath=path.join(external,'manifest.json'); await click('.theme-file-actions button:first-child');
    await waitFor(`document.documentElement.dataset.theme==='author-theme' && !!document.querySelector('input[aria-label="Author glow"]')`);
    await setValue('input[aria-label="Author glow"]','23');
    await waitFor(`getComputedStyle(document.documentElement).getPropertyValue('--author-glow').trim()==='23px'`);
    await waitFor(`getComputedStyle(document.querySelector('.sidebar-brand')).filter.includes('23px')`);
    await capture('06-author-controls');
    fs.writeFileSync(path.join(temporary,'themes','author-theme','theme.css'),'.sidebar-brand{letter-spacing:4px}');
    await waitFor(`getComputedStyle(document.querySelector('.sidebar-brand')).letterSpacing==='4px'`);
    fs.writeFileSync(path.join(temporary,'themes','author-theme','theme.css'),'@import "https://bad.test";');
    await waitFor(`!!document.querySelector('.theme-issues')`);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.sidebar-brand')).letterSpacing`),'4px');
    await click('.theme-file-actions button:nth-child(2)');
    await waitFor(`document.documentElement.dataset.theme==='my-theme' && !!document.querySelector('input[aria-label="光晕半径"]')`);
    assert.ok(opened.includes(path.join(temporary,'themes','my-theme')),'creating a theme opens its actual folder');
    await setValue('input[aria-label="光晕半径"]','36');
    await waitFor(`getComputedStyle(document.querySelector('.sidebar-brand')).filter.includes('36px')`);
    await click('.theme-file-actions button:nth-child(3)');
    for(let n=0;n<50&&!opened.includes(path.join(temporary,'themes'));n++) await wait(40);
    assert.ok(opened.includes(path.join(temporary,'themes')));
    // A malformed theme may hide the UI; the native recovery shortcut still works.
    await evaluate(`(async()=>{const s=await window.shuding.getAppearance();s.preferences.themes[s.preferences.themeId]={css:'#root{display:none}'};await window.shuding.saveAppearance(s.preferences);})()`);
    await waitFor(`getComputedStyle(document.querySelector('#root')).display==='none'`);
    win.webContents.sendInputEvent({type:'keyDown',keyCode:'T',modifiers:['control','alt','shift']});
    win.webContents.sendInputEvent({type:'keyUp',keyCode:'T',modifiers:['control','alt','shift']});
    await waitFor(`document.documentElement.dataset.theme==='paper' && getComputedStyle(document.querySelector('#root')).display!=='none'`);
    assert.equal(JSON.parse(fs.readFileSync(path.join(temporary,'appearance.json'),'utf8')).themeId,'paper');
    await setValue('input[aria-label="效果强度"]','.95');
    win.webContents.sendInputEvent({type:'keyDown',keyCode:'T',modifiers:['control','alt','shift']});
    win.webContents.sendInputEvent({type:'keyUp',keyCode:'T',modifiers:['control','alt','shift']});
    await waitFor(`getComputedStyle(document.documentElement).getPropertyValue('--effect-intensity').trim()==='0.5'`);
    await wait(600);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(temporary,'appearance.json'),'utf8')).themes,{},'pending edits cannot overwrite emergency recovery');
    assert.deepEqual(errors,[]);
    console.log('Appearance native UI passed'+(reduced?' (reduced motion)':'')+': five themes, live controls, custom CSS validation, persistence/reload, import, author controls, file watching, invalid-edit retention, narrow layout and native recovery. Screenshots: '+output);
  } catch(error) {code=1;console.error(error);}
  finally {
    for (const window of BrowserWindow.getAllWindows()) {
      const closed = new Promise(resolve => window.once('closed', resolve));
      window.close(); await closed;
    }
    app.exit(code);
  }
})();
