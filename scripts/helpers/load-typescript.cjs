// A small isolated loader for main-process modules that have no Electron dependency.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { createRequire } = require('node:module');
function createTsLoader(imports = {}) {
  const cache = new Map();
  return function load(file) {
    file = path.resolve(file);
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} }; cache.set(file, module);
    const normal = createRequire(file);
    const local = name => {
      if (Object.hasOwn(imports, name)) return imports[name];
      if (name.startsWith('.')) {
        const base = path.resolve(path.dirname(file), name);
        for (const candidate of [base + '.ts', path.join(base, 'index.ts')]) if (fs.existsSync(candidate)) return load(candidate);
      }
      return normal(name);
    };
    const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
    new Function('require', 'module', 'exports', '__dirname', compiled)(local, module, module.exports, path.dirname(file));
    return module.exports;
  };
}
module.exports = { createTsLoader };
