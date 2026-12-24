'use client';

import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { UiText } from '@/src/lib/i18n/ui';

type SkillFolder = { path: string; enabledCount: number | null };
type LicenseNotices = {
  summary: string;
  application: string;
  library: { sources: string; texts: string } | null;
};
export function useConnectedSkillFolders() {
  const [folders, setFolders] = useState<SkillFolder[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void import('@tauri-apps/api/core').then(({ invoke }) => invoke<SkillFolder[]>('get_connected_skill_folders'))
      .then(value => { if (active) setFolders(value); }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, []);
  return { folders, failed };
}

export function ConnectedSkillFolders({ text, folders, failed }: { text: UiText; folders: SkillFolder[] | null; failed: boolean }) {
  const [opening, setOpening] = useState<string | null>(null);
  const [openFailed, setOpenFailed] = useState(false);
  const openFolder = async (path: string) => {
    if (opening) return;
    setOpening(path); setOpenFailed(false);
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_connected_skill_folder', { path });
    } catch { setOpenFailed(true); } finally { setOpening(null); }
  };
  if (failed) return <p role="alert" className="skill-source-hint">{text.notAvailable}</p>;
  if (!folders) return <p role="status" className="skill-source-hint">{text.settingsLoading}</p>;
  return <div className="settings-agent-list">
    {!folders.length && <p className="skill-source-hint">{text.settingsNoFolders}</p>}
    {folders.map(folder => <div className="settings-agent settings-folder" key={folder.path}>
      <button className="settings-folder-link" type="button" disabled={opening !== null}
        aria-label={`${text.openFolder}: ${folder.path}`} title={`${text.openFolder}: ${folder.path}`}
        onClick={() => void openFolder(folder.path)}><code className="settings-agent-path">{folder.path}</code></button>
      <strong>{folder.enabledCount === null ? text.notAvailable : text.enabledSkillCount(folder.enabledCount)}</strong>
    </div>)}
    {openFailed && <p role="alert" className="skill-markdown-message is-error">{text.openFolderFailed}. {text.openFolderFailedMessage}</p>}
  </div>;
}

export function ThirdPartyLicensesDialog({ onClose, text }: { onClose: () => void; text: UiText }) {
  const dialog = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [content, setContent] = useState<LicenseNotices | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void import('@tauri-apps/api/core').then(({ invoke }) => invoke<LicenseNotices>('get_third_party_notices'))
      .then(value => { if (active) setContent(value); }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [attempt]);
  useEffect(() => {
    closeButton.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); onClose(); }
      if (event.key === 'Tab') {
        const controls = [...(dialog.current?.querySelectorAll<HTMLElement>('button, a[href], summary, [tabindex="0"]') ?? [])];
        if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
        else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onClose]);
  return <section ref={dialog} role="dialog" aria-modal="true" aria-labelledby="third-party-title" className="skill-markdown-dialog third-party-dialog" onMouseDown={event => event.stopPropagation()}>
    <header className="skill-markdown-header"><h2 id="third-party-title">{text.thirdPartyLicenses}</h2><button ref={closeButton} type="button" className="skill-markdown-close" aria-label={text.closeMarkdown} onClick={onClose}><img src="/icons/close-md.svg" alt="" /></button></header>
    <div className="skill-markdown-content third-party-content" tabIndex={0}>
      {error ? <div role="alert"><p>{text.thirdPartyLoadFailed}</p><button type="button" className="settings-text-action" onClick={() => { setError(false); setAttempt(value => value + 1); }}>{text.thirdPartyRetry}</button></div> : content ? (
        <div className="markdown-body">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: ({ children }) => <span>{children}</span> }}>{content.summary}</ReactMarkdown>
          <details>
            <summary>{text.applicationLicenseTexts}</summary>
            <pre className="third-party-text">{content.application}</pre>
          </details>
          {content.library && (
            <>
              <h2>{text.starterSkillNotices}</h2>
              <details>
                <summary>{text.starterSkillSources}</summary>
                <pre className="third-party-text">{content.library.sources}</pre>
              </details>
              <details>
                <summary>{text.starterSkillLicenseTexts}</summary>
                <pre className="third-party-text">{content.library.texts}</pre>
              </details>
            </>
          )}
        </div>
      ) : <p role="status">{text.settingsLoading}</p>}
    </div>
  </section>;
}
