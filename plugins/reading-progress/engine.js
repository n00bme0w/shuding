// This is plugin business logic. The host knows no thresholds or completion rules.
export const requiredTime = characters => characters === undefined ? 20000 : Math.max(8000, Math.min(90000, Math.ceil(characters / 15) * 1000));
export function population(mask) { let value = mask >>> 0, count = 0; while (value) { value &= value - 1; count++; } return count; }
export class CoverageEngine {
  previous = null;
  cells = new Map();
  reset() { this.previous = null; this.cells.clear(); }
  sample(event, pages) {
    if (!event.active || !event.session || (event.idleMs ?? 0) > 120000) { this.reset(); return { pages, changed: false, newlyRead: [] }; }
    const previous = this.previous;
    this.previous = { timestamp: event.timestamp, sessionId: event.session.sessionId, regions: event.regions };
    if (!previous || previous.sessionId !== event.session.sessionId) { this.cells.clear(); return { pages, changed: false, newlyRead: [] }; }
    const rawElapsed = event.timestamp - previous.timestamp;
    if (rawElapsed <= 0 || rawElapsed > 2500) { this.cells.clear(); return { pages, changed: false, newlyRead: [] }; }
    const elapsed = Math.min(rawElapsed, 1500), byUnit = new Map(), newlyRead = [];
    for (const region of event.regions) {
      if (region.width * region.height < .02 || !Number.isInteger(region.unit) || region.unit < 0 || region.unit >= event.session.unitCount) continue;
      const group = byUnit.get(region.unit) ?? []; group.push(region); byUnit.set(region.unit, group);
    }
    const output = { ...pages }; let changed = false;
    for (const [index, regions] of byUnit) {
      const basis = regions[0].basis, saved = output[index];
      if (saved?.readAt) continue;
      const old = saved?.basis === basis ? saved : { ms: 0, mask: 0, basis };
      const seen = new Set();
      const before = previous.regions.filter(region => region.unit === index && region.basis === basis);
      // A newly exposed page or a fast jump earns no elapsed time retroactively.
      const stable = regions.some(region => before.some(prior => prior.viewId === region.viewId && Math.abs(prior.y - region.y) < .18 && Math.abs(prior.x - region.x) < .18 && Math.abs(prior.height - region.height) < .3));
      for (let row = 0; row < 8; row++) for (let col = 0; col < 4; col++) {
        const cell = row * 4 + col, x = (col + .5) / 4, y = (row + .5) / 8;
        if (stable && regions.some(region => x >= region.x && x <= region.x + region.width && y >= region.y && y <= region.y + region.height)) seen.add(cell);
      }
      const timers = this.cells.get(index) ?? new Array(32).fill(0);
      let mask = old.mask >>> 0;
      for (let cell = 0; cell < 32; cell++) { timers[cell] = seen.has(cell) ? timers[cell] + elapsed : 0; if (timers[cell] >= 800) mask = (mask | (1 << cell)) >>> 0; }
      this.cells.set(index, timers);
      const ms = old.ms + (stable ? elapsed / Math.max(1, byUnit.size) : 0);
      const characters = regions.find(region => region.characters !== undefined)?.characters;
      const readAt = population(mask) >= 29 && ms >= requiredTime(characters) ? new Date(event.timestamp).toISOString() : undefined;
      if (readAt) newlyRead.push(index);
      if (ms !== old.ms || mask !== old.mask || saved?.basis !== basis) { output[index] = { ms, mask, basis, ...(readAt ? { readAt } : {}) }; changed = true; }
    }
    for (const index of this.cells.keys()) if (!byUnit.has(index)) this.cells.delete(index);
    return { pages: output, changed, newlyRead };
  }
}
