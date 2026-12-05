import type { CommandDefinition, CommandMatch } from './contracts';

export const normalizeSearch = (text: string) => text.normalize('NFKC').toLowerCase().replace(/([._:/-]+)/g, ' ').replace(/\s+/g, ' ').trim();
function matchField(query: string, source: string) {
  const text = normalizeSearch(source);
  if (!query) return { score: 0, indices: [] as number[] };
  if (text === query) return { score: 1000, indices: [...query].map((_, i) => i) };
  const start = text.indexOf(query);
  if (start >= 0) return { score: (start === 0 ? 850 : text[start - 1] === ' ' ? 760 : 640) - start, indices: [...query].map((_, i) => start + i) };
  let at = 0, score = 0, previous = -2;
  const indices: number[] = [];
  for (const character of query.replace(/ /g, '')) {
    const index = text.indexOf(character, at);
    if (index < 0) return null;
    score += index === previous + 1 ? 14 : index === 0 || text[index - 1] === ' ' ? 20 : 2;
    indices.push(index); previous = index; at = index + 1;
  }
  return { score: 300 + score - (at - indices[0] - indices.length) * 3, indices };
}
export function searchCommands(commands: readonly CommandDefinition[], query: string, recent: readonly string[] = []): CommandMatch[] {
  const normalized = normalizeSearch(query);
  const tokens = normalized.split(' ').filter(Boolean);
  const result: CommandMatch[] = [];
  for (const command of commands) {
    const fields = [command.titles['zh-CN'], command.titles.en, ...(command.aliases ?? []), ...(command.keywords ?? []), command.category ?? ''];
    let best: { score: number; indices: number[]; matchedText: string } | null = null;
    for (const field of fields) {
      const found = matchField(normalized, field);
      if (found && (!best || found.score > best.score)) best = { ...found, matchedText: field };
    }
    if (tokens.length > 1 && tokens.every(token => fields.some(field => matchField(token, field)))) {
      const score = Math.min(...tokens.map(token => Math.max(...fields.map(field => matchField(token, field)?.score ?? -Infinity)))) + 30;
      if (!best || score > best.score) best = { score, indices: [], matchedText: command.titles.en };
    }
    const idMatch = matchField(normalized, command.id);
    if (idMatch && (!best || idMatch.score - 180 > best.score)) best = { ...idMatch, score: idMatch.score - 180, matchedText: command.id };
    if (!normalized) best = { score: 0, indices: [], matchedText: '' };
    if (!best) continue;
    const recentIndex = recent.indexOf(command.id);
    result.push({ command, ...best, score: best.score + (recentIndex < 0 ? 0 : Math.max(0, 24 - recentIndex)) });
  }
  return result.sort((a, b) => b.score - a.score || a.command.titles['zh-CN'].localeCompare(b.command.titles['zh-CN']) || a.command.id.localeCompare(b.command.id));
}
