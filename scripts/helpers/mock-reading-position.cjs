const path = require('node:path');
const { createTsLoader } = require('./load-typescript.cjs');
const { validateReadingState } = createTsLoader()(path.resolve(__dirname, '../../src/shared/reading-position.ts'));

exports.createMockReadingPosition = states => ({
  api: { __readingState: key => states.get(key) ?? null },
  savePosition(input) {
    const value = validateReadingState({ ...states.get(input.documentFingerprint), ...input });
    states.set(input.documentFingerprint, value);
    return value;
  }
});
