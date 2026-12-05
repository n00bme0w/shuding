import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

function imports(file) {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  return source.statements.filter(node => (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && !node.isTypeOnly && !node.importClause?.isTypeOnly).map(node => node.moduleSpecifier.text);
}
function walk(entry, visitor, seen = new Set()) {
  const file = path.resolve(entry); if (seen.has(file)) return; seen.add(file);
  for (const imported of imports(file)) {
    visitor(file, imported);
    if (!imported.startsWith('.')) continue;
    const base = path.resolve(path.dirname(file), imported), target = [base + '.ts', base + '.tsx', path.join(base, 'index.ts'), base].find(file => /\.[tj]sx?$/.test(file) && existsSync(file));
    if (target) walk(target, visitor, seen);
  }
}
test('renderer runtime graph cannot import Electron, Node or trusted host implementations', () => {
  walk('src/renderer/main.tsx', (file, imported) => {
    assert.ok(!imported.startsWith('node:') && !['electron', 'fs', 'path', 'child_process', 'better-sqlite3'].includes(imported), file + ': ' + imported);
    if (imported.startsWith('.')) assert.ok(!/[/\\](main|db|preload)[/\\]/.test(path.resolve(path.dirname(file), imported)), file + ': ' + imported);
  });
});
test('platform primitives do not depend on features or workbench', () => {
  for (const entry of ['src/platform/commands/service.ts', 'src/platform/commands/search.ts', 'src/platform/lifecycle/scope.ts']) walk(entry, (file, imported) => { if (imported.startsWith('.')) assert.ok(!/[/\\](features|workbench|renderer)[/\\]/.test(path.resolve(path.dirname(file), imported)), file + ': ' + imported); });
});
test('SDK and reading progress plugin have no application-private runtime imports', () => {
  assert.deepEqual(imports('packages/plugin-api/index.ts'), []);
  walk('plugins/reading-progress/main.js', (file, imported) => { assert.ok(imported.startsWith('.'), file + ': ' + imported); assert.ok(path.resolve(path.dirname(file), imported).startsWith(path.resolve('plugins/reading-progress') + path.sep)); });
  assert.ok(!readFileSync('src/renderer/ui/App.tsx', 'utf8').includes('pdfjs'));
  const migrations = readFileSync('src/db/schema.ts', 'utf8'); assert.ok(migrations.includes('version: 12'));
});
