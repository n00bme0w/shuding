import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const load = require('./helpers/load-typescript.cjs').createTsLoader();
const { validateManifest, validatePreferences, compileCss, freshAppearance } = load(path.resolve('src/main/appearance/validate.ts'));
const { createAppearanceService } = load(path.resolve('src/main/appearance/service.ts'));
const { BUILTIN_THEMES, resolveAppearance } = load(path.resolve('src/shared/appearance.ts'));
const manifest = overrides => ({ schemaVersion: 1, id: 'test-theme', name: 'Test', mode: 'dark', ...overrides });
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shuding-themes-'));
  const service = createAppearanceService(root);
  t.after(async () => { service.dispose(); await fs.rm(root, { recursive: true, force: true }); });
  await service.ready;
  return { root, service, async theme(data = manifest(), css = '') {
    const folder = path.join(root, 'themes', data.id); await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, 'manifest.json'), JSON.stringify(data));
    await fs.writeFile(path.join(folder, 'theme.css'), css); return folder;
  } };
}
test('all built-ins resolve readable semantic palettes; custom effects/colors and controls compose', () => {
  for (const theme of BUILTIN_THEMES) {
    const result = resolveAppearance(freshAppearance(), theme);
    assert.equal(Object.keys(result.colors).length, 28);
    assert.notEqual(result.colors.ink, result.colors.panel);
    assert.equal(result.variables['--reader-size'], '18px');
  }
  const p = freshAppearance(); p.themes['test-theme'] = { colors: { accent: '#11ee99' }, controls: { leading: 2 }, effects: { motion: 'off' } };
  const result = resolveAppearance(p, { ...manifest({ controls: [{ id:'leading',type:'range',label:'Leading',variable:'--reader-line-height',min:1.4,max:2.4,step:.1,default:1.8 }] }), source:'local',css:'' });
  assert.equal(result.colors.accent,'#11ee99'); assert.equal(result.variables['--reader-line-height'],'2'); assert.equal(result.effects.motion,'off');
});
test('manifest validation supports modern colors and rejects malformed values and controls', () => {
  const valid = validateManifest(manifest({colors:{accent:'oklch(85% .2 135)'},variables:{'--custom':'linear-gradient(red, blue)'}}));
  assert.equal(valid.colors.accent,'oklch(85% .2 135)');
  for (const patch of [{id:'../escape'}, {id:'paper'}, {schemaVersion:2}, {colors:{unknown:'#fff'}}, {colors:{ink:'red;background:url(https://bad)'}}, {variables:{'--x':'url(https://bad)'}}, {effects:{speed:0}}, {controls:[{id:'a',label:'x',variable:'--x',type:'range',default:2,min:3,max:1,step:1}]}]) assert.throws(()=>validateManifest(manifest(patch)));
  assert.throws(()=>validatePreferences({...freshAppearance(),uiFont:'serif; color: red'}));
});
test('CSS parsing blocks network imports, escaped URLs, indirect images and malformed source', async () => {
  for (const css of ['@import "https://bad";', '@im\\70ort "https://bad";', 'a{background:url(https://bad)}', 'a{--indirect:url(//bad)}', 'a{background:image-set("https://bad" 1x)}', 'a{--src:"https://bad";background:image-set(var(--src) 1x)}', 'a{background:u\\72l(https://bad)}', 'a{color:red; broken ???}', 'a{background:url(file:///etc/passwd)}', '@namespace url(https://bad);']) {
    await assert.rejects(compileCss(css), undefined, css);
  }
  assert.match(await compileCss('@property --a {syntax:"<color>";inherits:true;initial-value:red} @media(prefers-reduced-motion:reduce){a{animation:none}}'), /@property/);
});
test('local asset compilation and imports preserve resources; traversal and symlinks fail closed', async t => {
  const f = await fixture(t);
  const external = path.join(f.root, 'external'); await fs.mkdir(external);
  await fs.writeFile(path.join(external, 'manifest.json'), JSON.stringify(manifest({styles:'theme.css'})));
  await fs.writeFile(path.join(external, 'texture.png'), Buffer.from([137,80,78,71]));
  await fs.writeFile(path.join(external, 'theme.css'), 'body{background-image:url(texture.png)}');
  let result = await f.service.import(path.join(external, 'manifest.json'));
  assert.equal(result.preferences.themeId,'test-theme'); assert.match(result.themes.at(-1).css,/data:image\/png;base64/);
  assert.ok(await fs.stat(path.join(f.service.directory,'test-theme','texture.png')));
  await assert.rejects(f.service.import(path.join(external,'manifest.json')),/已经存在/);
  await assert.rejects(compileCss('a{background:url(../appearance.json)}',external),/越过/);
  await fs.symlink(path.join(f.root,'appearance.json'),path.join(external,'escape.png'));
  await assert.rejects(compileCss('a{background:url(escape.png)}',external),/越过/);
});
test('preferences persist independently per theme; invalid CSS never changes disk or active state', async t => {
  const f = await fixture(t);
  const before = await f.service.get();
  const p = {...before.preferences,themeId:'neon',themes:{neon:{colors:{accent:'#33ff88'}},paper:{colors:{accent:'#224488'}}}};
  await f.service.save(p);
  const saved = JSON.parse(await fs.readFile(path.join(f.root,'appearance.json'),'utf8'));
  assert.equal(saved.themes.neon.colors.accent,'#33ff88');
  const invalid = structuredClone(p); invalid.themes.neon.css='body{background:url(https://bad)}';
  await assert.rejects(f.service.save(invalid));
  assert.deepEqual((await f.service.get()).preferences,saved);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.root,'appearance.json'),'utf8')),saved);
  f.service.dispose();
  const reopened = createAppearanceService(f.root); t.after(()=>reopened.dispose());
  assert.equal((await reopened.ready).preferences.themeId,'neon');
  await reopened.reset(); assert.equal((await reopened.get()).preferences.themeId,'paper');
  await assert.rejects(reopened.save(p,0),/恢复默认/,'a stale queued edit cannot overwrite emergency recovery');
});
test('live reload retains last valid CSS on parse errors, recovers after edits, and removes deleted themes', async t => {
  const f = await fixture(t);
  const folder = await f.theme(manifest({styles:'theme.css'}),'body{--live:1}');
  await f.service.refresh();
  await f.service.save({...freshAppearance(),themeId:'test-theme'});
  await fs.writeFile(path.join(folder,'theme.css'),'body{--live:2}');
  const deadline=Date.now()+5000;
  while (Date.now()<deadline && !(await f.service.get()).themes.at(-1).css.includes('--live:2')) await new Promise(r=>setTimeout(r,50));
  assert.match((await f.service.get()).themes.at(-1).css,/--live:2/);
  await fs.writeFile(path.join(folder,'theme.css'),'@import "https://bad";');
  const bad = await f.service.refresh(); assert.equal(bad.preferences.themeId,'test-theme'); assert.match(bad.themes.at(-1).css,/--live:2/); assert.equal(bad.issues.length,1);
  await fs.writeFile(path.join(folder,'theme.css'),'body{--live:3}'); assert.equal((await f.service.refresh()).issues.length,0);
  await fs.rm(folder,{recursive:true}); assert.equal((await f.service.refresh()).preferences.themeId,'paper');
});
test('external config edits reload, malformed config retains valid preferences, stale controls fall back', async t => {
  const f = await fixture(t);
  await f.theme(manifest({controls:[{id:'gap',label:'Gap',type:'range',variable:'--gap',min:0,max:20,step:1,default:8}]}));
  await f.service.refresh();
  const p = {...freshAppearance(),themeId:'test-theme',themes:{'test-theme':{controls:{gap:99}}}};
  await fs.writeFile(path.join(f.root,'appearance.json'),JSON.stringify(p));
  const result=await f.service.refresh(); assert.equal(result.preferences.themeId,'test-theme'); assert.deepEqual(result.preferences.themes['test-theme'].controls,{});
  await fs.writeFile(path.join(f.root,'appearance.json'),'{invalid');
  const bad=await f.service.refresh(); assert.equal(bad.preferences.themeId,'test-theme'); assert.match(bad.issues[0],/appearance.json/);
});
test('the documented example imports and starter themes remain configurable', async t => {
  const f=await fixture(t);
  const imported=await f.service.import(path.resolve('examples/themes/afterglow/manifest.json'));
  assert.equal(imported.preferences.themeId,'afterglow');
  assert.equal(imported.themes.at(-1).controls.length,4);
  const created=await f.service.create();
  assert.equal(created.snapshot.preferences.themeId,'my-theme');
  assert.match(created.snapshot.themes.find(t=>t.id==='my-theme').css,/var\(--theme-glow,20px\)/);
});
