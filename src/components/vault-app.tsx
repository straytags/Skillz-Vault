'use client';

import { AnimatedFilterChips } from './animated-filter-chips';
import { Select as MotionSelect } from './motion-select/Select';
import { SkillSourcesDialog } from './skill-sources-dialog';
import { ConnectedSkillFolders, ThirdPartyLicensesDialog, useConnectedSkillFolders } from './settings-details';
import { SkillClassificationEditor, SkillClassificationSummary } from './skill-classification-editor';
import { classifySkill, type SkillClassification } from '@/src/lib/skill-classification';
import { splitRequiredApps } from '@/src/lib/catalog/filter';
import { appMatchesQuery, canonicalAppName, countAppSkills } from '@/src/lib/apps/registry';
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
    ChangeEvent as ReactChangeEvent,
    CSSProperties,
    KeyboardEvent as ReactKeyboardEvent,
    MouseEvent as ReactMouseEvent,
    RefObject,
} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Skill } from '@/src/lib/catalog/types';
import { getRequiredAppOptions, getTagOptions, normalizeSearch } from '@/src/lib/catalog/filter';
import { indexCustomSkills, selectCustomSkills, type CustomSkill, type CustomSkillReference, type DisplayedCustomSkill } from '@/src/lib/custom-skills/view-model';
import { CUSTOM_SKILL_LIMITS, isValidCustomSkillDraft, limitCustomSkillField } from '@/src/lib/custom-skills/validation';
import {
    buildSkillIndex,
    sortIndexedSkills,
    type CatalogSortMode,
    type IndexedSkill,
} from '@/src/lib/catalog/view-model';
import {
    enqueueToast,
    getBottomToast,
    settleDismissedToast,
    upsertToast,
    type ToastQueueState,
} from '@/src/lib/toasts/queue';
import { isAgentSkillsFolderMissingError } from '@/src/lib/desktop/install-error';
import { syncDocumentLanguage } from '@/src/lib/i18n/document-language';
import { classifySkillMarkdownLink } from '@/src/lib/markdown/link-policy';
import {
    formatLocaleLabel,
    formatTagLabelForLocale,
    intlLocaleFor,
    isSupportedLocale,
    LEGACY_LOCALE_STORAGE_KEY,
    LOCALE_STORAGE_KEY,
    SUPPORTED_LOCALES,
    type Locale,
    type UiText,
    uiText,
} from '@/src/lib/i18n/ui';
import { splitSkillMarkdownFrontmatter } from '@/src/lib/markdown/frontmatter';
import { useVirtualSkillWindow } from '@/src/lib/ui/virtual-skill-window';
import { useToolbarLayout } from '@/src/lib/ui/toolbar-layout';
import {
    EMPTY_USER_SKILL_STATE,
    MAX_USER_SKILL_NOTE_CHARS,
    limitUserSkillNote,
    normalizeUserSkillState,
    withUserSkillFavorite,
    withUserSkillNote,
    type UserSkillState,
} from '@/src/lib/user-skill-state';
import { CurvedLoop } from '@/src/components/curved-loop';

type ViewMode = 'cards' | 'table';
type SortMode = CatalogSortMode;
type ToastKind = 'info' | 'success' | 'warning' | 'error';

type Toast = {
    action?: {
        disabledLabel?: string;
        label: string;
        onClick: () => void | Promise<void>;
        undoKey?: string;
    };
    dedupeKey?: string;
    id: string;
    kind: ToastKind;
    title: string;
    message?: string;
};

type SearchFilterChip = {
    id: string;
    label: string;
    type: 'tag' | 'required-app';
    value: string;
};

type AgentTargetId = 'codex' | 'claude' | 'cursor' | 'github-copilot' | 'opencode' | 'antigravity' | 'other';

type UserInstalledSkill = {
    id: string;
    sourceDir?: string | null;
    stateId?: string | null;
    name: string;
    description?: string | null;
    sourceRepo?: string | null;
    frontmatter?: string;
};

type DisplayedUserInstalledSkill = UserInstalledSkill & {
    archived: boolean;
    classification: SkillClassification;
};

type DisplayedUserSkillListItem = {
    indexedSkill: IndexedSkill;
    skill: DisplayedUserInstalledSkill;
    stateId: string;
};

type PickedCustomSkillReference = CustomSkillReference & {
    path: string;
};

type CustomSkillDraft = {
    id?: string;
    name: string;
    description: string;
    markdown: string;
    references: CustomSkillReference[];
    pendingReferences: PickedCustomSkillReference[];
};

type AgentTargetState = {
    status: 'found' | 'not-found';
    target: AgentTargetId;
    label: string;
    skillsDir?: string | null;
    installedSkillIds: string[];
    customSkillIds?: string[];
    userInstalledSkills?: UserInstalledSkill[];
    archivedUserInstalledSkills?: UserInstalledSkill[];
    standardPaths: string[];
    sourceDirs?: string[];
    extraSkillDirs?: string[];
    sourceWarnings?: string[];
    message: string;
};

type InstallSkillResult = {
    skillId: string;
    installed: boolean;
    skillsDir: string;
    skillDir: string;
    message: string;
};

type ThemeMode = 'light' | 'dark';

type SkillMarkdownSubject = Pick<Skill, 'id' | 'name'>;

type SkillMarkdownModalState = {
    cached: boolean;
    markdown: string;
    message?: string | null;
    skill: SkillMarkdownSubject;
    status: 'error' | 'loading' | 'ready';
    local?: { target: AgentTargetId; sourceDir?: string | null; skillId: string; archived: boolean };
};

const AGENT_TARGET_STORAGE_KEY = 'skillzvault:agent-target';
const LEGACY_AGENT_TARGET_STORAGE_KEY = 'ai-skillz-vault:agent-target';
const THEME_STORAGE_KEY = 'skillzvault:theme';
const LEGACY_THEME_STORAGE_KEY = 'ai-skillz-vault:theme';
const AGENT_TARGET_IDS: AgentTargetId[] = [
    'codex',
    'claude',
    'cursor',
    'github-copilot',
    'opencode',
    'antigravity',
    'other',
];
const AGENT_TARGET_ICON = '/icons/ai.svg';

function isAgentTargetId(value: string | null): value is AgentTargetId {
    return AGENT_TARGET_IDS.some((target) => target === value);
}

function isThemeMode(value: string | null): value is ThemeMode {
    return value === 'light' || value === 'dark';
}

function resolveInitialThemeMode(): ThemeMode {
    if (typeof window === 'undefined') {
        return 'light';
    }

    const stored =
        window.localStorage.getItem(THEME_STORAGE_KEY) ?? window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY);
    if (isThemeMode(stored)) {
        return stored;
    }

    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

const toastIcons: Record<ToastKind, string> = {
    info: '/icons/info.svg',
    success: '/icons/check.svg',
    warning: '/icons/warning.svg',
    error: '/icons/circle-warning.svg',
};

const CATALOG_SEARCH_DEBOUNCE_MS = 150;
const SEARCH_FILTER_INPUT_RESERVE_PX = 118;
const SEARCH_FILTER_OVERFLOW_RESERVE_PX = 50;
const SEARCH_FILTER_GAP_PX = 8;
const STARTUP_LOADER_MIN_VISIBLE_MS = 2_000;
const STARTUP_LOADER_MAX_VISIBLE_MS = 8_000;
const STARTUP_LOADER_RENDER_SETTLE_MS = 400;
const SKILL_VIRTUAL_OVERSCAN = 8;
const SKILL_CARD_ESTIMATED_HEIGHT = 214;
const SKILL_CARD_GAP_PX = 12;
const SKILL_CARD_END_PADDING_PX = 32;
const SKILL_TABLE_ROW_ESTIMATED_HEIGHT = 78;
const SKILL_TABLE_GAP_PX = 0;
// Production defaults to the public API. Local/preprod overrides remain available for rollback.
function isTauriRuntime() {
    return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function escapeRegExp(value: string) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function installedSkillSet(installedSkillIds: string[]) {
    return new Set(installedSkillIds);
}

function userInstalledSkillStateId(target: AgentTargetId, skill: UserInstalledSkill) {
    return skill.stateId ?? `user-installed:${target}:${skill.id}`;
}

function areStringSetsEqual(first: Set<string>, second: Set<string>) {
    if (first.size !== second.size) {
        return false;
    }

    for (const value of first) {
        if (!second.has(value)) {
            return false;
        }
    }

    return true;
}

function areStringArraysEqual(first: string[], second: string[]) {
    return first.length === second.length && first.every((value, index) => value === second[index]);
}

function areUserInstalledSkillsEqual(first: UserInstalledSkill[] | undefined, second: UserInstalledSkill[] | undefined) {
    const firstSkills = first ?? [];
    const secondSkills = second ?? [];

    return (
        firstSkills.length === secondSkills.length &&
        firstSkills.every((skill, index) => {
            const other = secondSkills[index];
            return (
                skill.id === other?.id &&
                skill.name === other.name &&
                skill.description === other.description &&
                skill.frontmatter === other.frontmatter &&
                skill.sourceRepo === other.sourceRepo &&
                skill.sourceDir === other.sourceDir && skill.stateId === other.stateId
            );
        })
    );
}

function areAgentTargetStatesEqual(first: AgentTargetState | null, second: AgentTargetState) {
    return Boolean(
        first &&
            first.status === second.status &&
            first.target === second.target &&
            first.label === second.label &&
            first.skillsDir === second.skillsDir &&
            first.message === second.message &&
            areStringArraysEqual(first.sourceDirs ?? [], second.sourceDirs ?? []) &&
            areStringArraysEqual(first.extraSkillDirs ?? [], second.extraSkillDirs ?? []) &&
            areStringArraysEqual(first.sourceWarnings ?? [], second.sourceWarnings ?? []) &&
            areStringArraysEqual(first.installedSkillIds, second.installedSkillIds) &&
            areStringArraysEqual(first.customSkillIds ?? [], second.customSkillIds ?? []) &&
            areUserInstalledSkillsEqual(first.userInstalledSkills, second.userInstalledSkills) &&
            areUserInstalledSkillsEqual(first.archivedUserInstalledSkills, second.archivedUserInstalledSkills) &&
            areStringArraysEqual(first.standardPaths, second.standardPaths),
    );
}

function matchesUserInstalledSkill(skill: UserInstalledSkill, query: string) {
    if (!query) {
        return true;
    }

    return normalizeSearch([skill.name, skill.description ?? '', skill.sourceRepo ?? '', skill.sourceDir ?? ''].join(' ')).includes(query);
}

function HighlightedText({ query, text }: { query: string; text: string }) {
    const trimmedQuery = query.trim();

    if (!trimmedQuery) {
        return <>{text}</>;
    }

    const matcher = new RegExp(`(${escapeRegExp(trimmedQuery)})`, 'gi');
    const parts = text.split(matcher);
    const normalizedQuery = trimmedQuery.toLowerCase();

    return (
        <>
            {parts.map((part, index) =>
                part.toLowerCase() === normalizedQuery ? (
                    <mark className="search-highlight" key={`${part}-${index}`}>
                        {part}
                    </mark>
                ) : (
                    <span key={`${part}-${index}`}>{part}</span>
                ),
            )}
        </>
    );
}

async function copyTextToClipboard(text: string) {
    if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return;
    }

    const textArea = document.createElement('textarea');
    textArea.value = text;
    textArea.setAttribute('readonly', '');
    textArea.style.position = 'fixed';
    textArea.style.left = '-9999px';
    textArea.style.top = '0';
    document.body.appendChild(textArea);
    textArea.select();

    const copied = document.execCommand('copy');
    document.body.removeChild(textArea);

    if (!copied) {
        throw new Error('Clipboard copy failed');
    }
}

