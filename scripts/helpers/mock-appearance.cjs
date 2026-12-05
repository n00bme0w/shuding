const path = require('node:path');
const { createTsLoader } = require('./load-typescript.cjs');
function createMockAppearance(root, initialTheme = 'paper') {
  const load = createTsLoader();
  const { createAppearanceService } = load(path.join(process.cwd(), 'src/main/appearance/service.ts'));
  const listeners = new Set();
  const service = createAppearanceService(root, state => listeners.forEach(fn => fn(state)));
  const ready = service.ready.then(async s => { if (initialTheme !== 'paper') await service.save({ ...s.preferences, themeId: initialTheme }); });
  return {
    getAppearance: async () => { await ready; return service.get(); },
    saveAppearance: async (p, generation) => { await ready; return service.save(p, generation); },
    refreshThemes: () => service.refresh(), resetAppearance: () => service.reset(),
    subscribeAppearance: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    importTheme: async () => null, createTheme: async () => (await service.create()).snapshot,
    openThemeDirectory: async () => {},
  };
}
module.exports = { createMockAppearance };
