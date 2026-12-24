'use client';

import { useEffect, useRef, useState } from 'react';
import { AppPicker } from './app-picker';
import { formatTagLabelForLocale, type Locale, type UiText } from '@/src/lib/i18n/ui';
import { MAX_CLASSIFICATION_LABELS, MAX_CLASSIFICATION_LABEL_LENGTH, PRIMARY_SKILL_CATEGORIES, normalizeClassification, type SkillClassification } from '@/src/lib/skill-classification';

export function SkillClassificationSummary({ value, onEdit, text, locale }: {
  value: SkillClassification; onEdit: () => void; text: UiText; locale: Locale;
}) {
  return <div className="skill-classification-summary">
    {value.tags.map(tag => <span className="tag-badge" key={`tag:${tag}`}>{formatTagLabelForLocale(tag, locale)}</span>)}
    {value.apps.map(app => <span className="tag-badge classification-app" key={`app:${app}`}>{app}</span>)}
    <button className="classification-edit" onClick={onEdit} title={text.editClassification} aria-label={text.editClassification} type="button">
      <img src="/icons/filter.svg" alt="" />
      {value.tags.length + value.apps.length === 0 ? text.classificationTitle : null}
    </button>
  </div>;
}

export function SkillClassificationEditor({ name, value, onSave, onClose, text, locale }: {
  name: string; value: SkillClassification; onSave: (value: SkillClassification | null) => Promise<void>;
  onClose: () => void; text: UiText; locale: Locale;
}) {
  const [tags, setTags] = useState(value.tags.map(tag => formatTagLabelForLocale(tag, locale)).join(', '));
  const [apps, setApps] = useState(value.apps.join(', '));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLElement>(null);
  const firstInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    firstInput.current?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && event.target instanceof HTMLElement && event.target.getAttribute('role') === 'combobox' && event.target.getAttribute('aria-expanded') === 'true') return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) onClose(); }
      if (event.key !== 'Tab') return;
      const controls = [...(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)') ?? [])];
      if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
      else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [busy, onClose]);
  const selectedTags = tags.split(',').map(v => v.trim()).filter(Boolean).map(label =>
    PRIMARY_SKILL_CATEGORIES.find(category => [category, formatTagLabelForLocale(category, locale), formatTagLabelForLocale(category, 'en')].some(value => value.toLowerCase() === label.toLowerCase())) ?? label);
  const save = async (automatic: boolean) => {
    const raw = { tags: selectedTags, apps: apps.split(',').map(v => v.trim()).filter(Boolean) };
    if (!automatic && Object.values(raw).some(values => values.length > MAX_CLASSIFICATION_LABELS || values.some(v => Array.from(v).length > MAX_CLASSIFICATION_LABEL_LENGTH))) {
      setError(text.classificationLimit); return;
    }
    setBusy(true); setError('');
    try { await onSave(automatic ? null : normalizeClassification(raw)); onClose(); }
    catch { setError(text.userSkillStateSaveFailed); }
    finally { setBusy(false); }
  };
  return <div className="settings-backdrop classification-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section ref={dialog} className="skill-markdown-dialog skill-sources-dialog skill-classification-dialog" role="dialog" aria-modal="true" aria-labelledby="classification-title" aria-describedby="classification-help">
      <header className="skill-markdown-header">
        <div><p>{name}</p><h2 id="classification-title">{text.classificationTitle}</h2></div>
        <button className="skill-markdown-close" type="button" aria-label={text.cancel} disabled={busy} onClick={onClose}><img src="/icons/close-md.svg" alt="" /></button>
      </header>
      <form className="skill-markdown-content skill-sources-content" onSubmit={event => { event.preventDefault(); void save(false); }}>
        <p id="classification-help" className="skill-sources-help">{text.classificationHelp}</p>
        <label className="classification-field"><span>{text.classificationTags}</span><input ref={firstInput} value={tags} onChange={event => setTags(event.target.value)} disabled={busy} maxLength={2000} /></label>
        <div className="classification-presets" role="group" aria-label={text.classificationTitle}>
          {PRIMARY_SKILL_CATEGORIES.map(category => <button className={`tag-badge ${selectedTags.includes(category) ? 'is-selected' : ''}`} aria-pressed={selectedTags.includes(category)} disabled={busy} type="button" key={category} onClick={() => {
            const next = selectedTags.includes(category) ? selectedTags.filter(tag => tag !== category) : [...selectedTags, category];
            setTags(next.map(tag => formatTagLabelForLocale(tag, locale)).join(', '));
          }}>{formatTagLabelForLocale(category, locale)}</button>)}
        </div>
        <AppPicker value={apps} onChange={setApps} disabled={busy} text={text} />
        <p className="skill-source-hint">{text.classificationLocalHint}</p>
        {error && <p className="skill-markdown-message is-error" role="alert">{error}</p>}
        <div className="classification-actions">
          <button className="skill-source-button" type="button" disabled={busy} onClick={() => void save(true)}>{text.classificationAutomatic}</button>
          <button className="skill-source-button" type="button" disabled={busy} onClick={onClose}>{text.cancel}</button>
          <button className="confirm-primary" type="submit" disabled={busy}>{text.classificationSave}</button>
        </div>
      </form>
    </section>
  </div>;
}
