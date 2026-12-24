'use client';

import { useEffect, useState } from 'react';

export type FilterToken = { id: string; label: string; type: 'tag' | 'required-app'; value: string };
type Entry = { token: FilterToken; leaving: boolean; animate: boolean };

export function AnimatedFilterChips({ items, remove, removeLabel }: {
  items: FilterToken[]; remove: (token: FilterToken) => void; removeLabel: (label: string) => string;
}) {
  const signature = JSON.stringify(items);
  const [previous, setPrevious] = useState(signature);
  const [entries, setEntries] = useState<Entry[]>(() => items.map(token => ({ token, leaving: false, animate: false })));
  if (previous !== signature) {
    setPrevious(signature);
    const next = items.map(token => ({ token, leaving: false, animate: entries.find(entry => entry.token.id === token.id)?.animate ?? true }));
    entries.forEach((entry, index) => {
      if (!items.some(token => token.id === entry.token.id)) next.splice(Math.min(index, next.length), 0, { ...entry, leaving: true });
    });
    setEntries(next);
  }
  return entries.map(entry => <AnimatedChip key={entry.token.id} entry={entry} remove={remove} removeLabel={removeLabel}
    onExited={() => setEntries(current => current.filter(item => item.token.id !== entry.token.id || !item.leaving))} />);
}

function AnimatedChip({ entry, remove, removeLabel, onExited }: {
  entry: Entry; remove: (token: FilterToken) => void; removeLabel: (label: string) => string; onExited: () => void;
}) {
  useEffect(() => {
    if (!entry.leaving) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onExited();
      return;
    }
    const timeout = window.setTimeout(onExited, 130);
    return () => window.clearTimeout(timeout);
  }, [entry.leaving, onExited]);

  return <button className={`search-tag-chip search-motion-chip ${entry.token.type === 'required-app' ? 'search-app-chip' : ''}`}
    type="button" aria-label={removeLabel(entry.token.label)} title={removeLabel(entry.token.label)}
    data-animation={entry.leaving ? 'exit' : entry.animate ? 'enter' : undefined}
    aria-hidden={entry.leaving || undefined} disabled={entry.leaving} tabIndex={entry.leaving ? -1 : 0}
    onAnimationEnd={event => { if (event.target === event.currentTarget && event.animationName === 'filter-chip-exit' && entry.leaving) onExited(); }}
    onClick={event => { event.preventDefault(); remove(entry.token); }}>
    <span className="search-motion-chip-content"><span>{entry.token.label}</span><img src="/icons/close-md.svg" alt="" /></span>
  </button>;
}
