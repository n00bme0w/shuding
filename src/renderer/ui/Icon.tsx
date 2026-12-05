import type { ReactNode } from 'react';

const paths = {
  link: <><path d="m10 13 4-4M8 15l-2 2a3 3 0 0 1-4-4l4-4a3 3 0 0 1 4 0M14 9l2-2a3 3 0 0 1 4 4l-4 4a3 3 0 0 1-4 0" /></>,
  book: <><path d="M4 4.5h6.5c1 0 1.5.6 1.5 1.5v14c0-1.4-1.3-2-3-2H4zM20 4.5h-6.5c-1 0-1.5.6-1.5 1.5v14c0-1.4 1.3-2 3-2h5z" /></>,
  open: <><path d="M3 8V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v1M3 9h18l-2 10H5z" /></>,
  sidebar: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" /></>,
  highlight: <><path d="m14 3 7 7-9 9H5v-7zM11 6l7 7M4 21h13" /></>,
  note: <><path d="M13 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-8M16 3l5 5-10 10H6v-5z" /></>,
  assistant: <><path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z" /></>,
  settings: <><path d="m9 3-1 3-3 1-2 3 2 2-1 3 3 3 3-1 2 2 3-1 1-3 3-1 1-3-2-2 1-3-3-2-3 1-2-2z" /><circle cx="11.5" cy="11" r="3" /></>,
  split: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M12 4v16M6 8h3M6 12h3" /></>,
  focus: <path d="M9 4H4v5M15 4h5v5M20 15v5h-5M9 20H4v-5" />,
  unfocus: <path d="M4 9h5V4M15 4v5h5M20 15h-5v5M9 20v-5H4" />,
  scan: <><path d="M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5M8 8h8M12 8v9M9 17h6" /></>,
  crop: <><path d="M7 3v12a2 2 0 0 0 2 2h12M3 7h12a2 2 0 0 1 2 2v12" /></>,
  left: <path d="m14 6-6 6 6 6" />,
  right: <path d="m10 6 6 6-6 6" />,
  back: <><path d="m9 5-6 6 6 6M3 11h11a6 6 0 0 1 0 12" transform="translate(0 -2)" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  close: <path d="m6 6 12 12M6 18 18 6" />,
  trash: <><path d="M4 7h16M9 3h6l1 4M6 7l1 14h10l1-14M10 11v6M14 11v6" /></>,
  send: <path d="m5 11 7-7 7 7M12 4v16" />,
  check: <path d="m5 12 4 4L19 6" />,
  refresh: <><path d="M20 8a8 8 0 1 0 0 8M20 3v5h-5" /></>,
  grid: <><rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" /><rect x="4" y="14" width="6" height="6" rx="1" /><rect x="14" y="14" width="6" height="6" rx="1" /></>,
  award: <><circle cx="12" cy="9" r="6" /><path d="m8 14-1 7 5-3 5 3-1-7m-7-5 2 2 4-4" /></>
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg className="ui-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{paths[name]}</svg>;
}