export function VaultApp() {
    const [query, setQuery] = useState('');
    const [debouncedQuery, setDebouncedQuery] = useState('');
    const [selectedRequiredApps, setSelectedRequiredApps] = useState<string[]>([]);
    const [selectedTags, setSelectedTags] = useState<string[]>([]);
    const [viewMode, setViewMode] = useState<ViewMode>('cards');
    const [sortMode, setSortMode] = useState<SortMode>('source-asc');
    const [showEnabledOnly, setShowEnabledOnly] = useState(false);
    const [showFavoritesOnly, setShowFavoritesOnly] = useState(false);
    const [enabledSkillIds, setEnabledSkillIds] = useState<Set<string>>(() => new Set());
    const [userSkillState, setUserSkillState] = useState<UserSkillState>(EMPTY_USER_SKILL_STATE);
    const [classificationEditorId, setClassificationEditorId] = useState<string | null>(null);
    const [customSkills, setCustomSkills] = useState<CustomSkill[]>([]);
    const [customSkillDraft, setCustomSkillDraft] = useState<CustomSkillDraft | null>(null);
    const [customSkillEditorBusy, setCustomSkillEditorBusy] = useState(false);
    const [customSkillDeleteConfirmOpen, setCustomSkillDeleteConfirmOpen] = useState(false);
    const [customSkillBusyIds, setCustomSkillBusyIds] = useState<Set<string>>(() => new Set());
    const [editingNoteSkillIds, setEditingNoteSkillIds] = useState<Set<string>>(() => new Set());
    const [skillMarkdownModal, setSkillMarkdownModal] = useState<SkillMarkdownModalState | null>(null);
    const [runtimeReady, setRuntimeReady] = useState(false);
    const [desktopRuntime, setDesktopRuntime] = useState(false);
    const [appVersion, setAppVersion] = useState<string | null>(null);
    const [selectedAgentTarget, setSelectedAgentTarget] = useState<AgentTargetId>('codex');
    const [agentTargetStates, setAgentTargetStates] = useState<Record<AgentTargetId, AgentTargetState | null>>({
        codex: null,
        claude: null,
        cursor: null,
        'github-copilot': null,
        opencode: null,
        antigravity: null,
        other: null,
    });
    const selectedAgentTargetRef = useRef<AgentTargetId>('codex');
    const agentTargetStatesRef = useRef(agentTargetStates);
    const [sourcesOpen, setSourcesOpen] = useState(false);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [userInstalledSkillBusyIds, setUserInstalledSkillBusyIds] = useState<Set<string>>(() => new Set());
    const [themeMode, setThemeMode] = useState<ThemeMode>('light');
    const [searchFilterOverflowOpen, setSearchFilterOverflowOpen] = useState(false);
    const [visibleSearchFilterCount, setVisibleSearchFilterCount] = useState(Number.POSITIVE_INFINITY);
    const [requiredAppDropdownOpen, setRequiredAppDropdownOpen] = useState(false);
    const [requiredAppQuery, setRequiredAppQuery] = useState('');
    const [sortDropdownOpen, setSortDropdownOpen] = useState(false);
    const [tagDropdownOpen, setTagDropdownOpen] = useState(false);
    const [tagQuery, setTagQuery] = useState('');
    const [locale, setLocale] = useState<Locale>('en');
    const [preferencesLoaded, setPreferencesLoaded] = useState(false);
    const [showStartupLoader, setShowStartupLoader] = useState(true);
    const [startupLoaderExiting, setStartupLoaderExiting] = useState(false);
    const [startupLoaderMinimumElapsed, setStartupLoaderMinimumElapsed] = useState(false);
    const [startupLoaderMaximumElapsed, setStartupLoaderMaximumElapsed] = useState(false);
    const [startupLoaderFirstRenderReady, setStartupLoaderFirstRenderReady] = useState(false);
    const [startupLoaderRenderSettled, setStartupLoaderRenderSettled] = useState(false);
    const [toastQueue, setToastQueue] = useState<ToastQueueState<Toast>>({
        visible: [],
        queued: [],
    });
    const [exitingToastIds, setExitingToastIds] = useState<Set<string>>(() => new Set());
    const [usedUndoKeys, setUsedUndoKeys] = useState<Set<string>>(() => new Set());
    const searchBoxRef = useRef<HTMLLabelElement | null>(null);
    const searchOverflowRef = useRef<HTMLDivElement | null>(null);
    const searchChipMeasureRef = useRef<HTMLDivElement | null>(null);
    const requiredAppDropdownRef = useRef<HTMLDivElement | null>(null);
    const sortDropdownRef = useRef<HTMLDivElement | null>(null);
    const tagDropdownRef = useRef<HTMLDivElement | null>(null);
    const contentScrollRef = useRef<HTMLDivElement | null>(null);
    const toastRegionRef = useRef<HTMLDivElement | null>(null);
    const toastPositions = useRef(new Map<string, DOMRect>());
    const toastIdCounter = useRef(0);
    const toastRemovalTimers = useRef(new Map<string, number>());
    const autoDismissTimer = useRef<number | null>(null);
    const startupLoaderExitStartedRef = useRef(false);
    const userSkillStateRef = useRef<UserSkillState>(EMPTY_USER_SKILL_STATE);
    const text = uiText[locale];
    const browserRuntimeBlocked = runtimeReady && !desktopRuntime;
    const protectedChromeVisible = desktopRuntime && runtimeReady;
    const toolbarRef = useToolbarLayout(protectedChromeVisible);
    const agentTargetLabels = useMemo<Record<AgentTargetId, string>>(
        () => ({
            codex: text.targetCodex,
            claude: text.targetClaude,
            cursor: text.targetCursor,
            'github-copilot': text.targetGithubCopilot,
            opencode: text.targetOpenCode,
            antigravity: text.targetAntigravity,
            other: text.targetOther,
        }),
        [text],
    );
    const selectedAgentState = agentTargetStates[selectedAgentTarget];
    const managedEnabledSkillCount = enabledSkillIds.size;
    const customEnabledSkillCount = selectedAgentState?.customSkillIds?.length ?? 0;
    const userInstalledSkillCount = selectedAgentState?.userInstalledSkills?.length ?? 0;
    const enabledSkillCount = managedEnabledSkillCount + customEnabledSkillCount + userInstalledSkillCount;

    const addToast = useCallback((toast: Omit<Toast, 'id'>) => {
        toastIdCounter.current += 1;
        const nextToast = { ...toast, id: `toast-${toastIdCounter.current}` };
        setToastQueue((current) =>
            nextToast.dedupeKey ? upsertToast(current, nextToast) : enqueueToast(current, nextToast),
        );
    }, []);

    useEffect(() => {
        userSkillStateRef.current = userSkillState;
    }, [userSkillState]);

    useEffect(() => {
        if (query === debouncedQuery) {
            return;
        }

        const timeout = window.setTimeout(() => {
            setDebouncedQuery(query);
        }, CATALOG_SEARCH_DEBOUNCE_MS);

        return () => {
            window.clearTimeout(timeout);
        };
    }, [debouncedQuery, query]);

    useEffect(() => {
        let cancelled = false;

        if (!isTauriRuntime()) {
            return;
        }

        void import('@tauri-apps/api/core')
            .then(({ invoke }) => invoke<UserSkillState>('get_user_skill_state'))
            .then((state) => {
                if (!cancelled) {
                    const normalizedState = normalizeUserSkillState(state);
                    userSkillStateRef.current = normalizedState;
                    setUserSkillState(normalizedState);
                }
            })
            .catch(() => {
                if (!cancelled) {
                    userSkillStateRef.current = EMPTY_USER_SKILL_STATE;
                    setUserSkillState(EMPTY_USER_SKILL_STATE);
                }
            });

        return () => {
            cancelled = true;
        };
    }, []);

    const closeSettings = useCallback(() => {
        setSettingsOpen(false);
    }, []);

    const closeSkillMarkdownModal = useCallback(() => {
        setSkillMarkdownModal(null);
    }, []);

    const setSkillNoteEditorOpen = useCallback((skillId: string, open: boolean) => {
        setEditingNoteSkillIds((current) => {
            const next = new Set(current);
            if (open) {
                next.add(skillId);
            } else {
                next.delete(skillId);
            }
            return next;
        });
    }, []);

    const persistSkillNote = useCallback(
        (skillId: string, note: string) => {
            const limitedNote = limitUserSkillNote(note);

            if (!isTauriRuntime()) {
                return;
            }

            void import('@tauri-apps/api/core')
                .then(({ invoke }) =>
                    invoke<UserSkillState>('save_skill_note', {
                        note: limitedNote,
                        skillId,
                    }),
                )
                .then((state) => {
                    const normalizedState = normalizeUserSkillState(state);
                    userSkillStateRef.current = normalizedState;
                    setUserSkillState(normalizedState);
                })
                .catch(() => {
                    addToast({
                        dedupeKey: `skill-note:${skillId}:save-failed`,
                        kind: 'error',
                        title: text.userSkillStateSaveFailed,
                    });
                });
        },
        [addToast, text.userSkillStateSaveFailed],
    );

    const commitSkillNote = useCallback(
        (skillId: string, note: string) => {
            const limitedNote = limitUserSkillNote(note);

            setUserSkillState((current) => {
                const nextState = withUserSkillNote(current, skillId, limitedNote);
                userSkillStateRef.current = nextState;
                return nextState;
            });
            setSkillNoteEditorOpen(skillId, false);
            persistSkillNote(skillId, limitedNote);
        },
        [persistSkillNote, setSkillNoteEditorOpen],
    );

    const toggleFavoriteById = useCallback(
        (skillId: string) => {
            const nextFavorite = !userSkillStateRef.current.favoriteSkillIds.includes(skillId);
            const optimisticState = withUserSkillFavorite(userSkillStateRef.current, skillId, nextFavorite);

            userSkillStateRef.current = optimisticState;
            setUserSkillState(optimisticState);

            if (!isTauriRuntime()) {
                return;
            }

            void import('@tauri-apps/api/core')
                .then(({ invoke }) =>
                    invoke<UserSkillState>('set_skill_favorite', {
                        favorite: nextFavorite,
                        skillId,
                    }),
                )
                .then((state) => {
                    const normalizedState = normalizeUserSkillState(state);
                    userSkillStateRef.current = normalizedState;
                    setUserSkillState(normalizedState);
                })
                .catch(() => {
                    setUserSkillState((current) => {
                        const rollbackState = withUserSkillFavorite(current, skillId, !nextFavorite);
                        userSkillStateRef.current = rollbackState;
                        return rollbackState;
                    });
                    addToast({
                        dedupeKey: `skill-favorite:${skillId}:save-failed`,
                        kind: 'error',
                        title: text.userSkillStateSaveFailed,
                    });
                });
        },
        [addToast, text.userSkillStateSaveFailed],
    );

    const openUserInstalledSkillMarkdown = useCallback(
        (skill: DisplayedUserInstalledSkill) => {
            const stateId = userInstalledSkillStateId(selectedAgentTarget, skill);
            const modalSkill: SkillMarkdownSubject = {
                id: stateId,
                name: skill.name,
            };
            setSkillMarkdownModal({
                cached: true,
                markdown: '',
                skill: modalSkill,
                status: 'loading',
            });

            void import('@tauri-apps/api/core')
                .then(({ invoke }) =>
                    invoke<string>('get_user_installed_skill_markdown', {
                        request: { archived: skill.archived, skillId: skill.id, sourceDir: skill.sourceDir, target: selectedAgentTarget },
                    }),
                )
                .then((markdown) => {
                    setSkillMarkdownModal((current) =>
                        current?.skill.id === modalSkill.id
                            ? {
                                  cached: true,
                                  markdown,
                                  skill: modalSkill,
                                  status: 'ready',
                                  local: { target: selectedAgentTarget, sourceDir: skill.sourceDir, skillId: skill.id, archived: skill.archived },
                              }
                            : current,
                    );
                })
                .catch((error: unknown) => {
                    const message = error instanceof Error ? error.message : String(error || text.skillMarkdownLoadFailedMessage);
                    setSkillMarkdownModal((current) =>
                        current?.skill.id === modalSkill.id
                            ? {
                                  ...current,
                                  message,
                                  status: 'error',
                              }
                            : current,
                    );
                });
        },
        [selectedAgentTarget, text.skillMarkdownLoadFailedMessage],
    );

    const openUserInstalledSkillFolder = useCallback(
        (skill: DisplayedUserInstalledSkill) => {
            void import('@tauri-apps/api/core')
                .then(({ invoke }) =>
                    invoke('open_user_installed_skill_dir', {
                        request: { archived: skill.archived, skillId: skill.id, sourceDir: skill.sourceDir, target: selectedAgentTarget },
                    }),
                )
                .catch(() => {
                    addToast({
                        dedupeKey: `user-skill-folder:${selectedAgentTarget}:${skill.id}`,
                        kind: 'error',
                        message: text.openFolderFailedMessage,
                        title: text.openFolderFailed,
                    });
                });
        },
        [addToast, selectedAgentTarget, text.openFolderFailed, text.openFolderFailedMessage],
    );

    const toggleUserInstalledSkillFavorite = useCallback(
        (skill: DisplayedUserInstalledSkill) =>
            toggleFavoriteById(userInstalledSkillStateId(selectedAgentTarget, skill)),
        [selectedAgentTarget, toggleFavoriteById],
    );

    const applyAgentTargetState = useCallback((state: AgentTargetState, target = state.target) => {
        setAgentTargetStates((current) => {
            if (areAgentTargetStatesEqual(current[target], state)) {
                return current;
            }

            const next = {
                ...current,
                [target]: state,
            };
            agentTargetStatesRef.current = next;
            return next;
        });

        if (target === selectedAgentTargetRef.current) {
            const nextEnabledSkillIds = installedSkillSet(state.installedSkillIds);
            setEnabledSkillIds((current) =>
                areStringSetsEqual(current, nextEnabledSkillIds) ? current : nextEnabledSkillIds,
            );
        }
    }, []);

    const toggleUserInstalledSkill = useCallback(
        async (skill: DisplayedUserInstalledSkill) => {
            const target = selectedAgentTarget;
            const stateId = userInstalledSkillStateId(target, skill);
            if (userInstalledSkillBusyIds.has(stateId) || !desktopRuntime) {
                return;
            }
            setUserInstalledSkillBusyIds((current) => new Set(current).add(stateId));
            try {
                const { invoke } = await import('@tauri-apps/api/core');
                const state = await invoke<AgentTargetState>(
                    skill.archived ? 'restore_user_installed_skill' : 'archive_user_installed_skill',
                    { request: { archived: skill.archived, skillId: skill.id, sourceDir: skill.sourceDir, target } },
                );
                applyAgentTargetState(state, target);
                addToast({
                    dedupeKey: `user-skill-toggle:${target}:${skill.id}:${skill.archived ? 'restore' : 'archive'}`,
                    kind: 'success',
                    message: skill.archived
                        ? text.skillEnabledMessage(agentTargetLabels[target])
                        : text.skillDisabledMessage(agentTargetLabels[target]),
                    title: skill.archived ? text.skillEnabled : text.skillDisabled,
                });
            } catch (error) {
                addToast({
                    dedupeKey: `user-skill-toggle:${target}:${skill.id}:failed`,
                    kind: 'error',
                    message: String(error || text.skillActionFailedMessage),
                    title: skill.archived ? text.enableFailed : text.disableFailed,
                });
            } finally {
                setUserInstalledSkillBusyIds((current) => {
                    const next = new Set(current);
                    next.delete(stateId);
                    return next;
                });
            }
        },
        [
            addToast,
            agentTargetLabels,
            applyAgentTargetState,
            desktopRuntime,
            selectedAgentTarget,
            text,
            userInstalledSkillBusyIds,
        ],
    );

    const loadAgentTargetState = useCallback(
        async (target: AgentTargetId) => {
            const { invoke } = await import('@tauri-apps/api/core');
            const state = await invoke<AgentTargetState>('get_agent_target_state', { target });
            applyAgentTargetState(state, target);
            return state;
        },
        [applyAgentTargetState],
    );

    const loadCustomSkills = useCallback(async () => {
        const { invoke } = await import('@tauri-apps/api/core');
        const skills = await invoke<CustomSkill[]>('list_custom_skills');
        setCustomSkills(skills);
        return skills;
    }, []);

    useEffect(() => {
        if (!desktopRuntime) {
            return;
        }
        void import('@tauri-apps/api/core')
            .then(({ invoke }) => invoke<CustomSkill[]>('list_custom_skills'))
            .then((skills) => setCustomSkills(skills))
            .catch(() => {
                addToast({
                    dedupeKey: 'custom-skills:load-failed',
                    kind: 'error',
                    title: text.customSkillFailed,
                });
            });
    }, [addToast, desktopRuntime, text.customSkillFailed]);

    const refreshSelectedAgentSkillInventory = useCallback(async () => {
        if (!desktopRuntime) {
            return;
        }

        await loadAgentTargetState(selectedAgentTargetRef.current);
    }, [desktopRuntime, loadAgentTargetState]);

    useEffect(() => {
        if (!desktopRuntime) {
            return;
        }

        const refreshWhenVisible = () => {
            if (document.visibilityState === 'visible') {
                void Promise.allSettled([
                    refreshSelectedAgentSkillInventory(),
                    loadCustomSkills(),
                ]);
            }
        };

        window.addEventListener('focus', refreshWhenVisible);
        document.addEventListener('visibilitychange', refreshWhenVisible);

        return () => {
            window.removeEventListener('focus', refreshWhenVisible);
            document.removeEventListener('visibilitychange', refreshWhenVisible);
        };
    }, [desktopRuntime, loadCustomSkills, refreshSelectedAgentSkillInventory]);

    useEffect(() => {
        if (!desktopRuntime || !runtimeReady) {
            return;
        }

        void refreshSelectedAgentSkillInventory();
    }, [
        debouncedQuery,
        desktopRuntime,
        refreshSelectedAgentSkillInventory,
        runtimeReady,
        selectedRequiredApps,
        selectedTags,
        showEnabledOnly,
        showFavoritesOnly,
        sortMode,
    ]);

    const chooseAgentSkillsFolderForTarget = useCallback(
        async (target: AgentTargetId = selectedAgentTarget) => {
            if (!desktopRuntime) {
                return null;
            }

            try {
                const { invoke } = await import('@tauri-apps/api/core');
                const state = await invoke<AgentTargetState>('select_agent_target_dir', { target });
                applyAgentTargetState(state, target);

                if (state.status === 'found' && state.skillsDir) {
                    addToast({
                        dedupeKey: `${target}:path-selected`,
                        kind: 'success',
                        title: text.agentFolderSelected(agentTargetLabels[target]),
                        message: state.skillsDir || text.agentFolderSelectedMessage(agentTargetLabels[target]),
                    });
                    return state;
                }

                addToast({
                    dedupeKey: `${target}:path-missing`,
                    kind: 'warning',
                    title: text.agentFolderNotSelected(agentTargetLabels[target]),
                    message: state.message || text.agentFolderRequiredMessage(agentTargetLabels[target]),
                });
                return null;
            } catch {
                addToast({
                    dedupeKey: `${target}:path-error`,
                    kind: 'error',
                    title: text.folderSelectionFailed,
                    message: text.folderSelectionFailedMessage,
                });
                return null;
            }
        },
        [addToast, agentTargetLabels, applyAgentTargetState, desktopRuntime, selectedAgentTarget, text],
    );

    const promptForAgentSkillsFolder = useCallback(
        (
            target: AgentTargetId,
            options?: {
                dedupeKey?: string;
                kind?: ToastKind;
                message?: string;
                onSelected?: (state: AgentTargetState) => void | Promise<void>;
            },
        ) => {
            addToast({
                dedupeKey: options?.dedupeKey ?? `${target}:path-required`,
                kind: options?.kind ?? 'warning',
                title: text.agentFolderRequired(agentTargetLabels[target]),
                message: options?.message ?? text.agentFolderRequiredMessage(agentTargetLabels[target]),
                action: {
                    label: text.chooseFolder,
                    onClick: async () => {
                        const state = await chooseAgentSkillsFolderForTarget(target);
                        if (state?.status === 'found') {
                            await options?.onSelected?.(state);
                        }
                    },
                },
            });
        },
        [addToast, agentTargetLabels, chooseAgentSkillsFolderForTarget, text],
    );

    useEffect(() => {
        const minimumTimer = window.setTimeout(
            () => setStartupLoaderMinimumElapsed(true),
            STARTUP_LOADER_MIN_VISIBLE_MS,
        );
        const maximumTimer = window.setTimeout(
            () => setStartupLoaderMaximumElapsed(true),
            STARTUP_LOADER_MAX_VISIBLE_MS,
        );

        return () => {
            window.clearTimeout(minimumTimer);
            window.clearTimeout(maximumTimer);
        };
    }, []);

    useEffect(() => {
        syncDocumentLanguage(locale);
    }, [locale]);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            setThemeMode(resolveInitialThemeMode());

            const storedLocale =
                window.localStorage.getItem(LOCALE_STORAGE_KEY) ??
                window.localStorage.getItem(LEGACY_LOCALE_STORAGE_KEY);
            setLocale(isSupportedLocale(storedLocale) ? storedLocale : 'en');

            const storedAgentTarget =
                window.localStorage.getItem(AGENT_TARGET_STORAGE_KEY) ??
                window.localStorage.getItem(LEGACY_AGENT_TARGET_STORAGE_KEY);
            const nextAgentTarget = isAgentTargetId(storedAgentTarget) ? storedAgentTarget : 'codex';
            selectedAgentTargetRef.current = nextAgentTarget;
            setSelectedAgentTarget(nextAgentTarget);

            setPreferencesLoaded(true);
        }, 0);

        return () => window.clearTimeout(timer);
    }, []);

    const startupLoaderContentReady =
        browserRuntimeBlocked || (protectedChromeVisible && Boolean(selectedAgentState));

    useLayoutEffect(() => {
        if (!showStartupLoader || !startupLoaderContentReady || startupLoaderFirstRenderReady) {
            return undefined;
        }

        const readyFrame = window.requestAnimationFrame(() => setStartupLoaderFirstRenderReady(true));

        return () => window.cancelAnimationFrame(readyFrame);
    }, [showStartupLoader, startupLoaderContentReady, startupLoaderFirstRenderReady]);

    useEffect(() => {
        if (!showStartupLoader || !startupLoaderFirstRenderReady || startupLoaderRenderSettled) {
            return undefined;
        }

        const settleTimer = window.setTimeout(
            () => setStartupLoaderRenderSettled(true),
            STARTUP_LOADER_RENDER_SETTLE_MS,
        );

        return () => window.clearTimeout(settleTimer);
    }, [showStartupLoader, startupLoaderFirstRenderReady, startupLoaderRenderSettled]);

    useEffect(() => {
        const startupLoaderCanExit =
            startupLoaderMaximumElapsed || (startupLoaderMinimumElapsed && startupLoaderRenderSettled);

        if (!showStartupLoader || startupLoaderExitStartedRef.current || !startupLoaderCanExit) {
            return;
        }

        startupLoaderExitStartedRef.current = true;
        const exitTimer = window.setTimeout(() => {
            setStartupLoaderExiting(true);
        }, 0);

        return () => {
            window.clearTimeout(exitTimer);
        };
    }, [showStartupLoader, startupLoaderMaximumElapsed, startupLoaderMinimumElapsed, startupLoaderRenderSettled]);

    useEffect(() => {
        document.documentElement.lang = locale;
        if (preferencesLoaded) {
            window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
            window.localStorage.removeItem(LEGACY_LOCALE_STORAGE_KEY);
        }
    }, [locale, preferencesLoaded]);

    useEffect(() => {
        document.documentElement.dataset.theme = themeMode;
        if (preferencesLoaded) {
            window.localStorage.setItem(THEME_STORAGE_KEY, themeMode);
            window.localStorage.removeItem(LEGACY_THEME_STORAGE_KEY);
        }
    }, [themeMode, preferencesLoaded]);

    useEffect(() => {
        if (preferencesLoaded) {
            window.localStorage.setItem(AGENT_TARGET_STORAGE_KEY, selectedAgentTarget);
            window.localStorage.removeItem(LEGACY_AGENT_TARGET_STORAGE_KEY);
        }
    }, [preferencesLoaded, selectedAgentTarget]);

    useEffect(() => {
        if (!tagDropdownOpen && !requiredAppDropdownOpen && !sortDropdownOpen) {
            return;
        }

        const onPointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Node && tagDropdownRef.current?.contains(target)) {
                return;
            }
            if (target instanceof Node && requiredAppDropdownRef.current?.contains(target)) {
                return;
            }
            if (target instanceof Node && sortDropdownRef.current?.contains(target)) {
                return;
            }
            setTagDropdownOpen(false);
            setRequiredAppDropdownOpen(false);
            setSortDropdownOpen(false);
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setTagDropdownOpen(false);
                setRequiredAppDropdownOpen(false);
                setSortDropdownOpen(false);
            }
        };

        window.addEventListener('pointerdown', onPointerDown);
        window.addEventListener('keydown', onKeyDown);
        return () => {
            window.removeEventListener('pointerdown', onPointerDown);
            window.removeEventListener('keydown', onKeyDown);
        };
    }, [requiredAppDropdownOpen, sortDropdownOpen, tagDropdownOpen]);

    useEffect(() => {
        if (!settingsOpen) {
            return;
        }

        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                closeSettings();
            }
        };

        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [closeSettings, settingsOpen]);

    useEffect(() => {
        if (!isTauriRuntime()) {
            return;
        }

        let cancelled = false;
        void import('@tauri-apps/api/app')
            .then(({ getVersion }) => getVersion())
            .then((version) => {
                if (!cancelled) {
                    setAppVersion(version);
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setAppVersion(null);
                }
            });

        return () => {
            cancelled = true;
        };
    }, []);

    const dismissToast = useCallback((toastId: string) => {
        if (toastRemovalTimers.current.has(toastId)) {
            return;
        }

        setExitingToastIds((current) => new Set(current).add(toastId));
        const timer = window.setTimeout(() => {
            setToastQueue((current) => settleDismissedToast(current, toastId));
            setExitingToastIds((current) => {
                const next = new Set(current);
                next.delete(toastId);
                return next;
            });
            toastRemovalTimers.current.delete(toastId);
        }, 260);

        toastRemovalTimers.current.set(toastId, timer);
    }, []);

    useEffect(() => {
        if (autoDismissTimer.current) {
            window.clearTimeout(autoDismissTimer.current);
            autoDismissTimer.current = null;
        }

        const bottomToast = getBottomToast(toastQueue.visible, exitingToastIds);
        if (bottomToast) {
            autoDismissTimer.current = window.setTimeout(() => dismissToast(bottomToast.id), 4000);
        }

        return () => {
            if (autoDismissTimer.current) {
                window.clearTimeout(autoDismissTimer.current);
                autoDismissTimer.current = null;
            }
        };
    }, [dismissToast, exitingToastIds, toastQueue.visible]);

    useEffect(() => {
        const removalTimers = toastRemovalTimers.current;
        return () => {
            for (const timer of removalTimers.values()) {
                window.clearTimeout(timer);
            }
            if (autoDismissTimer.current) {
                window.clearTimeout(autoDismissTimer.current);
            }
        };
    }, []);

    useLayoutEffect(() => {
        const region = toastRegionRef.current;
        if (!region) {
            return;
        }

        const elements = Array.from(region.querySelectorAll<HTMLElement>('[data-toast-id]'));
        const previousPositions = toastPositions.current;
        const nextPositions = new Map<string, DOMRect>();
        const movedElements: Array<{ element: HTMLElement; deltaY: number }> = [];

        for (const element of elements) {
            const toastId = element.dataset.toastId;
            if (!toastId) {
                continue;
            }

            const nextRect = element.getBoundingClientRect();
            const previousRect = previousPositions.get(toastId);
            nextPositions.set(toastId, nextRect);

            if (!previousRect || exitingToastIds.has(toastId)) {
                continue;
            }

            const deltaY = previousRect.top - nextRect.top;
            if (Math.abs(deltaY) > 1) {
                movedElements.push({ deltaY, element });
            }
        }

        toastPositions.current = nextPositions;

        if (movedElements.length === 0) {
            return;
        }

        void import('animejs').then((mod) => {
            const animate = (mod as { animate?: (target: unknown, params: object) => void }).animate;

            for (const { deltaY, element } of movedElements) {
                animate?.(element, {
                    opacity: [0.96, 1],
                    translateY: [deltaY, 0],
                    duration: 360,
                    ease: 'outExpo',
                });
            }
        });
    }, [exitingToastIds, toastQueue.visible]);

    const copySkillMarkdown = useCallback(
        async (markdown: string, skillName: string) => {
            try {
                await copyTextToClipboard(markdown);
                addToast({
                    dedupeKey: `skill-markdown:copied:${skillName}`,
                    kind: 'success',
                    title: text.skillMarkdownCopied,
                    message: text.skillMarkdownCopiedMessage(skillName),
                });
            } catch {
                addToast({
                    dedupeKey: `skill-markdown:copy-failed:${skillName}`,
                    kind: 'error',
                    title: text.copyFailed,
                    message: text.skillMarkdownCopyFailedMessage,
                });
            }
        },
        [addToast, text],
    );

    const openExternalLink = useCallback(
        (url: string) => {
            if (!isTauriRuntime()) {
                return;
            }

            void import('@tauri-apps/api/core')
                .then(({ invoke }) => invoke('open_markdown_external_link', { url }))
                .catch(() => {
                    addToast({
                        dedupeKey: 'external-link-open-failed',
                        kind: 'error',
                        title: text.operationFailedMessage,
                    });
                });
        },
        [addToast, text.operationFailedMessage],
    );

    useEffect(() => {
        const desktop = isTauriRuntime();
        let cancelled = false;
        const timer = window.setTimeout(() => {
            setDesktopRuntime(desktop);
            if (!desktop) {
                setRuntimeReady(true);
                return;
            }

            void import('@tauri-apps/api/core')
                .then(({ invoke }) => invoke<AgentTargetState>('get_agent_target_state', { target: selectedAgentTarget }))
                .then((state) => {
                    if (!cancelled) applyAgentTargetState(state, selectedAgentTarget);
                })
                .catch(() => {
                    if (!cancelled) {
                        addToast({
                            dedupeKey: `${selectedAgentTarget}:state-error`,
                            kind: 'error',
                            title: text.folderSelectionFailed,
                            message: text.folderSelectionFailedMessage,
                        });
                    }
                })
                .finally(() => {
                    if (!cancelled) setRuntimeReady(true);
                });
        }, 0);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [addToast, applyAgentTargetState, selectedAgentTarget, text]);

    const selectAgentTarget = useCallback(
        async (target: AgentTargetId) => {
            selectedAgentTargetRef.current = target;
            setSelectedAgentTarget(target);

            if (!desktopRuntime) return;
            try {
                const state = await loadAgentTargetState(target);
                if (state.status === 'found') return;

                promptForAgentSkillsFolder(target, {
                    dedupeKey: `${target}:path-required`,
                    message: state.message || text.agentFolderRequiredMessage(agentTargetLabels[target]),
                });
            } catch {
                addToast({
                    dedupeKey: `${target}:state-error`,
                    kind: 'error',
                    title: text.folderSelectionFailed,
                    message: text.folderSelectionFailedMessage,
                });
            }
        },
        [addToast, agentTargetLabels, desktopRuntime, loadAgentTargetState, promptForAgentSkillsFolder, text],
    );

    const openAgentSkillsFolder = useCallback(async () => {
        if (!desktopRuntime) {
            return;
        }

        try {
            const { invoke } = await import('@tauri-apps/api/core');
            await invoke('open_agent_target_dir', { target: selectedAgentTarget });
        } catch (error) {
            if (isAgentSkillsFolderMissingError(error)) {
                promptForAgentSkillsFolder(selectedAgentTarget, {
                    dedupeKey: `${selectedAgentTarget}:path-required`,
                    message: text.agentFolderRequiredShort(agentTargetLabels[selectedAgentTarget]),
                    onSelected: async () => {
                        try {
                            const { invoke } = await import('@tauri-apps/api/core');
                            await invoke('open_agent_target_dir', { target: selectedAgentTarget });
                        } catch {
                            addToast({
                                dedupeKey: `${selectedAgentTarget}:open-error`,
                                kind: 'error',
                                title: text.openFolderFailed,
                                message: text.openFolderFailedMessage,
                            });
                        }
                    },
                });
                return;
            }

            addToast({
                dedupeKey: `${selectedAgentTarget}:open-error`,
                kind: 'error',
                title: text.openFolderFailed,
                message: text.openFolderFailedMessage,
            });
        }
    }, [addToast, agentTargetLabels, desktopRuntime, promptForAgentSkillsFolder, selectedAgentTarget, text]);

    const closeCustomSkillEditor = useCallback(() => {
        if (!customSkillEditorBusy) {
            setCustomSkillDeleteConfirmOpen(false);
            setCustomSkillDraft(null);
        }
    }, [customSkillEditorBusy]);

    useEffect(() => {
        if (!customSkillDraft || customSkillDeleteConfirmOpen) {
            return;
        }
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                closeCustomSkillEditor();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [closeCustomSkillEditor, customSkillDeleteConfirmOpen, customSkillDraft]);

    const openNewCustomSkill = useCallback(() => {
        setCustomSkillDeleteConfirmOpen(false);
        setCustomSkillDraft({
            name: '',
            description: '',
            markdown: '',
            references: [],
            pendingReferences: [],
        });
    }, []);

    const editCustomSkill = useCallback((skill: CustomSkill) => {
        setCustomSkillDeleteConfirmOpen(false);
        setCustomSkillDraft({
            id: skill.id,
            name: skill.name,
            description: skill.description ?? '',
            markdown: skill.markdown,
            references: skill.references ?? [],
            pendingReferences: [],
        });
    }, []);

    const confirmDeleteCustomSkill = useCallback(async () => {
        if (!customSkillDraft?.id || customSkillEditorBusy) {
            return;
        }
        const skillId = customSkillDraft.id;
        setCustomSkillEditorBusy(true);
        try {
            const { invoke } = await import('@tauri-apps/api/core');
            await invoke('delete_custom_skill', { skillId });
            await Promise.all([loadCustomSkills(), loadAgentTargetState(selectedAgentTargetRef.current)]);
            setAgentTargetStates((current) => {
                const next = { ...current };
                for (const target of AGENT_TARGET_IDS) {
                    const state = next[target];
                    if (state) {
                        next[target] = {
                            ...state,
                            customSkillIds: (state.customSkillIds ?? []).filter((id) => id !== skillId),
                        };
                    }
                }
                return next;
            });
            setCustomSkillDeleteConfirmOpen(false);
            setCustomSkillDraft(null);
            addToast({
                dedupeKey: `custom-skills:${skillId}:deleted`,
                kind: 'success',
                title: text.customSkillDeleted,
            });
        } catch (error) {
            addToast({
                dedupeKey: `custom-skills:${skillId}:delete-failed`,
                kind: 'error',
                title: text.customSkillDeleteFailed,
                message: error instanceof Error ? error.message : text.customSkillDeleteConfirmMessage,
            });
        } finally {
            setCustomSkillEditorBusy(false);
        }
    }, [addToast, customSkillDraft, customSkillEditorBusy, loadAgentTargetState, loadCustomSkills, text]);

    const importCustomSkill = useCallback(async () => {
        try {
            const { invoke } = await import('@tauri-apps/api/core');
            const skill = await invoke<CustomSkill | null>('pick_custom_skill_markdown');
            if (skill) {
                setCustomSkillDraft({
                    name: skill.name,
                    description: skill.description ?? '',
                    markdown: skill.markdown,
                    references: skill.references ?? [],
                    pendingReferences: [],
                });
            }
        } catch (error) {
            addToast({
                dedupeKey: 'custom-skills:import-failed',
                kind: 'error',
                title: text.customSkillFailed,
                message: error instanceof Error ? error.message : typeof error === 'string' ? error : text.customSkillFailed,
            });
        }
    }, [addToast, text.customSkillFailed]);

    const addCustomSkillReferences = useCallback(async () => {
        if (!customSkillDraft || customSkillEditorBusy) {
            return;
        }
        setCustomSkillEditorBusy(true);
        try {
            const { invoke } = await import('@tauri-apps/api/core');
            const picked = await invoke<PickedCustomSkillReference[]>('pick_custom_skill_references');
            if (picked.length === 0) {
                return;
            }
            setCustomSkillDraft((current) => {
                if (!current) {
                    return current;
                }
                const names = new Set(
                    [...current.references, ...current.pendingReferences].map((reference) =>
                        reference.name.toLocaleLowerCase(),
                    ),
                );
                const additions = picked.filter((reference) => {
                    const key = reference.name.toLocaleLowerCase();
                    if (names.has(key)) {
                        return false;
                    }
                    names.add(key);
                    return true;
                });
                return { ...current, pendingReferences: [...current.pendingReferences, ...additions] };
            });
        } catch (error) {
            addToast({
                dedupeKey: 'custom-skills:references-failed',
                kind: 'error',
                title: text.customSkillReferencesFailed,
                message: error instanceof Error ? error.message : typeof error === 'string' ? error : text.customSkillReferencesHelp,
            });
        } finally {
            setCustomSkillEditorBusy(false);
        }
    }, [addToast, customSkillDraft, customSkillEditorBusy, text]);

    const setCustomSkillInstallation = useCallback(
        async (skillId: string, target: AgentTargetId, installed: boolean) => {
            const { invoke } = await import('@tauri-apps/api/core');
            await invoke<InstallSkillResult>(
                installed ? 'install_custom_skill_for_target' : 'uninstall_custom_skill_for_target',
                { skillId, target },
            );
            await loadAgentTargetState(target);
        },
        [loadAgentTargetState],
    );

    const enableCustomSkillAfterFolderSelection = useCallback(
        async (skillId: string, target: AgentTargetId) => {
            try {
                await setCustomSkillInstallation(skillId, target, true);
            } catch (error) {
                addToast({
                    dedupeKey: `custom-skills:${skillId}:enable-failed`,
                    kind: 'error',
                    title: text.enableFailed,
                    message: error instanceof Error ? error.message : typeof error === 'string' ? error : text.customSkillFailed,
                });
            }
        },
        [addToast, setCustomSkillInstallation, text.customSkillFailed, text.enableFailed],
    );

    const saveCustomSkillDraft = useCallback(
        async (enableAfterSave: boolean) => {
            if (!customSkillDraft || customSkillEditorBusy) {
                return;
            }
            if (!isValidCustomSkillDraft(customSkillDraft)) {
                addToast({
                    dedupeKey: 'custom-skills:validation-failed',
                    kind: 'error',
                    title: text.customSkillFailed,
                    message: text.customSkillValidation,
                });
                return;
            }
            setCustomSkillEditorBusy(true);
            try {
                const { invoke } = await import('@tauri-apps/api/core');
                const saved = await invoke<CustomSkill>('save_custom_skill', {
                    request: {
                        id: customSkillDraft.id,
                        name: customSkillDraft.name,
                        description: customSkillDraft.description,
                        markdown: customSkillDraft.markdown,
                        referencePaths: customSkillDraft.pendingReferences.map((reference) => reference.path),
                    },
                });
                const target = selectedAgentTargetRef.current;
                const alreadyEnabled = agentTargetStatesRef.current[target]?.customSkillIds?.includes(saved.id) ?? false;
                await loadCustomSkills();
                setCustomSkillDraft(null);

                addToast({
                    dedupeKey: `custom-skills:${saved.id}:saved`,
                    kind: 'success',
                    title: text.customSkillSaved,
                });

                if (enableAfterSave || alreadyEnabled) {
                    try {
                        const targetState = agentTargetStatesRef.current[target];
                        if (targetState?.status === 'found' && targetState.skillsDir) {
                            await setCustomSkillInstallation(saved.id, target, true);
                        } else {
                            promptForAgentSkillsFolder(target, {
                                dedupeKey: `${target}:custom-skill-path-required`,
                                message: text.agentFolderRequiredMessage(agentTargetLabels[target]),
                                onSelected: () => enableCustomSkillAfterFolderSelection(saved.id, target),
                            });
                        }
                    } catch (error) {
                        addToast({
                            dedupeKey: `custom-skills:${saved.id}:enable-failed`,
                            kind: 'error',
                            title: text.enableFailed,
                            message: error instanceof Error ? error.message : typeof error === 'string' ? error : text.customSkillFailed,
                        });
                    }
                }
            } catch (error) {
                addToast({
                    dedupeKey: 'custom-skills:save-failed',
                    kind: 'error',
                    title: text.customSkillFailed,
                    message: error instanceof Error ? error.message : typeof error === 'string' ? error : text.customSkillFailed,
                });
            } finally {
                setCustomSkillEditorBusy(false);
            }
        },
        [
            addToast,
            agentTargetLabels,
            customSkillDraft,
            customSkillEditorBusy,
            enableCustomSkillAfterFolderSelection,
            loadCustomSkills,
            promptForAgentSkillsFolder,
            setCustomSkillInstallation,
            text,
        ],
    );

    const toggleCustomSkill = useCallback(
        async (skill: CustomSkill) => {
            if (customSkillBusyIds.has(skill.id)) {
                return;
            }
            const target = selectedAgentTargetRef.current;
            const state = agentTargetStatesRef.current[target];
            if (state?.status !== 'found' || !state.skillsDir) {
                promptForAgentSkillsFolder(target, {
                    dedupeKey: `${target}:custom-skill-path-required`,
                    message: text.agentFolderRequiredMessage(agentTargetLabels[target]),
                    onSelected: () => enableCustomSkillAfterFolderSelection(skill.id, target),
                });
                return;
            }
            const enabled = state.customSkillIds?.includes(skill.id) ?? false;
            setCustomSkillBusyIds((current) => new Set(current).add(skill.id));
            try {
                await setCustomSkillInstallation(skill.id, target, !enabled);
            } catch (error) {
                addToast({
                    dedupeKey: `custom-skills:${skill.id}:toggle-failed`,
                    kind: 'error',
                    title: text.customSkillFailed,
                    message: error instanceof Error ? error.message : typeof error === 'string' ? error : text.customSkillFailed,
                });
            } finally {
                setCustomSkillBusyIds((current) => {
                    const next = new Set(current);
                    next.delete(skill.id);
                    return next;
                });
            }
        },
        [
            addToast,
            agentTargetLabels,
            customSkillBusyIds,
            enableCustomSkillAfterFolderSelection,
            promptForAgentSkillsFolder,
            setCustomSkillInstallation,
            text,
        ],
    );

    const openCustomSkillFolder = useCallback(
        async (skill: CustomSkill) => {
            try {
                const { invoke } = await import('@tauri-apps/api/core');
                await invoke('open_custom_skill_dir', { skillId: skill.id });
            } catch {
                addToast({
                    dedupeKey: `custom-skills:${skill.id}:open-failed`,
                    kind: 'error',
                    title: text.openFolderFailed,
                });
            }
        },
        [addToast, text.openFolderFailed],
    );

    const toggleThemeMode = useCallback(() => {
        setThemeMode((current) => (current === 'light' ? 'dark' : 'light'));
    }, []);

    const classificationEntries = useMemo(() => {
        const entries = new Map<string, { name: string; value: SkillClassification }>();
        for (const skill of customSkills) {
            const id = `custom:${skill.id}`;
            entries.set(id, { name: skill.name, value: userSkillState.classifications?.[id] ?? classifySkill(skill) });
        }
        for (const skill of [...(selectedAgentState?.userInstalledSkills ?? []), ...(selectedAgentState?.archivedUserInstalledSkills ?? [])]) {
            const id = userInstalledSkillStateId(selectedAgentTarget, skill);
            entries.set(id, { name: skill.name, value: userSkillState.classifications?.[id] ?? classifySkill(skill) });
        }
        return entries;
    }, [customSkills, selectedAgentState?.userInstalledSkills, selectedAgentState?.archivedUserInstalledSkills, selectedAgentTarget, userSkillState.classifications]);
    const classifiedUserSkills = useMemo(() => [
        ...(selectedAgentState?.userInstalledSkills ?? []).map(skill => ({ ...skill, archived: false })),
        ...(selectedAgentState?.archivedUserInstalledSkills ?? []).map(skill => ({ ...skill, archived: true })),
    ].map(skill => ({ ...skill, classification: classificationEntries.get(userInstalledSkillStateId(selectedAgentTarget, skill))!.value })),
    [classificationEntries, selectedAgentState?.userInstalledSkills, selectedAgentState?.archivedUserInstalledSkills, selectedAgentTarget]);
    const customSkillIndex = useMemo(() => indexCustomSkills(customSkills.map(skill => {
        const value = classificationEntries.get(`custom:${skill.id}`)!.value;
        return { ...skill, metadata: { sourceRepo: '', sourcePath: '', ...skill.metadata, tags: value.tags, requiredApp: value.apps.join(', ') } };
    }), locale), [customSkills, classificationEntries, locale]);
    const classificationEditor = classificationEditorId ? classificationEntries.get(classificationEditorId) : undefined;
    const saveClassification = useCallback(async (classification: SkillClassification | null) => {
        if (!classificationEditorId) return;
        const { invoke } = await import('@tauri-apps/api/core');
        const state = normalizeUserSkillState(await invoke<UserSkillState>('set_skill_classification', { skillId: classificationEditorId, classification }));
        userSkillStateRef.current = state;
        setUserSkillState(state);
    }, [classificationEditorId]);
    const customEnabledIds = useMemo(() => new Set(selectedAgentState?.customSkillIds ?? []), [selectedAgentState?.customSkillIds]);
    const localFilterOptions = useMemo(() => {
        const skills = [...customSkillIndex.items.map(item => item.skill), ...classifiedUserSkills.map(skill => ({
            id: skill.id, name: skill.name, description: skill.description ?? '', sourceRepo: '', sourcePath: '', versionKey: 'local',
            tags: skill.classification.tags, requiredApp: skill.classification.apps.join(', '),
        }))];
        return { tags: getTagOptions(skills), requiredApps: getRequiredAppOptions(skills) };
    }, [customSkillIndex, classifiedUserSkills]);
    const tagOptions = localFilterOptions.tags;
    const requiredAppOptions = useMemo(
        () => [...new Set(localFilterOptions.requiredApps.map(canonicalAppName))].sort((a, b) => a.localeCompare(b)),
        [localFilterOptions.requiredApps],
    );
    const appSkillCounts = useMemo(() => countAppSkills([
        ...customSkillIndex.items.map(item => splitRequiredApps(item.skill.requiredApp)),
        ...classifiedUserSkills.map(skill => skill.classification.apps),
    ]), [customSkillIndex, classifiedUserSkills]);
    const deferredQuery = useDeferredValue(debouncedQuery);
    const normalizedDeferredQuery = useMemo(() => normalizeSearch(deferredQuery), [deferredQuery]);
    const collator = useMemo(
        () =>
            new Intl.Collator(intlLocaleFor(locale), {
                numeric: true,
                sensitivity: 'base',
            }),
        [locale],
    );
    const sortLabels: Record<SortMode, string> = {
        'disabled-first': text.sortDisabledFirst,
        'enabled-first': text.sortEnabledFirst,
        'name-asc': text.sortNameAsc,
        'name-desc': text.sortNameDesc,
        'source-asc': text.sortSourceAsc,
        'source-desc': text.sortSourceDesc,
    };
    const sortOptions = useMemo<Array<{ label: string; value: SortMode }>>(
        () => [
            { label: text.sortSourceAsc, value: 'source-asc' },
            { label: text.sortSourceDesc, value: 'source-desc' },
            { label: text.sortNameAsc, value: 'name-asc' },
            { label: text.sortNameDesc, value: 'name-desc' },
            { label: text.sortEnabledFirst, value: 'enabled-first' },
            { label: text.sortDisabledFirst, value: 'disabled-first' },
        ],
        [
            text.sortDisabledFirst,
            text.sortEnabledFirst,
            text.sortNameAsc,
            text.sortNameDesc,
            text.sortSourceAsc,
            text.sortSourceDesc,
        ],
    );
    const favoriteSkillIdSet = useMemo(
        () => new Set(userSkillState.favoriteSkillIds),
        [userSkillState.favoriteSkillIds],
    );
    const displayedUserInstalledSkills = useMemo(() => {
        return classifiedUserSkills
            .filter(skill => selectedTags.every(tag => skill.classification.tags.includes(tag)))
            .filter(skill => selectedRequiredApps.every(app => skill.classification.apps.includes(app)))
            .filter((skill) => !showEnabledOnly || !skill.archived)
            .filter(
                (skill) =>
                    !showFavoritesOnly ||
                    favoriteSkillIdSet.has(userInstalledSkillStateId(selectedAgentTarget, skill)),
            )
            .filter((skill) => matchesUserInstalledSkill(skill, normalizedDeferredQuery) ||
                [...skill.classification.tags, ...skill.classification.apps].join(' ').toLowerCase().includes(normalizedDeferredQuery))
            .sort((first, second) => collator.compare(first.name, second.name) || collator.compare(first.id, second.id));
    }, [
        collator,
        favoriteSkillIdSet,
        normalizedDeferredQuery,
        classifiedUserSkills,
        selectedAgentTarget,
        selectedRequiredApps,
        selectedTags,
        showEnabledOnly,
        showFavoritesOnly,
    ]);
    const displayedSkillList = useMemo<DisplayedUserSkillListItem[]>(() => {
        const userSkillsByStateId = new Map<string, DisplayedUserInstalledSkill>();
        const userSkillModels = displayedUserInstalledSkills.map((skill) => {
            const stateId = userInstalledSkillStateId(selectedAgentTarget, skill);
            const sourceLabel = skill.sourceDir || skill.sourceRepo?.trim() ||
                (skill.archived ? text.userSkillArchivedSource : text.userSkillInstalledSource);
            userSkillsByStateId.set(stateId, skill);
            return {
                id: stateId,
                name: skill.name,
                sourceRepo: sourceLabel,
                sourcePath: '',
                description: skill.description ?? '',
                tags: skill.classification.tags,
                requiredApp: skill.classification.apps.join(', '),
                versionKey: 'user-installed',
            } satisfies Skill;
        });
        const userItems: DisplayedUserSkillListItem[] = buildSkillIndex(userSkillModels, locale).map((indexedSkill) => ({
            indexedSkill,
            skill: userSkillsByStateId.get(indexedSkill.skill.id)!,
            stateId: indexedSkill.skill.id,
        }));
        const itemById = new Map(
            userItems.map((item) => [item.indexedSkill.skill.id, item] as const),
        );
        const unifiedEnabledSkillIds = new Set<string>();
        for (const item of userItems) {
            if (!item.skill.archived) {
                unifiedEnabledSkillIds.add(item.stateId);
            }
        }

        return sortIndexedSkills(
            userItems.map((item) => item.indexedSkill),
            { collator, enabledSkillIds: unifiedEnabledSkillIds, sortMode },
        ).map((indexedSkill) => itemById.get(indexedSkill.skill.id)!);
    }, [
        collator,
        displayedUserInstalledSkills,
        locale,
        selectedAgentTarget,
        sortMode,
        text.userSkillArchivedSource,
        text.userSkillInstalledSource,
    ]);
    const displayedCustomSkills = useMemo(() => selectCustomSkills(customSkillIndex, {
        query: normalizedDeferredQuery, tags: selectedTags, requiredApps: selectedRequiredApps,
        enabledIds: customEnabledIds, favoriteIds: favoriteSkillIdSet,
        enabledOnly: showEnabledOnly, favoritesOnly: showFavoritesOnly, sortMode, collator,
    }), [customSkillIndex, normalizedDeferredQuery, selectedTags, selectedRequiredApps,
        customEnabledIds, favoriteSkillIdSet, showEnabledOnly, showFavoritesOnly, sortMode, collator]);
    const visibleSkillCount = displayedCustomSkills.length + displayedUserInstalledSkills.length;
    const totalSkillCount =
        customSkills.length +
        (selectedAgentState?.userInstalledSkills?.length ?? 0) +
        (selectedAgentState?.archivedUserInstalledSkills?.length ?? 0);
    const skillRenderKey = useMemo(
        () =>
            [
                viewMode,
                locale,
                sortMode,
                normalizedDeferredQuery,
                selectedTags.join('\u0001'),
                selectedRequiredApps.join('\u0001'),
                showEnabledOnly ? enabledSkillCount : 'all-enabled',
                displayedUserInstalledSkills
                    .map((skill) => `${skill.archived ? 'archived' : 'active'}:${skill.id}`)
                    .join('\u0001'),
                displayedCustomSkills.map((skill) => skill.id).join('\u0001'),
                showFavoritesOnly ? favoriteSkillIdSet.size : 'all-favorites',
            ].join('\u0002'),
        [
            displayedUserInstalledSkills,
            displayedCustomSkills,
            enabledSkillCount,
            favoriteSkillIdSet.size,
            locale,
            normalizedDeferredQuery,
            selectedRequiredApps,
            selectedTags,
            showEnabledOnly,
            showFavoritesOnly,
            sortMode,
            viewMode,
        ],
    );

    useLayoutEffect(() => {
        const contentScroll = contentScrollRef.current;
        if (!contentScroll) {
            return;
        }

        contentScroll.scrollTop = 0;
    }, [skillRenderKey]);

    const visibleToasts = toastQueue.visible;
    const availableRequiredAppOptions = requiredAppOptions.filter((app) => !selectedRequiredApps.includes(app) && appMatchesQuery(app, requiredAppQuery));
    const showTagSearch = tagOptions.length > 10;
    const tagSearchTerm = showTagSearch ? normalizeSearch(tagQuery.trim()) : '';
    const availableTagOptions = tagOptions.filter((tag) => !selectedTags.includes(tag) &&
        (!tagSearchTerm || [tag, formatTagLabelForLocale(tag, locale)].some(label => normalizeSearch(label).includes(tagSearchTerm))));
    const selectedSearchFilters = useMemo<SearchFilterChip[]>(
        () => [
            ...selectedTags.map((tag) => ({
                id: `tag:${tag}`,
                label: formatTagLabelForLocale(tag, locale),
                type: 'tag' as const,
                value: tag,
            })),
            ...selectedRequiredApps.map((app) => ({
                id: `required-app:${app}`,
                label: app,
                type: 'required-app' as const,
                value: app,
            })),
        ],
        [locale, selectedRequiredApps, selectedTags],
    );
    const visibleSearchFilters = selectedSearchFilters.slice(0, visibleSearchFilterCount);
    const hiddenSearchFilters = selectedSearchFilters.slice(visibleSearchFilterCount);
    const hiddenSearchFilterCount = hiddenSearchFilters.length;
    const hasActiveResultFilter =
        query.trim().length > 0 || selectedSearchFilters.length > 0 || showEnabledOnly || showFavoritesOnly;
    const isSearchFilterOverflowOpen = searchFilterOverflowOpen && hiddenSearchFilterCount > 0;

    useLayoutEffect(() => {
        const searchBox = searchBoxRef.current;
        const measurer = searchChipMeasureRef.current;
        if (!searchBox || !measurer) {
            return;
        }

        const calculateVisibleCount = () => {
            const chipElements = Array.from(measurer.querySelectorAll<HTMLElement>('[data-search-chip-measure]'));
            const total = chipElements.length;
            if (total === 0) {
                setVisibleSearchFilterCount(Number.POSITIVE_INFINITY);
                return;
            }

            const chipWidths = chipElements.map((element) => Math.ceil(element.getBoundingClientRect().width));
            const searchIconReserve = 17 + SEARCH_FILTER_GAP_PX;
            const clearButtonReserve = query.trim() ? 28 + SEARCH_FILTER_GAP_PX : 0;
            const baseReserve = searchIconReserve + SEARCH_FILTER_INPUT_RESERVE_PX + clearButtonReserve;
            const available = Math.max(0, searchBox.clientWidth - baseReserve);
            const fullChipWidth = chipWidths.reduce(
                (totalWidth, width) => totalWidth + width + SEARCH_FILTER_GAP_PX,
                0,
            );

            if (fullChipWidth <= available) {
                setVisibleSearchFilterCount((current) =>
                    current === Number.POSITIVE_INFINITY ? current : Number.POSITIVE_INFINITY,
                );
                return;
            }

            let used = 0;
            let nextVisibleCount = 0;
            for (const width of chipWidths) {
                const nextUsed = used + width + SEARCH_FILTER_GAP_PX;
                if (nextUsed + SEARCH_FILTER_OVERFLOW_RESERVE_PX > available) {
                    break;
                }
                used = nextUsed;
                nextVisibleCount += 1;
            }

            setVisibleSearchFilterCount((current) => (current === nextVisibleCount ? current : nextVisibleCount));
        };

        calculateVisibleCount();
        const resizeObserver = new ResizeObserver(calculateVisibleCount);
        resizeObserver.observe(searchBox);

        return () => resizeObserver.disconnect();
    }, [locale, query, selectedSearchFilters]);

    useEffect(() => {
        if (!isSearchFilterOverflowOpen) {
            return;
        }

        const onPointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Node && searchOverflowRef.current?.contains(target)) {
                return;
            }
            if (target instanceof Node && searchBoxRef.current?.contains(target)) {
                return;
            }

            setSearchFilterOverflowOpen(false);
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setSearchFilterOverflowOpen(false);
            }
        };

        window.addEventListener('pointerdown', onPointerDown);
        window.addEventListener('keydown', onKeyDown);
        return () => {
            window.removeEventListener('pointerdown', onPointerDown);
            window.removeEventListener('keydown', onKeyDown);
        };
    }, [isSearchFilterOverflowOpen]);

    const addRequiredAppFilter = useCallback((app: string) => {
        if (!app) {
            return;
        }

        setSelectedRequiredApps((current) => (current.includes(app) ? current : [...current, app]));
    }, []);

    const removeRequiredAppFilter = useCallback((app: string) => {
        setSelectedRequiredApps((current) => current.filter((currentApp) => currentApp !== app));
    }, []);

    const addTagFilter = useCallback((tag: string) => {
        if (!tag) {
            return;
        }

        setSelectedTags((current) => (current.includes(tag) ? current : [...current, tag]));
    }, []);

    const removeTagFilter = useCallback((tag: string) => {
        setSelectedTags((current) => current.filter((currentTag) => currentTag !== tag));
    }, []);

    const removeSearchFilter = useCallback(
        (filter: SearchFilterChip) => {
            searchBoxRef.current?.querySelector('input')?.focus();
            if (filter.type === 'tag') {
                removeTagFilter(filter.value);
                return;
            }

            removeRequiredAppFilter(filter.value);
        },
        [removeRequiredAppFilter, removeTagFilter],
    );

    const removeLastSearchFilter = useCallback(() => {
        if (selectedRequiredApps.length > 0) {
            removeRequiredAppFilter(selectedRequiredApps[selectedRequiredApps.length - 1]);
            return;
        }

        if (selectedTags.length > 0) {
            removeTagFilter(selectedTags[selectedTags.length - 1]);
        }
    }, [removeRequiredAppFilter, removeTagFilter, selectedRequiredApps, selectedTags]);

    const handleSearchKeyDown = useCallback(
        (event: ReactKeyboardEvent<HTMLInputElement>) => {
            if (event.nativeEvent.isComposing) return;
            if ((event.key === 'Enter' || event.key === ',') && query.trim()) {
                const tag = tagOptions.find(value => [value, formatTagLabelForLocale(value, locale)].some(label => normalizeSearch(label) === normalizeSearch(query.trim())));
                if (tag) { event.preventDefault(); addTagFilter(tag); setQuery(''); setDebouncedQuery(''); }
                return;
            }
            if (event.key !== 'Backspace' || query.length > 0) {
                return;
            }

            if (selectedRequiredApps.length === 0 && selectedTags.length === 0) {
                return;
            }

            event.preventDefault();
            removeLastSearchFilter();
        },
        [query, tagOptions, locale, addTagFilter, removeLastSearchFilter, selectedRequiredApps.length, selectedTags.length],
    );

    const clearSearch = useCallback(() => {
        setQuery('');
        setDebouncedQuery('');
        setSelectedRequiredApps([]);
        setSelectedTags([]);
        setSearchFilterOverflowOpen(false);
    }, []);

    const appShell = browserRuntimeBlocked ? (
        <DesktopRuntimeRequired hidden={showStartupLoader} text={text} />
    ) : (
        <div
            key="app-shell"
            className="vault-shell"
            aria-hidden={showStartupLoader ? true : undefined}
        >
            {protectedChromeVisible && (
                <header className="vault-toolbar" ref={toolbarRef}>
                    <div className="brand-lockup">
                        <h1 className="sr-only">Skillz Vault</h1>
                        <img className="brand-logo" src="/logo.svg" alt="Skillz Vault" />
                    </div>

                    {protectedChromeVisible && (
                        <div className="toolbar-controls">
                            <div className="toolbar-search-row">
                                <label className="search-box" ref={searchBoxRef}>
                                    <img src="/icons/search.svg" alt="" />
                                    <div className="search-chip-measurer" ref={searchChipMeasureRef} aria-hidden="true">
                                        {selectedSearchFilters.map((filter) => (
                                            <span className="search-tag-chip" data-search-chip-measure key={filter.id}>
                                                <span>{filter.label}</span>
                                                <img src="/icons/close-md.svg" alt="" />
                                            </span>
                                        ))}
                                    </div>
                                    <AnimatedFilterChips items={visibleSearchFilters} remove={removeSearchFilter} removeLabel={text.removeFilter} />
                                    {hiddenSearchFilterCount > 0 && (
                                        <button
                                            aria-expanded={isSearchFilterOverflowOpen}
                                            className="search-tag-chip search-overflow-chip"
                                            onClick={() => setSearchFilterOverflowOpen((current) => !current)}
                                            title={text.hiddenFilters(hiddenSearchFilterCount)}
                                            type="button"
                                        >
                                            <span>...</span>
                                        </button>
                                    )}
                                    <input
                                        aria-label={text.searchSkills}
                                        placeholder={selectedSearchFilters.length > 0 ? '' : text.searchPlaceholder}
                                        value={query}
                                        onChange={(event) => setQuery(event.target.value)}
                                        onKeyDown={handleSearchKeyDown}
                                    />
                                    {(query.trim() || selectedSearchFilters.length > 0) && (
                                        <button
                                            aria-label={text.clearSearch}
                                            className="search-clear-button"
                                            onClick={clearSearch}
                                            title={text.clearSearch}
                                            type="button"
                                        >
                                            <img src="/icons/close-md.svg" alt="" />
                                        </button>
                                    )}
                                </label>
                                {isSearchFilterOverflowOpen && (
                                    <div className="search-overflow-popover" ref={searchOverflowRef}>
                                        <img src="/icons/search.svg" alt="" />
                                        <div className="search-overflow-list">
                                            <AnimatedFilterChips items={selectedSearchFilters} remove={removeSearchFilter} removeLabel={text.removeFilter} />
                                        </div>
                                    </div>
                                )}
                                <div className="toolbar-actions">
                                    <button
                                        className="custom-skill-add-button custom-skill-add-button-desktop"
                                        onClick={openNewCustomSkill}
                                        type="button"
                                    >
                                        <span className="custom-skill-add-icon" aria-hidden="true" />
                                        <span>{text.customSkillAdd}</span>
                                    </button>
                                    <div className="view-toggle" aria-label={text.viewMode}>
                                        <button
                                            className={`icon-button ${viewMode === 'cards' ? 'is-active' : ''}`}
                                            type="button"
                                            onClick={() => setViewMode('cards')}
                                            title={text.cardView}
                                        >
                                            <img src="/icons/grid.svg" alt="" />
                                        </button>
                                        <button
                                            className={`icon-button ${viewMode === 'table' ? 'is-active' : ''}`}
                                            type="button"
                                            onClick={() => setViewMode('table')}
                                            title={text.tableView}
                                        >
                                            <img src="/icons/table.svg" alt="" />
                                        </button>
                                    </div>
                                </div>
                            </div>
                            <div className="toolbar-filter-row">
                                <div className="source-select tag-filter-select tag-dropdown" ref={tagDropdownRef}>
                                    <button
                                        aria-expanded={tagDropdownOpen}
                                        aria-label={text.filterByTag}
                                        className="tag-dropdown-trigger"
                                        onClick={() => {
                                            setRequiredAppDropdownOpen(false);
                                            setSortDropdownOpen(false);
                                            setTagQuery('');
                                            setTagDropdownOpen((current) => !current);
                                        }}
                                        type="button"
                                    >
                                        <img src="/icons/filter.svg" alt="" />
                                        <span className="tag-filter-label">{text.allTags}</span>
                                    </button>
                                    {tagDropdownOpen && (
                                        <div className={`tag-dropdown-menu ${showTagSearch ? 'app-filter-menu' : ''}`}>
                                            {showTagSearch && <input className="app-filter-search" type="search" autoFocus aria-label={text.searchTags} placeholder={text.searchTags}
                                                value={tagQuery} onChange={event => setTagQuery(event.target.value)}
                                                onKeyDown={event => {
                                                    if (event.key === 'ArrowDown') {
                                                        event.preventDefault();
                                                        (event.currentTarget.parentElement?.querySelector('[role="option"]') as HTMLElement | null)?.focus();
                                                    }
                                                    if (event.key === 'Escape') tagDropdownRef.current?.querySelector('button')?.focus();
                                                }} />}
                                            <div className="tag-dropdown-scroll" role="listbox" aria-label={text.filterByTag}>
                                                {availableTagOptions.length === 0 && <p className="filter-options-empty">{tagSearchTerm ? text.noMatchingTags : tagOptions.length ? text.allFilterOptionsSelected : text.noFilterOptions}</p>}
                                                {availableTagOptions.map((option) => (
                                                    <button
                                                        aria-selected={false}
                                                        className="tag-dropdown-option"
                                                        key={option}
                                                        onClick={() => {
                                                            addTagFilter(option);
                                                            setTagDropdownOpen(false);
                                                        }}
                                                        role="option"
                                                        type="button"
                                                    >
                                                        {formatTagLabelForLocale(option, locale)}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>
                                <div
                                    className="source-select tag-filter-select tag-dropdown"
                                    ref={requiredAppDropdownRef}
                                >
                                    <button
                                        aria-expanded={requiredAppDropdownOpen}
                                        aria-label={text.filterByRequiredApp}
                                        className="tag-dropdown-trigger"
                                        onClick={() => {
                                            setTagDropdownOpen(false);
                                            setSortDropdownOpen(false);
                                            setRequiredAppQuery('');
                                            setRequiredAppDropdownOpen((current) => !current);
                                        }}
                                        type="button"
                                    >
                                        <img src="/icons/files.svg" alt="" />
                                        <span className="tag-filter-label">{text.allRequiredApps}</span>
                                    </button>
                                    {requiredAppDropdownOpen && (
                                        <div
                                            className="tag-dropdown-menu app-filter-menu"
                                        >
                                            <input className="app-filter-search" type="search" autoFocus aria-label={text.searchApps} placeholder={text.searchApps}
                                                value={requiredAppQuery} onChange={event => setRequiredAppQuery(event.target.value)}
                                                onKeyDown={event => {
                                                    if (event.key === 'ArrowDown') {
                                                        event.preventDefault();
                                                        (event.currentTarget.parentElement?.querySelector('[role="option"]') as HTMLElement | null)?.focus();
                                                    }
                                                    if (event.key === 'Escape') requiredAppDropdownRef.current?.querySelector('button')?.focus();
                                                }} />
                                            <div className="tag-dropdown-scroll" role="listbox" aria-label={text.filterByRequiredApp}>
                                                {availableRequiredAppOptions.length === 0 && <p className="filter-options-empty">{requiredAppQuery.trim() ? text.noMatchingApps : requiredAppOptions.length ? text.allFilterOptionsSelected : text.noFilterOptions}</p>}
                                                {availableRequiredAppOptions.map((option) => (
                                                    <button
                                                        aria-selected={false}
                                                        aria-label={option}
                                                        aria-describedby={`app-skill-count-${encodeURIComponent(option)}`}
                                                        className="tag-dropdown-option app-filter-option"
                                                        key={option}
                                                        onClick={() => {
                                                            addRequiredAppFilter(option);
                                                            setRequiredAppDropdownOpen(false);
                                                        }}
                                                        role="option"
                                                        type="button"
                                                    >
                                                        <span>{option}</span>
                                                        <span className="app-filter-count" aria-hidden="true">{appSkillCounts.get(option) ?? 0}</span>
                                                        <span className="sr-only" id={`app-skill-count-${encodeURIComponent(option)}`}>{text.appSkillCount(appSkillCounts.get(option) ?? 0)}</span>
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>
                                <div
                                    className="source-select tag-filter-select tag-dropdown sort-select"
                                    ref={sortDropdownRef}
                                >
                                    <button
                                        aria-expanded={sortDropdownOpen}
                                        aria-label={text.sortBy}
                                        className="tag-dropdown-trigger"
                                        onClick={() => {
                                            setTagDropdownOpen(false);
                                            setRequiredAppDropdownOpen(false);
                                            setSortDropdownOpen((current) => !current);
                                        }}
                                        type="button"
                                    >
                                        <img src="/icons/table.svg" alt="" />
                                        <span className="tag-filter-label">{sortLabels[sortMode]}</span>
                                    </button>
                                    {sortDropdownOpen && (
                                        <div className="tag-dropdown-menu" role="listbox" aria-label={text.sortBy}>
                                            <div className="tag-dropdown-scroll">
                                                {sortOptions.map((option) => (
                                                    <button
                                                        aria-selected={option.value === sortMode}
                                                        className={`tag-dropdown-option ${option.value === sortMode ? 'is-selected' : ''}`}
                                                        key={option.value}
                                                        onClick={() => {
                                                            setSortMode(option.value);
                                                            setSortDropdownOpen(false);
                                                        }}
                                                        role="option"
                                                        type="button"
                                                    >
                                                        {option.label}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>
                                <button
                                    className="custom-skill-add-button custom-skill-add-button-mobile"
                                    onClick={openNewCustomSkill}
                                    type="button"
                                >
                                    <span className="custom-skill-add-icon" aria-hidden="true" />
                                    <span>{text.customSkillAdd}</span>
                                </button>
                                <div className="toolbar-filter-actions">
                                    <button
                                        aria-pressed={showEnabledOnly}
                                        className={`show-enabled-button ${showEnabledOnly ? 'is-active' : ''}`}
                                        onClick={() => setShowEnabledOnly((current) => !current)}
                                        title={text.showEnabled}
                                        type="button"
                                    >
                                        <img className="show-enabled-icon" src="/icons/switch-right.svg" alt="" />
                                        <span>{text.showEnabled}</span>
                                    </button>
                                    <button
                                        aria-pressed={showFavoritesOnly}
                                        className={`show-enabled-button show-favorite-button ${showFavoritesOnly ? 'is-active' : ''}`}
                                        onClick={() => setShowFavoritesOnly((current) => !current)}
                                        title={text.showFavorite}
                                        type="button"
                                    >
                                        <img className="show-enabled-icon" src="/icons/star-empty.svg" alt="" />
                                        <span className="button-label-long">{text.showFavorite}</span>
                                        <span className="button-label-short">{text.favorite}</span>
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}
                    {protectedChromeVisible && hasActiveResultFilter && (
                        <p className="toolbar-result-count">
                            {text.filteredSkillCount(visibleSkillCount, totalSkillCount)}
                        </p>
                    )}
                </header>
            )}

            <section className="vault-content">
                <div className="content-frame">
                    <div className="content-fade" ref={contentScrollRef}>
                        <div className="content-mask">
                            {displayedCustomSkills.length === 0 &&
                              displayedUserInstalledSkills.length === 0 ? (
                                <div className="empty-state">
                                    <div>
                                        <strong>{totalSkillCount === 0 ? text.emptyLibrary : text.noMatchingSkills}</strong>
                                        <p>{totalSkillCount === 0 ? text.emptyLibraryMessage : text.noMatchingSkillsMessage}</p>
                                        {totalSkillCount === 0 && (
                                            <button className="settings-secondary-button" onClick={openNewCustomSkill} type="button">
                                                {text.customSkillAdd}
                                            </button>
                                        )}
                                    </div>
                                </div>
                            ) : viewMode === 'cards' ? (
                                <>
                                    <CustomSkillList
                                            locale={locale}
                                            onEditClassification={setClassificationEditorId}
                                        viewMode={viewMode}
                                        notes={userSkillState.notes}
                                        favoriteIds={favoriteSkillIdSet}
                                        editingNoteIds={editingNoteSkillIds}
                                        onCommitNote={commitSkillNote}
                                        onSetNoteEditorOpen={setSkillNoteEditorOpen}
                                        onToggleFavorite={toggleFavoriteById}
                                        busyIds={customSkillBusyIds}
                                        enabledIds={customEnabledIds}
                                        onEdit={editCustomSkill}
                                        onOpenFolder={openCustomSkillFolder}
                                        onToggle={toggleCustomSkill}
                                        query={normalizedDeferredQuery}
                                        skills={displayedCustomSkills}
                                        scrollParentRef={contentScrollRef}
                                        text={text}
                                    />
                                    {displayedSkillList.length > 0 ? (
                                        <SkillCards
                                            onEditClassification={setClassificationEditorId}
                                            editingNoteSkillIds={editingNoteSkillIds}
                                            favoriteSkillIds={favoriteSkillIdSet}
                                            notes={userSkillState.notes}
                                            onCommitNote={commitSkillNote}
                                            onOpenUserFolder={openUserInstalledSkillFolder}
                                            onOpenUserMarkdown={openUserInstalledSkillMarkdown}
                                            onSetNoteEditorOpen={setSkillNoteEditorOpen}
                                            onToggleUser={toggleUserInstalledSkill}
                                            onToggleUserFavorite={toggleUserInstalledSkillFavorite}
                                            key={skillRenderKey}
                                            locale={locale}
                                            query={normalizedDeferredQuery}
                                            scrollParentRef={contentScrollRef}
                                            skills={displayedSkillList}
                                            text={text}
                                            userInstalledSkillBusyIds={userInstalledSkillBusyIds}
                                        />
                                    ) : null}
                                </>
                            ) : (
                                <>
                                    <CustomSkillList
                                            locale={locale}
                                            onEditClassification={setClassificationEditorId}
                                        viewMode={viewMode}
                                        notes={userSkillState.notes}
                                        favoriteIds={favoriteSkillIdSet}
                                        editingNoteIds={editingNoteSkillIds}
                                        onCommitNote={commitSkillNote}
                                        onSetNoteEditorOpen={setSkillNoteEditorOpen}
                                        onToggleFavorite={toggleFavoriteById}
                                        busyIds={customSkillBusyIds}
                                        enabledIds={customEnabledIds}
                                        onEdit={editCustomSkill}
                                        onOpenFolder={openCustomSkillFolder}
                                        onToggle={toggleCustomSkill}
                                        query={normalizedDeferredQuery}
                                        skills={displayedCustomSkills}
                                        scrollParentRef={contentScrollRef}
                                        text={text}
                                    />
                                    {displayedSkillList.length > 0 ? (
                                        <SkillTable
                                            locale={locale}
                                            onEditClassification={setClassificationEditorId}
                                            editingNoteSkillIds={editingNoteSkillIds}
                                            favoriteSkillIds={favoriteSkillIdSet}
                                            key={skillRenderKey}
                                            notes={userSkillState.notes}
                                            onCommitNote={commitSkillNote}
                                            onOpenUserFolder={openUserInstalledSkillFolder}
                                            onOpenUserMarkdown={openUserInstalledSkillMarkdown}
                                            onSetNoteEditorOpen={setSkillNoteEditorOpen}
                                            onToggleUser={toggleUserInstalledSkill}
                                            onToggleUserFavorite={toggleUserInstalledSkillFavorite}
                                            query={normalizedDeferredQuery}
                                            scrollParentRef={contentScrollRef}
                                            skills={displayedSkillList}
                                            text={text}
                                            userInstalledSkillBusyIds={userInstalledSkillBusyIds}
                                        />
                                    ) : null}
                                </>
                            )}
                        </div>
                    </div>
                </div>
            </section>

            <BottomStrip
                onChangeSkillsFolder={() => setSourcesOpen(true)}
                agentTargetLabels={agentTargetLabels}
                onOpenSkillsFolder={openAgentSkillsFolder}
                onSelectAgentTarget={selectAgentTarget}
                onToggleSettings={() => setSettingsOpen((current) => !current)}
                onToggleTheme={toggleThemeMode}
                enabledCount={enabledSkillCount}
                selectedAgentTarget={selectedAgentTarget}
                protectedControlsVisible={protectedChromeVisible}
                text={text}
                themeMode={themeMode}
            />

            {sourcesOpen && <SkillSourcesDialog
                state={selectedAgentState}
                label={agentTargetLabels[selectedAgentTarget]}
                text={text}
                onClose={() => setSourcesOpen(false)}
                onError={message => addToast({ kind: 'error', title: text.skillSourcesFailed, message, dedupeKey: `skill-sources:${selectedAgentTarget}:${message}` })}
                onOpen={async path => {
                    const { invoke } = await import('@tauri-apps/api/core');
                    await invoke('open_connected_skill_folder', { path });
                }}
                onAdd={async project => {
                    const { invoke } = await import('@tauri-apps/api/core');
                    const state = await invoke<AgentTargetState>('add_agent_skill_source', { target: selectedAgentTarget, project });
                    applyAgentTargetState(state, selectedAgentTarget);
                }}
                onRemove={async sourceDir => {
                    const { invoke } = await import('@tauri-apps/api/core');
                    const target = selectedAgentTarget;
                    const state = await invoke<AgentTargetState>('remove_agent_skill_source', { target, sourceDir });
                    applyAgentTargetState(state, target);
                    const undoKey = `source:${target}:${sourceDir}:${Date.now()}`;
                    let restoring = false;
                    addToast({
                        kind: 'info', title: text.skillSourceDisconnected,
                        message: `${agentTargetLabels[target]} · ${sourceDir}`,
                        dedupeKey: `source-disconnected:${target}:${sourceDir}`,
                        action: {
                            label: text.undo, disabledLabel: text.undoUsed, undoKey,
                            onClick: async () => {
                                if (restoring) return;
                                restoring = true;
                                setUsedUndoKeys(current => new Set(current).add(undoKey));
                                try {
                                    const restored = await invoke<AgentTargetState>('reconnect_agent_skill_source', { target, sourceDir });
                                    applyAgentTargetState(restored, target);
                                    addToast({ kind: 'success', title: text.skillSourceReconnected, message: sourceDir });
                                } catch (error) {
                                    setUsedUndoKeys(current => { const next = new Set(current); next.delete(undoKey); return next; });
                                    addToast({ kind: 'error', title: text.skillSourcesFailed, message: String(error) });
                                } finally { restoring = false; }
                            },
                        },
                    });
                }}
                onSelectDestination={async () => { await chooseAgentSkillsFolderForTarget(selectedAgentTarget); }}
                onRefresh={async () => { await refreshSelectedAgentSkillInventory(); }}
            />}

            {classificationEditor && classificationEditorId && <SkillClassificationEditor
                locale={locale}
                key={classificationEditorId}
                name={classificationEditor.name}
                value={classificationEditor.value}
                onSave={saveClassification}
                onClose={() => setClassificationEditorId(null)}
                text={text}
            />}

            {skillMarkdownModal && (
                <SkillMarkdownModal
                    key={skillMarkdownModal.skill.id}
                    modal={skillMarkdownModal}
                    onSave={async markdown => {
                        const local = skillMarkdownModal.local;
                        if (!local) return;
                        const { invoke } = await import('@tauri-apps/api/core');
                        const saved = await invoke<string>('save_user_installed_skill_markdown', {
                            request: { ...local, originalMarkdown: skillMarkdownModal.markdown, markdown },
                        });
                        setSkillMarkdownModal(current => current?.skill.id === skillMarkdownModal.skill.id ? { ...current, markdown: saved } : current);
                        await loadAgentTargetState(local.target);
                    }}
                    onClose={closeSkillMarkdownModal}
                    onCopyMarkdown={copySkillMarkdown}
                    onOpenExternalLink={openExternalLink}
                    text={text}
                />
            )}

            {customSkillDraft && (
                <CustomSkillEditor
                    busy={customSkillEditorBusy}
                    draft={customSkillDraft}
                    onChange={setCustomSkillDraft}
                    onClose={closeCustomSkillEditor}
                    onAddReferences={addCustomSkillReferences}
                    onImport={() => void importCustomSkill()}
                    onDelete={() => setCustomSkillDeleteConfirmOpen(true)}
                    onSave={(enableAfterSave) => void saveCustomSkillDraft(enableAfterSave)}
                    targetLabel={agentTargetLabels[selectedAgentTarget]}
                    text={text}
                />
            )}

            {customSkillDraft?.id && customSkillDeleteConfirmOpen && (
                <ConfirmDeleteCustomSkillDialog
                    busy={customSkillEditorBusy}
                    name={customSkillDraft.name}
                    onCancel={() => setCustomSkillDeleteConfirmOpen(false)}
                    onConfirm={() => void confirmDeleteCustomSkill()}
                    text={text}
                />
            )}

            {settingsOpen && (
                <div className="settings-backdrop" onMouseDown={closeSettings} role="presentation">
                    <SettingsPanel
                        appVersion={appVersion}
                        locale={locale}
                        onChangeLocale={setLocale}
                        onClose={closeSettings}
                        onOpenExternalLink={openExternalLink}
                        text={text}
                    />
                </div>
            )}

            <div className="toast-region" ref={toastRegionRef} aria-live="polite" aria-relevant="additions">
                {visibleToasts.map((toast) => (
                    <article
                        className={`vault-toast ${exitingToastIds.has(toast.id) ? 'is-exiting' : ''}`}
                        data-toast-id={toast.id}
                        key={toast.id}
                    >
                        <img src={toastIcons[toast.kind]} alt="" />
                        <div className="toast-copy">
                            <p className="toast-title">{toast.title}</p>
                            {toast.message ? <p className="toast-message">{toast.message}</p> : null}
                            {toast.action ? (
                                <button
                                    className="toast-action"
                                    disabled={toast.action.undoKey ? usedUndoKeys.has(toast.action.undoKey) : false}
                                    type="button"
                                    onClick={() => {
                                        if (!toast.action?.undoKey || !usedUndoKeys.has(toast.action.undoKey)) {
                                            void toast.action?.onClick();
                                        }
                                    }}
                                >
                                    {toast.action.undoKey && usedUndoKeys.has(toast.action.undoKey)
                                        ? (toast.action.disabledLabel ?? toast.action.label)
                                        : toast.action.label}
                                </button>
                            ) : null}
                        </div>
                        <button
                            className="toast-close"
                            type="button"
                            aria-label={text.dismissToast(toast.title)}
                            onClick={() => dismissToast(toast.id)}
                        >
                            <img src="/icons/close.svg" alt="" />
                        </button>
                    </article>
                ))}
            </div>
        </div>
    );

    return (
        <>
            {appShell}
            {showStartupLoader ? (
                <StartupLoader
                    key="startup-loader"
                    label={text.appLoading}
                    exiting={startupLoaderExiting}
                    onExitComplete={() => setShowStartupLoader(false)}
                />
            ) : null}
        </>
    );
}

function StartupLoader({
    exiting,
    label,
    onExitComplete,
}: {
    exiting: boolean;
    label: string;
    onExitComplete: () => void;
}) {
    return (
        <div
            className={`startup-loader ${exiting ? 'is-exiting' : ''}`}
            role="status"
            aria-label={label}
            onAnimationEnd={(event) => {
                if (exiting && event.currentTarget === event.target) {
                    onExitComplete();
                }
            }}
        >
            <CurvedLoop curveAmount={420} speed={1.35} />
        </div>
    );
}

function DesktopRuntimeRequired({ hidden, text }: { hidden: boolean; text: UiText }) {
    return (
        <section
            className="desktop-required-screen"
            aria-hidden={hidden ? true : undefined}
            aria-label={text.desktopRuntimeRequiredTitle}
        >
            <div className="desktop-required-panel">
                <img className="desktop-required-logo" src="/logo.svg" alt="Skillz Vault" />
                <p className="desktop-required-kicker">Skillz Vault</p>
                <h2>{text.desktopRuntimeRequiredTitle}</h2>
                <p>{text.desktopRuntimeRequiredMessage}</p>
                <p className="desktop-required-note">{text.desktopRuntimeRequiredHelp}</p>
            </div>
        </section>
    );
}

const authorProfiles = [
    { name: 'GitHub', icon: 'github', url: 'https://github.com/straytags' },
    { name: 'Telegram', icon: 'telegram', url: 'https://t.me/straytags' },
    { name: 'LinkedIn', icon: 'linkedin', url: 'https://www.linkedin.com/in/arsenii-romanovskii/' },
] as const;

function SettingsPanel({
    appVersion,
    locale,
    onChangeLocale,
    onClose,
    onOpenExternalLink,
    text,
}: {
    appVersion: string | null;
    locale: Locale;
    onChangeLocale: (locale: Locale) => void;
    onClose: () => void;
    onOpenExternalLink: (url: string) => void;
    text: UiText;
}) {
    const [noticesOpen, setNoticesOpen] = useState(false);
    const skillFolders = useConnectedSkillFolders();
    const noticesButton = useRef<HTMLButtonElement>(null);
    const closeNotices = useCallback(() => { setNoticesOpen(false); requestAnimationFrame(() => noticesButton.current?.focus()); }, []);
    if (noticesOpen) return <ThirdPartyLicensesDialog onClose={closeNotices} text={text} />;
    if (!skillFolders.folders && !skillFolders.failed) {
        return <p role="status" className="settings-loading-status">{text.settingsLoading}</p>;
    }

    return (
        <aside
            className="settings-panel"
            aria-label={text.settings}
            aria-modal="true"
            onMouseDown={(event) => event.stopPropagation()}
            role="dialog"
        >
            <div className="settings-panel-header">
                <div>
                    <h2>{text.settings}</h2>
                </div>
                <button
                    aria-label={text.closeSettings}
                    className="settings-close-button"
                    onClick={onClose}
                    type="button"
                >
                    <img src="/icons/close-md.svg" alt="" />
                </button>
            </div>
            <div className="settings-section settings-language-section">
                <div className="settings-row">
                    <span>{text.language}</span>
                    <MotionSelect
                        aria-label={text.language}
                        fitPanelHeight
                        onChange={(value) => onChangeLocale(value as Locale)}
                        value={locale}
                    >
                        {SUPPORTED_LOCALES.map((optionLocale) => (
                            <option key={optionLocale} value={optionLocale}>
                                {formatLocaleLabel(optionLocale, locale)}
                            </option>
                        ))}
                    </MotionSelect>
                </div>
            </div>
            <div className="settings-section">
                <p className="settings-kicker">{text.interface}</p>
                <div className="settings-row">
                    <span>{text.version}</span>
                    <strong>{appVersion ?? text.notAvailable}</strong>
                </div>
                    <div className="settings-row">
                        <span>{text.thirdPartyLicenses}</span>
                        <button ref={noticesButton} className="settings-text-action" type="button" aria-label={text.readThirdPartyLicenses} onClick={() => setNoticesOpen(true)}>{text.readLicenses}</button>
                    </div>
            </div>
            <div className="settings-section">
                <p className="settings-kicker">{text.skills}</p>
                <ConnectedSkillFolders text={text} {...skillFolders} />
            </div>
            <section className="settings-section" aria-labelledby="settings-author">
                <h3 className="settings-kicker" id="settings-author">{text.author}</h3>
                <div className="settings-row">
                    <strong>Straytags</strong>
                    <div className="settings-author-links">
                        {authorProfiles.map(({ name, icon, url }) => (
                            <a
                                key={name}
                                className="settings-author-link"
                                href={url}
                                aria-label={name}
                                title={name}
                                onClick={(event) => {
                                    event.preventDefault();
                                    onOpenExternalLink(url);
                                }}
                            >
                                <span
                                    aria-hidden="true"
                                    className="settings-author-icon"
                                    style={{ maskImage: `url("/icons/author/${icon}.svg")` }}
                                />
                            </a>
                        ))}
                    </div>
                </div>
            </section>
        </aside>
    );
}

function ConfirmDeleteCustomSkillDialog({
    busy,
    name,
    onCancel,
    onConfirm,
    text,
}: {
    busy: boolean;
    name: string;
    onCancel: () => void;
    onConfirm: () => void;
    text: UiText;
}) {
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !busy) {
                onCancel();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [busy, onCancel]);

    return (
        <div
            className="confirm-backdrop custom-skill-delete-confirm-backdrop"
            onMouseDown={() => {
                if (!busy) {
                    onCancel();
                }
            }}
            role="presentation"
        >
            <aside
                aria-labelledby="delete-custom-skill-title"
                aria-modal="true"
                className="confirm-dialog"
                onMouseDown={(event) => event.stopPropagation()}
                role="dialog"
            >
                <h2 id="delete-custom-skill-title">{text.customSkillDeleteConfirmTitle(name)}</h2>
                <p>{text.customSkillDeleteConfirmMessage}</p>
                <div className="confirm-actions">
                    <button className="confirm-secondary" disabled={busy} onClick={onCancel} type="button">
                        {text.cancel}
                    </button>
                    <button
                        autoFocus
                        className="confirm-danger"
                        disabled={busy}
                        onClick={onConfirm}
                        type="button"
                    >
                        {busy ? text.customSkillDeleting : text.customSkillDelete}
                    </button>
                </div>
            </aside>
        </div>
    );
}

type SkillToggleProps = {
    busy: boolean;
    enabled: boolean;
    label?: string;
    onClick: () => void;
    readOnly?: boolean;
    text: UiText;
};

function SkillToggle({ busy, enabled, label: explicitLabel, onClick, readOnly = false, text }: SkillToggleProps) {
    const label = explicitLabel ?? (readOnly
        ? 'Installed by user — managed outside Skillz Vault'
        : busy
          ? enabled
              ? text.removing
              : text.installing
          : enabled
            ? text.enabled
            : text.enable);

    return (
        <button
            aria-checked={enabled}
            aria-label={label}
            className={`skill-switch ${enabled ? 'is-enabled' : ''} ${readOnly ? 'is-readonly' : ''}`}
            disabled={busy || readOnly}
            onClick={onClick}
            role="switch"
            title={label}
            type="button"
        >
            <span className="skill-switch-track" aria-hidden="true">
                <span className="skill-switch-thumb" />
            </span>
        </button>
    );
}

type CustomSkillListProps = {
    locale: Locale;
    onEditClassification: (id: string) => void;
    busyIds: Set<string>;
    enabledIds: Set<string>;
    favoriteIds: Set<string>;
    editingNoteIds: Set<string>;
    notes: Record<string, string>;
    onCommitNote: (id: string, note: string) => void;
    onSetNoteEditorOpen: (id: string, open: boolean) => void;
    onToggleFavorite: (id: string) => void;
    onEdit: (skill: CustomSkill) => void;
    onOpenFolder: (skill: CustomSkill) => void | Promise<void>;
    onToggle: (skill: CustomSkill) => void | Promise<void>;
    query: string;
    skills: DisplayedCustomSkill[];
    scrollParentRef: RefObject<HTMLDivElement | null>;
    text: UiText;
    viewMode: ViewMode;
};

function CustomSkillList(props: CustomSkillListProps) {
    const listRef = useRef<HTMLDivElement | null>(null);
    const indexed = useMemo(() => props.skills.map(skill => ({ skill })), [props.skills]);
    const virtualWindow = useVirtualSkillWindow({
        containerRef: listRef,
        skills: indexed, scrollParentRef: props.scrollParentRef,
        estimateSize: props.viewMode === 'table' ? 150 : 215, itemGap: props.viewMode === 'table' ? 0 : 12, overscan: 5,
    });
    if (props.skills.length === 0) {
        return null;
    }
    const table = props.viewMode === 'table';
    return (
        <div className={table ? 'table-wrap custom-skill-grid' : 'custom-skill-grid'}>
            <div
                className={table ? 'skill-table' : 'skill-grid'}
                ref={listRef}
                style={{ paddingTop: virtualWindow.paddingTop, paddingBottom: virtualWindow.paddingBottom }}
                role={table ? 'table' : undefined}
                aria-label={table ? props.text.customSkillLocal : undefined}
            >
                {virtualWindow.items.map(({ indexedSkill: { skill } }) => (
                    <CustomSkillItem {...props} key={skill.id} skill={skill} measureRef={virtualWindow.getMeasureRef(skill.id)} />
                ))}
            </div>
        </div>
    );
}

function CustomSkillItem({
    skill, busyIds, enabledIds, favoriteIds, editingNoteIds, notes,
    onEditClassification, onCommitNote, onSetNoteEditorOpen, onToggleFavorite, onEdit, onOpenFolder, onToggle,
    query, text, viewMode, measureRef, locale,
}: CustomSkillListProps & { skill: DisplayedCustomSkill; measureRef: (element: HTMLElement | null) => void }) {
    const table = viewMode === 'table';
    const stateId = `custom:${skill.id}`;
    const note = notes[stateId] ?? '';
    const favorite = favoriteIds.has(stateId);
    const editingNote = editingNoteIds.has(stateId);
    return (
        <article
            ref={measureRef}
            className={table ? 'skill-row custom-skill-row' : 'skill-card custom-skill-card'}
            role={table ? 'row' : undefined}
        >
            <div className={table ? 'skill-row-meta' : 'skill-card-meta'} role={table ? 'cell' : undefined}>
                <h2 className={table ? 'table-name' : 'skill-title'}>
                    <HighlightedText query={query} text={skill.name} />
                </h2>
                <p className="skill-source skill-source-card">{skill.metadata?.sourceRepo || text.customSkillLocal}</p>
                <div className="skill-card-actions">
                    <button
                        aria-label={text.customSkillEdit}
                        className="skill-card-icon-button"
                        onClick={() => onEdit(skill)}
                        title={text.customSkillEdit}
                        type="button"
                    >
                        <img src="/icons/note-edit.svg" alt="" />
                    </button>
                    <button
                        aria-label={text.openFolder}
                        className="skill-card-icon-button"
                        onClick={() => void onOpenFolder(skill)}
                        title={text.openFolder}
                        type="button"
                    >
                        <img src="/icons/folder-search.svg" alt="" />
                    </button>
                    <button
                        aria-label={note ? text.editNote : text.addNote}
                        aria-pressed={editingNote}
                        className={`skill-card-icon-button ${editingNote ? 'is-active' : ''}`}
                        onClick={() => onSetNoteEditorOpen(stateId, !editingNote)}
                        title={note ? text.editNote : text.addNote}
                        type="button"
                    >
                        <img src="/icons/note-edit.svg" alt="" />
                    </button>
                    <button
                        aria-label={favorite ? text.unfavoriteSkill : text.favoriteSkill}
                        aria-pressed={favorite}
                        className={`skill-card-icon-button ${favorite ? 'is-active' : ''}`}
                        onClick={() => onToggleFavorite(stateId)}
                        title={favorite ? text.unfavoriteSkill : text.favoriteSkill}
                        type="button"
                    >
                        <img
                            className={favorite ? 'favorite-star-icon' : undefined}
                            src={favorite ? '/icons/star.svg' : '/icons/star-empty.svg'}
                            alt=""
                        />
                    </button>
                </div>
            </div>
            <div className={table ? 'table-description' : 'skill-card-body'} role={table ? 'cell' : undefined}>
                {skill.displayDescription ? <p className="skill-description"><HighlightedText query={query} text={skill.displayDescription} /></p> : null}
                <SkillClassificationSummary value={{ tags: skill.metadata?.tags ?? [], apps: splitRequiredApps(skill.metadata?.requiredApp) }} onEdit={() => onEditClassification(stateId)} text={text} locale={locale} />
                {editingNote ? (
                    <SkillNoteEditor initialNote={note} onCommit={(nextNote) => onCommitNote(stateId, nextNote)} text={text} />
                ) : note.trim() ? (
                    <button
                        className="skill-note-view"
                        onClick={() => onSetNoteEditorOpen(stateId, true)}
                        title={text.editNote}
                        type="button"
                    >
                        <span className="skill-meta-label">{text.note}</span>
                        <SkillNoteView note={note} text={text} />
                    </button>
                ) : null}
            </div>
            <div className={table ? 'skill-row-action' : undefined} role={table ? 'cell' : undefined}>
                <SkillToggle
                    busy={busyIds.has(skill.id)}
                    enabled={enabledIds.has(skill.id)}
                    onClick={() => void onToggle(skill)}
                    text={text}
                />
            </div>
        </article>
    );
}


function CustomSkillEditor({
    busy,
    draft,
    onAddReferences,
    onChange,
    onClose,
    onDelete,
    onImport,
    onSave,
    targetLabel,
    text,
}: {
    busy: boolean;
    draft: CustomSkillDraft;
    onAddReferences: () => void | Promise<void>;
    onChange: (draft: CustomSkillDraft) => void;
    onClose: () => void;
    onDelete: () => void;
    onImport: () => void;
    onSave: (enableAfterSave: boolean) => void;
    targetLabel: string;
    text: UiText;
}) {
    const markdownParts = splitSkillMarkdownFrontmatter(draft.markdown);
    const markdownBody = markdownParts.body;
    const handleNameChange = useCallback(
        (event: ReactChangeEvent<HTMLInputElement>) => onChange({ ...draft, name: limitCustomSkillField(event.target.value, CUSTOM_SKILL_LIMITS.name) }),
        [draft, onChange],
    );
    const handleDescriptionChange = useCallback(
        (event: ReactChangeEvent<HTMLInputElement>) => onChange({ ...draft, description: limitCustomSkillField(event.target.value, CUSTOM_SKILL_LIMITS.description) }),
        [draft, onChange],
    );
    const handleMarkdownChange = useCallback(
        (event: ReactChangeEvent<HTMLTextAreaElement>) => onChange({ ...draft, markdown: event.target.value }),
        [draft, onChange],
    );
    const handleRemovePendingReference = useCallback(
        (event: ReactMouseEvent<HTMLButtonElement>) => {
            const path = event.currentTarget.dataset.referencePath;
            if (!path) {
                return;
            }
            onChange({
                ...draft,
                pendingReferences: draft.pendingReferences.filter((reference) => reference.path !== path),
            });
        },
        [draft, onChange],
    );
    const handleSave = useCallback(() => onSave(false), [onSave]);
    const handleSaveAndEnable = useCallback(() => onSave(true), [onSave]);
    const handleBackdropMouseDown = useCallback(
        (event: ReactMouseEvent<HTMLDivElement>) => {
            if (event.target === event.currentTarget) {
                onClose();
            }
        },
        [onClose],
    );

    return (
        <div className="custom-skill-editor-backdrop" onMouseDown={handleBackdropMouseDown} role="presentation">
            <aside
                aria-labelledby="custom-skill-editor-title"
                aria-modal="true"
                className="custom-skill-editor"
                role="dialog"
            >
                <header className="custom-skill-editor-header">
                    <div>
                        <h2 id="custom-skill-editor-title">
                            {draft.id ? text.customSkillEdit : text.customSkillAdd}
                        </h2>
                    </div>
                    <div className="custom-skill-editor-header-actions">
                        <button className="settings-secondary-button" disabled={busy} onClick={onImport} type="button">
                            <img src="/icons/download.svg" alt="" />
                            {text.customSkillImport}
                        </button>
                        <button
                            aria-label={text.closeSettings}
                            className="skill-markdown-close"
                            disabled={busy}
                            onClick={onClose}
                            type="button"
                        >
                            <img src="/icons/close-md.svg" alt="" />
                        </button>
                    </div>
                </header>
                <div className="custom-skill-editor-content">
                    <form className="custom-skill-form" onSubmit={(event) => event.preventDefault()}>
                        <label>
                            <span>{text.customSkillName}</span>
                            <span className="custom-skill-counted-field">
                                <input
                                    autoFocus
                                    disabled={busy}
                                    aria-label={text.customSkillName}
                                    aria-describedby="custom-skill-name-count"
                                    maxLength={CUSTOM_SKILL_LIMITS.name * 2}
                                    onChange={handleNameChange}
                                    placeholder={text.customSkillNamePlaceholder}
                                    value={draft.name}
                                />
                                <span className="custom-skill-field-count" id="custom-skill-name-count">{Array.from(draft.name).length}/{CUSTOM_SKILL_LIMITS.name}</span>
                            </span>
                        </label>
                        <label>
                            <span>{text.customSkillDescription}</span>
                            <span className="custom-skill-counted-field">
                                <input
                                    disabled={busy}
                                    aria-label={text.customSkillDescription}
                                    aria-describedby="custom-skill-description-count"
                                    maxLength={CUSTOM_SKILL_LIMITS.description * 2}
                                    onChange={handleDescriptionChange}
                                    placeholder={text.customSkillDescriptionPlaceholder}
                                    value={draft.description}
                                />
                                <span className="custom-skill-field-count" id="custom-skill-description-count">{Array.from(draft.description).length}/{CUSTOM_SKILL_LIMITS.description}</span>
                            </span>
                        </label>
                        <label className="custom-skill-markdown-field">
                            <span>{text.customSkillMarkdown}</span>
                            <textarea
                                aria-label={text.customSkillMarkdown}
                                disabled={busy}
                                onChange={handleMarkdownChange}
                                placeholder={text.customSkillMarkdownPlaceholder}
                                spellCheck={false}
                                value={draft.markdown}
                            />
                        </label>
                        <section className="custom-skill-references" aria-labelledby="custom-skill-references-title">
                            <div className="custom-skill-references-heading">
                                <div>
                                    <strong id="custom-skill-references-title">{text.customSkillReferences}</strong>
                                    <p>{text.customSkillReferencesHelp}</p>
                                </div>
                                <button
                                    className="settings-secondary-button custom-skill-reference-add"
                                    disabled={busy}
                                    onClick={onAddReferences}
                                    type="button"
                                >
                                    <span className="custom-skill-reference-upload-icon" aria-hidden="true" />
                                    {text.customSkillAddReferences}
                                </button>
                            </div>
                            {draft.references.length === 0 && draft.pendingReferences.length === 0 ? (
                                <p className="custom-skill-references-empty">{text.customSkillReferencesEmpty}</p>
                            ) : (
                                <ul className="custom-skill-reference-list">
                                    {draft.references.map((reference) => (
                                        <li key={`stored:${reference.name}`}>
                                            <span>{reference.name}</span>
                                            <small>{formatFileSize(reference.sizeBytes)}</small>
                                        </li>
                                    ))}
                                    {draft.pendingReferences.map((reference) => (
                                        <li className="is-pending" key={`pending:${reference.path}`}>
                                            <span>{reference.name}</span>
                                            <small>{formatFileSize(reference.sizeBytes)}</small>
                                            <button
                                                aria-label={text.customSkillRemoveReference(reference.name)}
                                                data-reference-path={reference.path}
                                                disabled={busy}
                                                onClick={handleRemovePendingReference}
                                                title={text.customSkillRemoveReference(reference.name)}
                                                type="button"
                                            >
                                                <img src="/icons/close-md.svg" alt="" />
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </section>
                    </form>
                    <section className="custom-skill-preview" aria-label={text.customSkillPreview}>
                        <p className="custom-skill-preview-title">{text.customSkillPreview}</p>
                        <div className="markdown-body">
                            {markdownBody.trim() ? (
                                <ReactMarkdown
                                    components={{
                                        a: ({ children }) => <span>{children}</span>,
                                        img: ({ alt }) => <span>{alt ? `[${alt}]` : '[image]'}</span>,
                                    }}
                                    remarkPlugins={[remarkGfm]}
                                >
                                    {markdownBody}
                                </ReactMarkdown>
                            ) : (
                                <p>{text.customSkillMarkdownPlaceholder}</p>
                            )}
                        </div>
                    </section>
                </div>
                <footer className="custom-skill-editor-footer">
                    {draft.id && (
                        <button
                            className="custom-skill-delete-button"
                            disabled={busy}
                            onClick={onDelete}
                            type="button"
                        >
                            {text.customSkillDelete}
                        </button>
                    )}
                    <button
                        className="settings-secondary-button custom-skill-cancel-button"
                        disabled={busy}
                        onClick={onClose}
                        type="button"
                    >
                        {text.cancel}
                    </button>
                    <button
                        className="settings-secondary-button custom-skill-save-button"
                        disabled={busy}
                        onClick={handleSave}
                        type="button"
                    >
                        {text.customSkillSave}
                    </button>
                    <button
                        className="settings-primary-button"
                        disabled={busy}
                        onClick={handleSaveAndEnable}
                        type="button"
                    >
                        {text.customSkillSaveAndEnable(targetLabel)}
                    </button>
                </footer>
            </aside>
        </div>
    );
}

function formatFileSize(sizeBytes: number) {
    if (sizeBytes < 1024) {
        return `${sizeBytes} B`;
    }
    if (sizeBytes < 1024 * 1024) {
        return `${Math.ceil(sizeBytes / 1024)} KB`;
    }
    return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

function UserInstalledSkillCardItem({
    locale,
    busy,
    editingNote,
    favorite,
    measureRef,
    note,
    onCommitNote,
    onEditClassification,
    onOpenFolder,
    onOpenMarkdown,
    onSetNoteEditorOpen,
    onToggle,
    onToggleFavorite,
    query,
    skill,
    stateId,
    text,
}: {
    locale: Locale;
    busy: boolean;
    editingNote: boolean;
    favorite: boolean;
    measureRef?: (element: HTMLElement | null) => void;
    note: string;
    onCommitNote: (skillId: string, note: string) => void;
    onEditClassification: (id: string) => void;
    onOpenFolder: (skill: DisplayedUserInstalledSkill) => void;
    onOpenMarkdown: (skill: DisplayedUserInstalledSkill) => void;
    onSetNoteEditorOpen: (skillId: string, open: boolean) => void;
    onToggle: (skill: DisplayedUserInstalledSkill) => void | Promise<void>;
    onToggleFavorite: (skill: DisplayedUserInstalledSkill) => void;
    query: string;
    skill: DisplayedUserInstalledSkill;
    stateId: string;
    text: UiText;
}) {
    const sourceLabel = skill.sourceDir || skill.sourceRepo?.trim() ||
        (skill.archived ? text.userSkillArchivedSource : text.userSkillInstalledSource);
    const favoriteIcon = favorite ? '/icons/star.svg' : '/icons/star-empty.svg';

    return (
        <article className="skill-card user-installed-skill-card" ref={measureRef}>
            <div className="skill-card-meta">
                <h2 className="skill-title">
                    <HighlightedText query={query} text={skill.name} />
                </h2>
                <div className="skill-card-attribution">
                    <p className="skill-source skill-source-card">
                        <HighlightedText query={query} text={sourceLabel} />
                    </p>
                </div>
                <div className="skill-card-actions">
                    <button
                        aria-label={note ? text.editNote : text.addNote}
                        aria-pressed={editingNote}
                        className={`skill-card-icon-button ${editingNote ? 'is-active' : ''}`}
                        onClick={() => onSetNoteEditorOpen(stateId, !editingNote)}
                        title={note ? text.editNote : text.addNote}
                        type="button"
                    >
                        <img src="/icons/note-edit.svg" alt="" />
                    </button>
                    <button
                        aria-label={text.openSkillMarkdown}
                        className="skill-card-icon-button"
                        onClick={() => onOpenMarkdown(skill)}
                        title={text.openSkillMarkdown}
                        type="button"
                    >
                        <img src="/icons/note-search.svg" alt="" />
                    </button>
                    <button
                        aria-label={text.openFolder}
                        className="skill-card-icon-button"
                        onClick={() => onOpenFolder(skill)}
                        title={text.openFolder}
                        type="button"
                    >
                        <img src="/icons/folder-search.svg" alt="" />
                    </button>
                    <button
                        aria-label={favorite ? text.unfavoriteSkill : text.favoriteSkill}
                        aria-pressed={favorite}
                        className={`skill-card-icon-button ${favorite ? 'is-active' : ''}`}
                        onClick={() => onToggleFavorite(skill)}
                        title={favorite ? text.unfavoriteSkill : text.favoriteSkill}
                        type="button"
                    >
                        <img className={favorite ? 'favorite-star-icon' : undefined} src={favoriteIcon} alt="" />
                    </button>
                </div>
            </div>
            <div className="skill-card-body">
                {skill.description ? (
                    <p className="skill-description">
                        <HighlightedText query={query} text={skill.description} />
                    </p>
                ) : null}
                <SkillClassificationSummary value={skill.classification} onEdit={() => onEditClassification(stateId)} text={text} locale={locale} />
                {editingNote ? (
                    <SkillNoteEditor
                        initialNote={note}
                        onCommit={(nextNote) => onCommitNote(stateId, nextNote)}
                        text={text}
                    />
                ) : note.trim() ? (
                    <button
                        className="skill-note-view"
                        onClick={() => onSetNoteEditorOpen(stateId, true)}
                        title={text.editNote}
                        type="button"
                    >
                        <span className="skill-meta-label">{text.note}</span>
                        <SkillNoteView note={note} text={text} />
                    </button>
                ) : null}
            </div>
            <SkillToggle
                busy={busy}
                enabled={!skill.archived}
                label={skill.archived ? text.userSkillRestore : text.userSkillArchive}
                onClick={() => void onToggle(skill)}
                text={text}
            />
        </article>
    );
}

function SkillMarkdownModal({
    modal,
    onClose,
    onSave,
    onCopyMarkdown,
    onOpenExternalLink,
    text,
}: {
    modal: SkillMarkdownModalState;
    onClose: () => void;
    onSave: (markdown: string) => Promise<void>;
    onCopyMarkdown: (markdown: string, skillName: string) => void | Promise<void>;
    onOpenExternalLink: (url: string) => void;
    text: UiText;
}) {
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [discardPrompt, setDiscardPrompt] = useState(false);
    const close = useCallback(() => {
        if (busy) return;
        if (editing && draft !== modal.markdown) { setDiscardPrompt(true); return; }
        onClose();
    }, [busy, draft, editing, modal.markdown, onClose]);
    useEffect(() => {
        const key = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, [close]);
    const save = async () => {
        setBusy(true); setError('');
        try { await onSave(draft); setEditing(false); }
        catch (error) { setError(String(error)); }
        finally { setBusy(false); }
    };
    const markdownParts = modal.status === 'ready' ? splitSkillMarkdownFrontmatter(modal.markdown) : null;

    return (
        <div
            className="skill-markdown-backdrop"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) {
                    close();
                }
            }}
            role="presentation"
        >
            <aside
                aria-labelledby="skill-markdown-title"
                aria-modal="true"
                className="skill-markdown-dialog"
                role="dialog"
            >
                <header className="skill-markdown-header">
                    <div>
                        <p>{text.skillMarkdownTitle}</p>
                        <h2 id="skill-markdown-title">{modal.skill.name}</h2>
                    </div>
                    <div className="skill-markdown-actions">
                        {modal.status === 'ready' && modal.local && !editing && <button type="button" className="local-skill-action" onClick={() => { setDraft(modal.markdown); setEditing(true); }}>{text.localSkillEdit}</button>}
                        {editing && <button type="button" className="local-skill-action" disabled={busy || !draft.trim()} onClick={() => void save()}>{text.customSkillSave}</button>}

                        {modal.status === 'ready' && !editing ? (
                            <button
                                aria-label={text.copySkillMarkdown}
                                className="skill-markdown-copy"
                                onClick={() => void onCopyMarkdown(modal.markdown, modal.skill.name)}
                                title={text.copySkillMarkdown}
                                type="button"
                            >
                                <img src="/icons/copy.svg" alt="" />
                            </button>
                        ) : null}
                        <button
                            aria-label={text.closeMarkdown}
                            className="skill-markdown-close"
                            onClick={close}
                            disabled={busy}
                            title={text.closeMarkdown}
                            type="button"
                        >
                            <img src="/icons/close-md.svg" alt="" />
                        </button>
                    </div>
                </header>

                {modal.message ? (
                    <p className={`skill-markdown-message ${modal.status === 'error' ? 'is-error' : ''}`}>
                        {modal.message}
                    </p>
                ) : null}

                {discardPrompt && <div className="local-skill-discard" role="alert">
                    <p>{text.localSkillUnsaved}</p>
                    <button type="button" onClick={() => setDiscardPrompt(false)}>{text.localSkillKeepEditing}</button>
                    <button type="button" onClick={onClose}>{text.localSkillDiscard}</button>
                </div>}
                {error && <p className="skill-markdown-message is-error" role="alert">{error}</p>}
                {modal.local?.sourceDir && <code className="local-skill-path">{modal.local.sourceDir} / {modal.local.skillId} / SKILL.md</code>}
                <div className="skill-markdown-content">
                    {editing && <label className="local-skill-editor">
                        <span>{text.localSkillEditHint}</span>
                        <textarea aria-label={text.localSkillEdit} value={draft} disabled={busy} spellCheck={false} onChange={event => setDraft(event.target.value)} />
                    </label>}
                    {modal.status === 'loading' ? (
                        <div className="skill-markdown-state" role="status">
                            {text.skillMarkdownLoading}
                        </div>
                    ) : null}
                    {modal.status === 'error' ? (
                        <div className="skill-markdown-state is-error" role="alert">
                            <strong>{text.skillMarkdownLoadFailed}</strong>
                            <span>{modal.message ?? text.skillMarkdownLoadFailedMessage}</span>
                        </div>
                    ) : null}
                    {modal.status === 'ready' && !editing ? (
                        <>
                            {markdownParts?.frontmatter ? (
                                <pre className="skill-markdown-frontmatter">
                                    <code>{markdownParts.frontmatter}</code>
                                </pre>
                            ) : null}
                            <div className="markdown-body">
                                <ReactMarkdown
                                    components={{
                                        a: ({ children, href }) => {
                                            const link = classifySkillMarkdownLink(href);
                                            return link.kind === 'external' ? (
                                                <button
                                                    className="skill-markdown-external-link"
                                                    onClick={() => onOpenExternalLink(link.href)}
                                                    type="button"
                                                >
                                                    {children}
                                                </button>
                                            ) : (
                                                <span>{children}</span>
                                            );
                                        },
                                    }}
                                    remarkPlugins={[remarkGfm]}
                                >
                                    {markdownParts?.body ?? modal.markdown}
                                </ReactMarkdown>
                            </div>
                        </>
                    ) : null}
                </div>
            </aside>
        </div>
    );
}

function SkillCards({
    editingNoteSkillIds,
    favoriteSkillIds,
    locale,
    notes,
    onCommitNote,
    onEditClassification,
    onOpenUserFolder,
    onOpenUserMarkdown,
    onSetNoteEditorOpen,
    onToggleUser,
    onToggleUserFavorite,
    query,
    skills,
    scrollParentRef,
    text,
    userInstalledSkillBusyIds,
}: {
    editingNoteSkillIds: Set<string>;
    favoriteSkillIds: Set<string>;
    locale: Locale;
    notes: Record<string, string>;
    onCommitNote: (skillId: string, note: string) => void;
    onEditClassification: (id: string) => void;
    onOpenUserFolder: (skill: DisplayedUserInstalledSkill) => void;
    onOpenUserMarkdown: (skill: DisplayedUserInstalledSkill) => void;
    onSetNoteEditorOpen: (skillId: string, open: boolean) => void;
    onToggleUser: (skill: DisplayedUserInstalledSkill) => void | Promise<void>;
    onToggleUserFavorite: (skill: DisplayedUserInstalledSkill) => void;
    query: string;
    skills: DisplayedUserSkillListItem[];
    scrollParentRef: RefObject<HTMLDivElement | null>;
    text: UiText;
    userInstalledSkillBusyIds: Set<string>;
}) {
    const listRef = useRef<HTMLDivElement | null>(null);
    const indexedSkills = useMemo(() => skills.map((item) => item.indexedSkill), [skills]);
    const itemById = useMemo(
        () => new Map(skills.map((item) => [item.indexedSkill.skill.id, item] as const)),
        [skills],
    );
    const virtualWindow = useVirtualSkillWindow({
        estimateSize: SKILL_CARD_ESTIMATED_HEIGHT,
        containerRef: listRef,
        itemGap: SKILL_CARD_GAP_PX,
        overscan: SKILL_VIRTUAL_OVERSCAN,
        scrollParentRef,
        skills: indexedSkills,
    });

    return (
        <div
            className="skill-grid"
            ref={listRef}
            style={{
                paddingBottom: virtualWindow.paddingBottom + SKILL_CARD_END_PADDING_PX,
                paddingTop: virtualWindow.paddingTop,
            }}
        >
            {virtualWindow.items.map(({ indexedSkill }) => {
                const { skill } = indexedSkill;
                const item = itemById.get(skill.id);

                if (!item) return null;
                return (
                    <UserInstalledSkillCardItem
                        locale={locale}
                        busy={userInstalledSkillBusyIds.has(item.stateId)}
                        editingNote={editingNoteSkillIds.has(item.stateId)}
                        favorite={favoriteSkillIds.has(item.stateId)}
                        key={item.stateId}
                        measureRef={virtualWindow.getMeasureRef(item.stateId)}
                        note={notes[item.stateId] ?? ''}
                        onCommitNote={onCommitNote}
                        onEditClassification={onEditClassification}
                        onOpenFolder={onOpenUserFolder}
                        onOpenMarkdown={onOpenUserMarkdown}
                        onSetNoteEditorOpen={onSetNoteEditorOpen}
                        onToggle={onToggleUser}
                        onToggleFavorite={onToggleUserFavorite}
                        query={query}
                        skill={item.skill}
                        stateId={item.stateId}
                        text={text}
                    />
                );
            })}
        </div>
    );
}

type SkillNoteScrollbarMetrics = {
    height: number;
    top: number;
    visible: boolean;
};

const EMPTY_SKILL_NOTE_SCROLLBAR_METRICS: SkillNoteScrollbarMetrics = {
    height: 0,
    top: 0,
    visible: false,
};

const SKILL_NOTE_SCROLLBAR_TRACK_PADDING = 8;
const SKILL_NOTE_SCROLLBAR_MIN_HEIGHT = 24;

function getSkillNoteScrollbarMetrics(element: HTMLElement | null): SkillNoteScrollbarMetrics {
    if (!element) {
        return EMPTY_SKILL_NOTE_SCROLLBAR_METRICS;
    }

    const scrollRange = element.scrollHeight - element.clientHeight;
    if (scrollRange <= 1) {
        return EMPTY_SKILL_NOTE_SCROLLBAR_METRICS;
    }

    const trackHeight = Math.max(0, element.clientHeight - SKILL_NOTE_SCROLLBAR_TRACK_PADDING * 2);
    const proportionalHeight = Math.round((element.clientHeight / element.scrollHeight) * trackHeight);
    const height = Math.min(trackHeight, Math.max(SKILL_NOTE_SCROLLBAR_MIN_HEIGHT, proportionalHeight));
    const maxTop = Math.max(0, trackHeight - height);
    const top = SKILL_NOTE_SCROLLBAR_TRACK_PADDING + Math.round((element.scrollTop / scrollRange) * maxTop);

    return {
        height,
        top,
        visible: true,
    };
}

function useSkillNoteScrollbar<TElement extends HTMLElement>(measurementKey: unknown) {
    const ref = useRef<TElement | null>(null);
    const [metrics, setMetrics] = useState<SkillNoteScrollbarMetrics>(EMPTY_SKILL_NOTE_SCROLLBAR_METRICS);

    const update = useCallback(() => {
        const nextMetrics = getSkillNoteScrollbarMetrics(ref.current);
        setMetrics((currentMetrics) =>
            currentMetrics.visible === nextMetrics.visible &&
            currentMetrics.top === nextMetrics.top &&
            currentMetrics.height === nextMetrics.height
                ? currentMetrics
                : nextMetrics,
        );
    }, []);

    useLayoutEffect(() => {
        update();

        const element = ref.current;
        if (!element || typeof ResizeObserver === 'undefined') {
            return undefined;
        }

        const resizeObserver = new ResizeObserver(update);
        resizeObserver.observe(element);

        return () => resizeObserver.disconnect();
    }, [measurementKey, update]);

    return {
        metrics,
        ref,
        update,
    };
}

function getSkillNoteScrollbarStyle(metrics: SkillNoteScrollbarMetrics): CSSProperties {
    return {
        '--skill-note-scrollbar-height': `${metrics.height}px`,
        '--skill-note-scrollbar-top': `${metrics.top}px`,
    } as CSSProperties;
}

function SkillNoteView({ note, text }: { note: string; text: UiText }) {
    const {
        metrics: noteScrollbarMetrics,
        ref: noteScrollRef,
        update: updateNoteScrollbar,
    } = useSkillNoteScrollbar<HTMLSpanElement>(note);

    return (
        <span
            className={`skill-note-view-text${noteScrollbarMetrics.visible ? ' has-note-scrollbar' : ''}`}
            style={getSkillNoteScrollbarStyle(noteScrollbarMetrics)}
        >
            <span className="skill-note-view-scroll" onScroll={updateNoteScrollbar} ref={noteScrollRef}>
                {note}
            </span>
            <span aria-hidden="true" className="skill-note-scrollbar" />
            <span className="sr-only">{text.editNote}</span>
        </span>
    );
}

function SkillNoteEditor({
    initialNote,
    onCommit,
    text,
}: {
    initialNote: string;
    onCommit: (note: string) => void;
    text: UiText;
}) {
    const [draftNote, setDraftNote] = useState(() => limitUserSkillNote(initialNote));
    const {
        metrics: noteScrollbarMetrics,
        ref: noteInputRef,
        update: updateNoteScrollbar,
    } = useSkillNoteScrollbar<HTMLTextAreaElement>(draftNote);
    const noteLength = Array.from(draftNote).length;

    useEffect(() => {
        const input = noteInputRef.current;
        if (!input) {
            return;
        }

        input.focus({ preventScroll: true });
        const cursorPosition = input.value.length;
        input.setSelectionRange(cursorPosition, cursorPosition);
    }, [noteInputRef]);

    return (
        <label
            className="skill-note-editor"
            onBlur={(event) => {
                const nextFocusedElement = event.relatedTarget;
                if (nextFocusedElement instanceof Node && event.currentTarget.contains(nextFocusedElement)) {
                    return;
                }
                onCommit(draftNote);
            }}
        >
            <span className="skill-meta-label">{text.note}</span>
            <span
                className={`skill-note-input-wrap${noteScrollbarMetrics.visible ? ' has-note-scrollbar' : ''}`}
                style={getSkillNoteScrollbarStyle(noteScrollbarMetrics)}
            >
                <textarea
                    aria-label={text.note}
                    className="skill-note-input"
                    maxLength={MAX_USER_SKILL_NOTE_CHARS}
                    onChange={(event) => setDraftNote(limitUserSkillNote(event.target.value))}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                            event.preventDefault();
                            onCommit(draftNote);
                        }
                    }}
                    onScroll={updateNoteScrollbar}
                    placeholder={text.notePlaceholder}
                    ref={noteInputRef}
                    value={draftNote}
                />
                <span aria-hidden="true" className="skill-note-scrollbar" />
                <span className="skill-note-count">
                    {noteLength}/{MAX_USER_SKILL_NOTE_CHARS}
                </span>
            </span>
        </label>
    );
}

function SkillTable({
    locale,
    editingNoteSkillIds,
    favoriteSkillIds,
    notes,
    onCommitNote,
    onEditClassification,
    onOpenUserFolder,
    onOpenUserMarkdown,
    onSetNoteEditorOpen,
    onToggleUser,
    onToggleUserFavorite,
    query,
    scrollParentRef,
    skills,
    text,
    userInstalledSkillBusyIds,
}: {
    locale: Locale;
    editingNoteSkillIds: Set<string>;
    favoriteSkillIds: Set<string>;
    notes: Record<string, string>;
    onCommitNote: (skillId: string, note: string) => void;
    onEditClassification: (id: string) => void;
    onOpenUserFolder: (skill: DisplayedUserInstalledSkill) => void;
    onOpenUserMarkdown: (skill: DisplayedUserInstalledSkill) => void;
    onSetNoteEditorOpen: (skillId: string, open: boolean) => void;
    onToggleUser: (skill: DisplayedUserInstalledSkill) => void | Promise<void>;
    onToggleUserFavorite: (skill: DisplayedUserInstalledSkill) => void;
    query: string;
    scrollParentRef: RefObject<HTMLDivElement | null>;
    skills: DisplayedUserSkillListItem[];
    text: UiText;
    userInstalledSkillBusyIds: Set<string>;
}) {
    const listRef = useRef<HTMLDivElement | null>(null);
    const indexedSkills = useMemo(() => skills.map((item) => item.indexedSkill), [skills]);
    const itemById = useMemo(
        () => new Map(skills.map((item) => [item.indexedSkill.skill.id, item] as const)),
        [skills],
    );
    const virtualWindow = useVirtualSkillWindow({
        estimateSize: SKILL_TABLE_ROW_ESTIMATED_HEIGHT,
        containerRef: listRef,
        itemGap: SKILL_TABLE_GAP_PX,
        overscan: SKILL_VIRTUAL_OVERSCAN,
        scrollParentRef,
        skills: indexedSkills,
    });

    return (
        <div className="table-wrap">
            <div
                className="skill-table"
                ref={listRef}
                role="table"
                aria-label={text.skillCatalogTable}
                aria-rowcount={skills.length}
                style={{
                    paddingBottom: virtualWindow.paddingBottom,
                    paddingTop: virtualWindow.paddingTop,
                }}
            >
                {virtualWindow.items.map(({ indexedSkill, index }) => {
                    const { skill, sourceLabel } = indexedSkill;
                    const rowClassName = index === skills.length - 1 ? 'skill-row is-last-skill-row' : 'skill-row';
                    const item = itemById.get(skill.id);

                    if (!item) return null;
                    const favorite = favoriteSkillIds.has(item.stateId);
                    const editingNote = editingNoteSkillIds.has(item.stateId);
                    const note = notes[item.stateId] ?? '';

                    return (
                        <article
                            className={`${rowClassName} user-installed-skill-row`}
                            key={item.stateId}
                            ref={virtualWindow.getMeasureRef(item.stateId)}
                            role="row"
                        >
                            <div className="skill-row-meta" role="cell">
                                <div className="table-name">
                                    <HighlightedText query={query} text={item.skill.name} />
                                </div>
                                <p className="skill-source">
                                    <HighlightedText query={query} text={sourceLabel} />
                                </p>
                                <div className="skill-card-actions user-installed-table-actions">
                                    <button
                                        aria-label={note ? text.editNote : text.addNote}
                                        aria-pressed={editingNote}
                                        className={`skill-card-icon-button ${editingNote ? 'is-active' : ''}`}
                                        onClick={() => onSetNoteEditorOpen(item.stateId, !editingNote)}
                                        title={note ? text.editNote : text.addNote}
                                        type="button"
                                    >
                                        <img src="/icons/note-edit.svg" alt="" />
                                    </button>
                                    <button
                                        aria-label={text.openSkillMarkdown}
                                        className="skill-card-icon-button"
                                        onClick={() => onOpenUserMarkdown(item.skill)}
                                        title={text.openSkillMarkdown}
                                        type="button"
                                    >
                                        <img src="/icons/note-search.svg" alt="" />
                                    </button>
                                    <button
                                        aria-label={text.openFolder}
                                        className="skill-card-icon-button"
                                        onClick={() => onOpenUserFolder(item.skill)}
                                        title={text.openFolder}
                                        type="button"
                                    >
                                        <img src="/icons/folder-search.svg" alt="" />
                                    </button>
                                    <button
                                        aria-label={favorite ? text.unfavoriteSkill : text.favoriteSkill}
                                        aria-pressed={favorite}
                                        className={`skill-card-icon-button ${favorite ? 'is-active' : ''}`}
                                        onClick={() => onToggleUserFavorite(item.skill)}
                                        title={favorite ? text.unfavoriteSkill : text.favoriteSkill}
                                        type="button"
                                    >
                                        <img
                                            className={favorite ? 'favorite-star-icon' : undefined}
                                            src={favorite ? '/icons/star.svg' : '/icons/star-empty.svg'}
                                            alt=""
                                        />
                                    </button>
                                </div>
                            </div>
                            <div className="table-description user-installed-table-description" role="cell">
                                <HighlightedText query={query} text={item.skill.description ?? ''} />
                                <SkillClassificationSummary value={item.skill.classification} onEdit={() => onEditClassification(item.stateId)} text={text} locale={locale} />
                                {editingNote ? (
                                    <SkillNoteEditor
                                        initialNote={note}
                                        onCommit={(nextNote) => onCommitNote(item.stateId, nextNote)}
                                        text={text}
                                    />
                                ) : note.trim() ? (
                                    <button
                                        className="skill-note-view"
                                        onClick={() => onSetNoteEditorOpen(item.stateId, true)}
                                        title={text.editNote}
                                        type="button"
                                    >
                                        <span className="skill-meta-label">{text.note}</span>
                                        <SkillNoteView note={note} text={text} />
                                    </button>
                                ) : null}
                            </div>
                            <div className="skill-row-action" role="cell">
                                <SkillToggle
                                    busy={userInstalledSkillBusyIds.has(item.stateId)}
                                    enabled={!item.skill.archived}
                                    label={item.skill.archived ? text.userSkillRestore : text.userSkillArchive}
                                    onClick={() => void onToggleUser(item.skill)}
                                    text={text}
                                />
                            </div>
                        </article>
                    );
                })}
            </div>
        </div>
    );
}

function BottomStrip({
    agentTargetLabels,
    enabledCount,
    onChangeSkillsFolder,
    onOpenSkillsFolder,
    onSelectAgentTarget,
    onToggleSettings,
    onToggleTheme,
    protectedControlsVisible,
    selectedAgentTarget,
    text,
    themeMode,
}: {
    agentTargetLabels: Record<AgentTargetId, string>;
    enabledCount: number;
    onChangeSkillsFolder: () => void;
    onOpenSkillsFolder: () => void;
    onSelectAgentTarget: (target: AgentTargetId) => void;
    onToggleSettings: () => void;
    onToggleTheme: () => void;
    protectedControlsVisible: boolean;
    selectedAgentTarget: AgentTargetId;
    text: UiText;
    themeMode: ThemeMode;
}) {
    const [agentMenuOpen, setAgentMenuOpen] = useState(false);
    const folderActionLabel = text.skillSources;

    return (
        <nav className={`bottom-strip ${agentMenuOpen ? 'is-agent-menu-open' : ''}`} aria-label={text.status}>
            <div className="bottom-strip-inner">
                {protectedControlsVisible && (
                    <>
                        <div className={`bottom-agent-dropdown ${agentMenuOpen ? 'is-open' : ''}`}>
                            <button
                                aria-expanded={agentMenuOpen}
                                aria-haspopup="listbox"
                                className="bottom-item bottom-agent-trigger"
                                aria-label={agentTargetLabels[selectedAgentTarget]}
                                onBlur={(event) => {
                                    if (
                                        !event.currentTarget.parentElement?.contains(event.relatedTarget as Node | null)
                                    ) {
                                        setAgentMenuOpen(false);
                                    }
                                }}
                                onClick={() => setAgentMenuOpen((open) => !open)}
                                title={text.agentTarget}
                                type="button"
                            >
                                <img src={AGENT_TARGET_ICON} alt="" />
                                <span>{agentTargetLabels[selectedAgentTarget]}</span>
                            </button>
                            {agentMenuOpen && (
                                <div className="bottom-agent-menu" role="listbox" aria-label={text.agentTarget}>
                                    {AGENT_TARGET_IDS.map((target) => (
                                        <button
                                            aria-selected={target === selectedAgentTarget}
                                            className={`bottom-agent-option ${target === selectedAgentTarget ? 'is-selected' : ''}`}
                                            key={target}
                                            onBlur={(event) => {
                                                if (
                                                    !event.currentTarget
                                                        .closest('.bottom-agent-dropdown')
                                                        ?.contains(event.relatedTarget as Node | null)
                                                ) {
                                                    setAgentMenuOpen(false);
                                                }
                                            }}
                                            onClick={() => {
                                                setAgentMenuOpen(false);
                                                if (target !== selectedAgentTarget) {
                                                    onSelectAgentTarget(target);
                                                }
                                            }}
                                            role="option"
                                            type="button"
                                        >
                                            <span>{agentTargetLabels[target]}</span>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                        <button
                            className="bottom-item"
                            type="button"
                            onClick={onChangeSkillsFolder}
                            aria-label={folderActionLabel}
                            title={folderActionLabel}
                        >
                            <img src="/icons/folder-search.svg" alt="" />
                            <span>{folderActionLabel}</span>
                        </button>
                        <button
                            className="bottom-item"
                            type="button"
                            onClick={onOpenSkillsFolder}
                            aria-label={text.openFolder}
                            title={text.openFolderTitle(agentTargetLabels[selectedAgentTarget])}
                        >
                            <img src="/icons/folder.svg" alt="" />
                            <span>{text.openFolder}</span>
                        </button>
                        <span
                            aria-label={text.enabledSkillCount(enabledCount)}
                            className="bottom-item bottom-skill-count"
                            role="status"
                        >
                            <img src="/icons/files.svg" alt="" aria-hidden="true" />
                            {text.enabledSkillCount(enabledCount)}
                        </span>
                    </>
                )}
                <button
                    className="bottom-item"
                    type="button"
                    onClick={onToggleTheme}
                    aria-label={themeMode === 'light' ? text.dark : text.light}
                    title={themeMode === 'light' ? text.switchToDark : text.switchToLight}
                >
                    <img src={themeMode === 'light' ? '/icons/moon.svg' : '/icons/sun.svg'} alt="" />
                    <span>{themeMode === 'light' ? text.dark : text.light}</span>
                </button>
                <button aria-label={text.settings} className="bottom-item" type="button" onClick={onToggleSettings}>
                    <img src="/icons/settings.svg" alt="" />
                    <span>{text.settings}</span>
                </button>
            </div>
        </nav>
    );
}
