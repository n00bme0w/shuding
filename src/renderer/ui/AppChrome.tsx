import { ExtensionSlot } from '../../extensions/renderer/ExtensionHost';
import { useWorkbench } from '../../workbench/react';
import type { ReactNode, RefObject } from 'react';
import type { RecentDocument } from '../../shared';
import { Icon, type IconName } from './Icon';

export function LibrarySidebar({ collapsed, loading, documents, activeFingerprint, settingsOpen, settingsButtonRef, onOpen, onRecent, onSettings, formatOpenedAt }: {
  collapsed: boolean;
  loading: boolean;
  documents: RecentDocument[];
  activeFingerprint?: string;
  settingsOpen: boolean;
  settingsButtonRef: RefObject<HTMLButtonElement | null>;
  onOpen: () => void;
  onRecent: (id: string) => void;
  onSettings: () => void;
  formatOpenedAt: (value: string) => string;
}) {
  const workbench = useWorkbench();
  return (
    <aside className="sidebar" aria-label="书库">
      <div className="sidebar-brand"><span className="brand-symbol"><Icon name="book" size={22} /></span>{!collapsed ? <span className="brand">书钉</span> : null}</div>
      <button className="library-open-button" type="button" onClick={onOpen} disabled={loading} aria-label="打开书籍" title="打开书籍 · PDF / EPUB" aria-busy={loading}>
        <Icon name="open" />{!collapsed ? <span>{loading ? '打开中…' : '打开书籍'}</span> : null}
      </button>
      {!collapsed && documents.length > 0 ? (
        <section className="recent-documents" id="recent-documents-list" aria-label="最近阅读">
          <h2>最近阅读</h2>
          <div className="recent-documents-list">
            {documents.slice(0, 8).map((document) => (
              <button className={`recent-document${document.fingerprint === activeFingerprint ? ' active' : ''}`} key={document.id} data-document-fingerprint={document.fingerprint} type="button" onClick={() => onRecent(document.id)} disabled={loading} aria-current={document.fingerprint === activeFingerprint ? 'page' : undefined} title={document.name}>
                <span className="recent-document-icon"><Icon name="book" size={17} /></span>
                <span className="recent-document-copy">
                  <span className="recent-document-name">{document.title || document.name.replace(/\.(pdf|epub)$/i, '')}</span>
                  <ExtensionSlot slot="library.book.meta" bookId={document.fingerprint} />
                  <small className="recent-document-meta" title={formatOpenedAt(document.openedAt)}>{document.unavailable ? '文件不可用' : formatOpenedAt(document.openedAt)}</small>
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : null}
      <div className="sidebar-footer">
        <button className="sidebar-command-button" type="button" onClick={() => workbench.openPalette()} aria-label="命令面板" title="命令面板 · Ctrl I"><Icon name="grid" />{!collapsed ? <><span>命令</span><kbd>Ctrl I</kbd></> : null}</button>
        <button className="sidebar-settings-button" ref={settingsButtonRef} type="button" onClick={onSettings} aria-label="设置" title="设置" aria-haspopup="dialog" aria-expanded={settingsOpen}><Icon name="settings" />{!collapsed ? <span>设置</span> : null}</button>
      </div>
    </aside>
  );
}

export function ToolbarButton({ icon, children, label, active, expanded, controls, disabled, onClick, className = '' }: {
  icon: IconName;
  children?: ReactNode;
  label: string;
  active?: boolean;
  expanded?: boolean;
  controls?: string;
  disabled?: boolean;
  onClick: () => void;
  className?: string;
}) {
  return <button className={`toolbar-button ${className}`} type="button" onClick={onClick} disabled={disabled} aria-label={label} aria-pressed={active} aria-expanded={expanded} aria-controls={controls} title={label}><Icon name={icon} />{children ? <span>{children}</span> : null}</button>;
}

export function EmptyState({ icon, title, children, className = '' }: { icon: IconName; title?: string; children?: ReactNode; className?: string }) {
  return <div className={`empty-state ${className}`}><span className="empty-state-icon"><Icon name={icon} size={30} /></span>{title ? <p>{title}</p> : null}{children}</div>;
}
