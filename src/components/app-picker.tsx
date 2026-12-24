'use client';

import React, { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { APP_REGISTRY, canonicalAppName, searchAppRegistry } from '@/src/lib/apps/registry';
import type { UiText } from '@/src/lib/i18n/ui';

export function AppPicker({ value, onChange, disabled, text }: {
  value: string; onChange: (value: string) => void; disabled: boolean; text: UiText;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(value.length);
  const [active, setActive] = useState(-1);
  const position = Math.min(cursor, value.length);
  const start = position === 0 ? 0 : value.lastIndexOf(',', position - 1) + 1;
  const nextComma = value.indexOf(',', position);
  const end = nextComma < 0 ? value.length : nextComma;
  const query = value.slice(start, end).trim();
  const options = useMemo(() => {
    const excluded = `${value.slice(0, start)},${value.slice(end)}`.split(',').map(v => v.trim()).filter(Boolean);
    const suggestions = searchAppRegistry(query, excluded).map(app => ({ name: app.name, custom: false }));
    if (query && query.length <= 64 && !suggestions.some(app => app.name === canonicalAppName(query)) &&
        !excluded.some(name => canonicalAppName(name).toLowerCase() === canonicalAppName(query).toLowerCase())) {
      suggestions.push({ name: canonicalAppName(query), custom: true });
    }
    return suggestions;
  }, [end, query, start, value]);
  const expanded = open && !disabled && options.length > 0;
  useEffect(() => {
    if (expanded && active >= 0) document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, expanded, id]);
  useEffect(() => {
    if (!open) return;
    // Closing on input blur would move the dialog buttons before their click lands.
    const outsideClick = (event: MouseEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    const windowBlur = () => setOpen(false);
    document.addEventListener('click', outsideClick);
    window.addEventListener('blur', windowBlur);
    return () => {
      document.removeEventListener('click', outsideClick);
      window.removeEventListener('blur', windowBlur);
    };
  }, [open]);
  const choose = (name: string) => {
    input.current?.focus();
    const prefix = value.slice(0, start);
    const suffix = value.slice(end);
    const replacement = `${start ? ' ' : ''}${name}`;
    const next = prefix + replacement + (suffix || ', ');
    onChange(next);
    const nextCursor = (prefix + replacement).length + (suffix ? 0 : 2);
    setCursor(nextCursor);
    setActive(-1); setOpen(false);
    requestAnimationFrame(() => input.current?.setSelectionRange(nextCursor, nextCursor));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Tab') { setOpen(false); return; }
    if (event.key === 'Escape' && open) {
      event.preventDefault(); event.stopPropagation(); setOpen(false); return;
    }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && options.length) {
      event.preventDefault(); setOpen(true);
      setActive(current => (current + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
    } else if (event.key === 'Enter' && expanded && (active >= 0 || query)) {
      event.preventDefault(); choose(options[active >= 0 && active < options.length ? active : 0].name);
    }
  };
  return <div ref={root} className="app-picker" data-app-picker="true">
    <label className="classification-field" htmlFor={id}>{text.classificationApps}</label>
    <input id={id} ref={input} className="app-picker-input" role="combobox" autoComplete="off" value={value}
      aria-autocomplete="list" aria-expanded={expanded} aria-controls={expanded ? `${id}-options` : undefined}
      aria-activedescendant={expanded && active >= 0 && active < options.length ? `${id}-${active}` : undefined}
      aria-describedby={`${id}-hint`} disabled={disabled} maxLength={2000} placeholder={text.searchApps}
      onChange={event => { onChange(event.target.value); setCursor(event.target.selectionStart ?? event.target.value.length); setOpen(true); setActive(-1); }}
      onClick={event => { setCursor(event.currentTarget.selectionStart ?? value.length); setOpen(true); setActive(-1); }}
      onFocus={event => { setCursor(event.target.selectionStart ?? value.length); setOpen(true); }}
      onKeyDown={onKeyDown} />
    {expanded && <div className="app-picker-options" id={`${id}-options`} role="listbox" aria-label={text.appSuggestions}>
      {options.map((option, index) => <button type="button" role="option" aria-selected={index === active}
        id={`${id}-${index}`} key={option.name} tabIndex={-1} className="app-picker-option"
        onMouseDown={event => event.preventDefault()} onClick={() => choose(option.name)}>
        {option.custom ? text.useCustomApp(option.name) : option.name}
      </button>)}
    </div>}
    <p id={`${id}-hint`} className="skill-source-hint">{text.appRegistryHelp(APP_REGISTRY.length)}</p>
  </div>;
}
