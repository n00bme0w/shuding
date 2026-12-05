import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { searchCommands, normalizeSearch } from '../../platform/commands/search';
import { commandUnavailable } from '../../platform/commands/contracts';
import { useWorkbench, useWorkbenchState } from '../react';
import { useReadingMotion } from '../../renderer/ui/motion';

export function CommandPalette() {
  const workbench = useWorkbench(), state = useWorkbenchState();
  const commands = useSyncExternalStore(workbench.commands.catalog.subscribe, workbench.commands.catalog.getSnapshot);
  const [query, setQuery] = useState(''), [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null), composing = useRef(false);
  const motionStyle = useReadingMotion();
  const request = state.quickInput, visible = state.paletteOpen || !!request;
  const recent = useMemo<string[]>(() => { try { const value = JSON.parse(localStorage.getItem('shuding.commands.recent') ?? '[]'); return Array.isArray(value) ? value.filter(v => typeof v === 'string') : []; } catch { return []; } }, [visible]);
  const matches = useMemo(() => searchCommands(commands, query, recent), [commands, query, recent]);
  const items = request?.items?.filter(item => normalizeSearch(item.title + ' ' + (item.description ?? '')).includes(normalizeSearch(query)));
  const count = Math.min(80, request ? items?.length ?? 0 : matches.length);
  const error = request?.validate?.(query) ?? '';
  useEffect(() => { setQuery(request?.value ?? ''); setSelected(0); const frame = requestAnimationFrame(() => input.current?.focus()); return () => cancelAnimationFrame(frame); }, [visible, request?.id]);
  useEffect(() => { setSelected(0); }, [query]);
  useEffect(() => { setSelected(index => Math.min(index, Math.max(0, count - 1))); }, [count]);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); if (request?.items && items?.[selected]) request.preview?.(items[selected]); }, [selected, query, request?.id]);
  function close() { if (request) workbench.finishInput(undefined); else workbench.closePalette(); }
  function accept(index = selected) {
    if (composing.current) return;
    if (request) { if (request.items) { const item = items?.[index]; if (item) workbench.finishInput(item); } else if (!error) workbench.finishInput(query); return; }
    const match = matches[index]; if (!match || commandUnavailable(match.command, workbench.commands.getContext())) return;
    void workbench.run(match.command.id);
  }
  return <AnimatePresence>{visible ? <motion.div className="command-backdrop" data-workbench-overlay="command" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={motionStyle.transition} onPointerDown={event => { if (event.target === event.currentTarget) close(); }}>
    <motion.section className="command-palette" role="dialog" aria-modal="true" aria-label={request?.title ?? '命令面板'} initial={motionStyle.enter} animate={{ opacity: 1, y: 0, scale: 1 }} exit={motionStyle.exit} transition={motionStyle.transition} onKeyDown={event => {
      event.stopPropagation();
      if (event.nativeEvent.isComposing || composing.current) return;
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setSelected(at => Math.min(Math.max(0, count - 1), Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)))); }
      if (event.key === 'Enter') { event.preventDefault(); accept(); }
      if (event.key === 'Tab') { event.preventDefault(); input.current?.focus(); }
    }}>
      {request ? <div className="command-step"><button type="button" onClick={close} aria-label="取消输入">‹</button><span>{request.title}</span><kbd>Esc</kbd></div> : null}
      <div className="command-input-row"><span className="command-prompt" aria-hidden="true">&gt;</span><input ref={input} role="combobox" aria-label={request?.title ?? '搜索命令'} aria-autocomplete="list" aria-expanded={count > 0} aria-controls="command-results" aria-activedescendant={count ? 'command-option-' + selected : undefined} value={query} placeholder={request?.placeholder ?? '搜索命令 / Search commands'} spellCheck={false} autoComplete="off" onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} onChange={event => setQuery(event.target.value)} />{!request ? <kbd>Esc</kbd> : null}</div>
      {request && !request.items ? <div className={'command-validation' + (error ? ' is-error' : '')} role="status">{error || 'Enter 确认'}</div> : <div className="command-results" id="command-results" role="listbox" ref={list}>
        {!count ? <div className="command-empty">没有匹配的{request ? '选项' : '命令'}</div> : (request ? items! : matches).slice(0, 80).map((item, index) => {
          const match = !request ? matches[index] : null;
          const command = match?.command;
          const option = request ? items![index] : null;
          const disabled = command ? commandUnavailable(command, workbench.commands.getContext()) : '';
          return <div id={'command-option-' + index} key={command?.id ?? option!.id} role="option" aria-selected={selected === index} aria-disabled={!!disabled} className={'command-option' + (selected === index ? ' is-selected' : '')} onPointerMove={() => setSelected(index)} onPointerDown={event => { event.preventDefault(); }} onClick={() => accept(index)}>
            <span><strong>{command?.titles['zh-CN'] ?? option!.title}</strong><small>{command ? command.titles.en + (disabled ? ' · ' + disabled : command.owner ? ' · ' + command.owner : '') : option?.description}</small></span>{command?.shortcut ? <kbd>{command.shortcut}</kbd> : selected === index ? <span className="command-enter">↵</span> : null}
          </div>;
        })}
      </div>}
      {!request ? <div className="command-footer"><span>↑ ↓ 选择</span><span>Enter 执行</span><span>中文 · English</span></div> : null}
    </motion.section>
  </motion.div> : null}{state.notice ? <div className="workbench-notice" role="status">{state.notice}</div> : null}</AnimatePresence>;
}
