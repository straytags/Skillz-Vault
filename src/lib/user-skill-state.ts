import { normalizeClassification, type SkillClassification } from './skill-classification';

export const MAX_USER_SKILL_NOTE_CHARS = 1_000;

export type UserSkillState = {
  notes: Record<string, string>;
  favoriteSkillIds: string[];
  classifications?: Record<string, SkillClassification>;
};

export const EMPTY_USER_SKILL_STATE: UserSkillState = {
  notes: {},
  favoriteSkillIds: [],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function limitUserSkillNote(note: string) {
  return Array.from(note).slice(0, MAX_USER_SKILL_NOTE_CHARS).join("");
}

export function normalizeUserSkillState(value: unknown): UserSkillState {
  if (!isRecord(value)) {
    return {
      notes: {},
      favoriteSkillIds: [],
    };
  }

  const notes: Record<string, string> = {};
  if (isRecord(value.notes)) {
    for (const [skillId, note] of Object.entries(value.notes)) {
      const normalizedSkillId = skillId.trim();
      if (!normalizedSkillId || typeof note !== "string" || !note.trim()) {
        continue;
      }
      notes[normalizedSkillId] = limitUserSkillNote(note);
    }
  }

  const favoriteSkillIds = Array.isArray(value.favoriteSkillIds)
    ? [
        ...new Set(
          value.favoriteSkillIds
            .filter((skillId): skillId is string => typeof skillId === "string")
            .map((skillId) => skillId.trim())
            .filter(Boolean),
        ),
      ].sort()
    : [];

  return {
    notes,
    favoriteSkillIds,
    ...(isRecord(value.classifications) ? {
      classifications: Object.fromEntries(Object.entries(value.classifications)
        .filter(([id, classification]) => id.trim() && isRecord(classification))
        .map(([id, classification]) => [id.trim(), normalizeClassification(classification as Partial<SkillClassification>)])),
    } : {}),
  };
}

export function withUserSkillNote(
  state: UserSkillState,
  skillId: string,
  note: string,
): UserSkillState {
  const normalized = normalizeUserSkillState(state);
  const nextNote = limitUserSkillNote(note);
  if (nextNote.trim()) {
    normalized.notes[skillId] = nextNote;
  } else {
    delete normalized.notes[skillId];
  }
  return normalizeUserSkillState(normalized);
}

export function withUserSkillFavorite(
  state: UserSkillState,
  skillId: string,
  favorite: boolean,
): UserSkillState {
  const normalized = normalizeUserSkillState(state);
  const favorites = new Set(normalized.favoriteSkillIds);
  if (favorite) {
    favorites.add(skillId);
  } else {
    favorites.delete(skillId);
  }
  return normalizeUserSkillState({
    ...normalized,
    favoriteSkillIds: [...favorites],
  });
}
