// The words of the conversation list's project headings and of the Archived list (board 7-1, 4-12). English and Spanish side by
// side, plain and impersonal. Same form as session-copy.mjs.
export const LIST_COPY = Object.freeze({
  noProject: ['No project', 'Sin proyecto'],
  archived: ['Archived', 'Archivados'],
  back: ['Back', 'Volver'],
  noArchived: ['No archived conversations.', 'No hay conversaciones archivadas.'],
  archivedBar: ['This conversation is archived.', 'Esta conversación está archivada.'],
  restore: ['Restore', 'Restaurar'],
  restored: ['{name} restored.', '{name} restaurada.'],
  noMatches: ['No matches.', 'Sin resultados.'],
  // The Overseer's row after it was asked for a client that is not connected (board 6-09b), until the person writes to it again.
  notConnected: ['{client} not connected', '{client} sin conectar'],
});

export function listText(language, key, values = {}) {
  const pair = LIST_COPY[key];
  if (!pair) throw new Error(`Unknown list copy key: ${key}`);
  return pair[language === 'es' ? 1 : 0].replace(/\{([a-zA-Z]+)\}/g, (_match, name) => String(values[name] ?? `{${name}}`));
}
