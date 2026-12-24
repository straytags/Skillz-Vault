'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { UiText } from '@/src/lib/i18n/ui';

export function SkillSourcesDialog({ state, label, text, onClose, onAdd, onRemove, onOpen, onSelectDestination, onRefresh, onError }: {
    state: { skillsDir?: string | null; sourceDirs?: string[]; extraSkillDirs?: string[]; sourceWarnings?: string[] } | null;
    label: string;
    text: UiText;
    onClose: () => void;
    onAdd: (project: boolean) => Promise<void>;
    onRemove: (path: string) => Promise<void>;
    onOpen: (path: string) => Promise<void>;
    onSelectDestination: () => Promise<void>;
    onRefresh: () => Promise<void>;
    onError: (message: string) => void;
}) {
    const [busy, setBusy] = useState(false);
    const reportedWarnings = useRef(new Set<string>());
    useEffect(() => {
        for (const warning of state?.sourceWarnings ?? []) {
            if (reportedWarnings.current.has(warning)) continue;
            reportedWarnings.current.add(warning);
            onError(warning);
        }
    }, [state?.sourceWarnings, onError]);
    const close = useCallback(() => { if (!busy) onClose(); }, [busy, onClose]);
    useEffect(() => {
        const key = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, [close]);
    const run = async (action: () => Promise<void>) => {
        setBusy(true);
        try { await action(); } catch (error) { onError(String(error)); } finally { setBusy(false); }
    };
    const seenPaths = new Set<string>();
    const paths = [...(state?.sourceDirs ?? []), ...(state?.extraSkillDirs ?? [])].filter(path => {
        const key = path.replaceAll('\\', '/').replace(/^\/\/\?\//, '').replace(/\/+$/, '').toLowerCase();
        if (seenPaths.has(key)) return false;
        seenPaths.add(key);
        return true;
    });
    return <div className="settings-backdrop skill-sources-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
        <section className="skill-markdown-dialog skill-sources-dialog" role="dialog" aria-modal="true" aria-labelledby="skill-sources-title" aria-describedby="skill-sources-help">
            <header className="skill-markdown-header">
                <div><p>{label}</p><h2 id="skill-sources-title">{text.skillSources}</h2></div>
                <button className="skill-markdown-close" type="button" aria-label={text.closeSettings} title={text.closeSettings} onClick={close} disabled={busy}><img src="/icons/close-md.svg" alt="" /></button>
            </header>
            <div className="skill-markdown-content skill-sources-content">
                <p id="skill-sources-help" className="skill-sources-help">{text.skillSourcesHelp}</p>
                <section className="skill-sources-section" aria-labelledby="skill-destination-label">
                    <h3 id="skill-destination-label" className="settings-kicker">{text.skillInstallDestination}</h3>
                    <div className="skill-source-row skill-source-destination">
                        <div className="skill-source-path">
                            <img src="/icons/folder.svg" alt="" />
                            <code>{state?.skillsDir || text.chooseFolder}</code>
                        </div>
                        <div className="skill-source-row-actions">
                            {state?.skillsDir && <>
                                <button className="skill-source-button skill-source-icon-button" type="button" title={text.skillDisconnectHint} aria-label={`${text.skillInstallDestination}: ${text.skillSourceRemove}: ${state.skillsDir}`} disabled={busy} onClick={() => void run(() => onRemove(state.skillsDir!))}><FolderActionIcon action="disconnect" /></button>
                                <button className="skill-source-button skill-source-icon-button" type="button" title={text.skillOpenFolderHint} aria-label={`${text.skillInstallDestination}: ${text.openFolder}: ${state.skillsDir}`} disabled={busy} onClick={() => void run(() => onOpen(state.skillsDir!))}><FolderActionIcon action="open" /></button>
                            </>}
                            <button className="skill-source-button skill-source-icon-button" type="button" title={text.skillDestinationHint} aria-label={text.changeFolder} disabled={busy} onClick={() => void run(onSelectDestination)}><FolderActionIcon action="change" /></button>
                        </div>
                    </div>
                </section>
                <section className="skill-sources-section" aria-labelledby="skill-connected-label">
                    <h3 id="skill-connected-label" className="settings-kicker">{text.skillSourcesReading}</h3>
                    <ul className="skill-source-list">{paths.map(path => <li className="skill-source-row" key={path}>
                        <div className="skill-source-path">
                            <img src="/icons/folder.svg" alt="" />
                            <code>{path}</code>
                        </div>
                        <div className="skill-source-row-actions">
                            <button className="skill-source-button skill-source-icon-button skill-source-disconnect" type="button" title={text.skillDisconnectHint} disabled={busy} aria-label={`${text.skillSourceRemove}: ${path}`} onClick={() => void run(() => onRemove(path))}><FolderActionIcon action="disconnect" /></button>
                            <button className="skill-source-button skill-source-icon-button" type="button" title={text.skillOpenFolderHint} disabled={busy} aria-label={`${text.openFolder}: ${path}`} onClick={() => void run(() => onOpen(path))}><FolderActionIcon action="open" /></button>
                        </div>
                    </li>)}</ul>
                    <div className="skill-source-actions">
                        <button className="skill-source-button" type="button" title={text.skillAddProjectHint} disabled={busy} onClick={() => void run(() => onAdd(true))}>{text.skillSourceAddProject}</button>
                        <button className="skill-source-button" type="button" title={text.skillAddFolderHint} disabled={busy} onClick={() => void run(() => onAdd(false))}>{text.skillSourceAddFolder}</button>
                        <button className="skill-source-button skill-source-refresh" type="button" title={text.skillRefreshHint} disabled={busy} onClick={() => void run(onRefresh)}>
                            <img src="/icons/synchronize.svg" alt="" />
                            {text.skillSourceRefresh}
                        </button>
                    </div>
                </section>
            </div>
        </section>
    </div>;
}

function FolderActionIcon({ action }: { action: 'disconnect' | 'open' | 'change' }) {
    return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        {action === 'disconnect' && <><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" /></>}
        {action === 'open' && <path d="M3 9V6a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v2M3 9v9a2 2 0 0 0 2 2h13l4-9H7l-4 7" />}
        {action === 'change' && <path d="m14 5 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 15v5Z" />}
    </svg>;
}
