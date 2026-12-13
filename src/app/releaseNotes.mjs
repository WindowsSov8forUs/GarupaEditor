const NOTES_START = "<!-- release-notes -->", NOTES_END = "<!-- /release-notes -->";

/** The notes a release body carries between its markers. */
export function notesOf(body, fallbackToBody = false) {
  const text = String(body ?? "");
  const start = text.indexOf(NOTES_START), end = text.indexOf(NOTES_END);
  if (start >= 0 && end > start) return text.slice(start + NOTES_START.length, end).trim();
  return fallbackToBody ? text.trim() : "";
}

export const wrapNotes = notes => `${NOTES_START}\n${notes.trim()}\n${NOTES_END}`;
