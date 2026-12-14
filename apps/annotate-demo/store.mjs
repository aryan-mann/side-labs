import { DatabaseSync } from 'node:sqlite';
import { isPdfAnchor } from '@side-labs/annotate';
import { isPdfInk } from '@side-labs/annotate/ink';

export function openStore(path, documentId) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS annotation_sets (
      document_id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL,
      notes TEXT NOT NULL
    ) STRICT`);
  db.prepare("INSERT OR IGNORE INTO annotation_sets VALUES (?, 0, '[]')").run(documentId);
  const read = db.prepare('SELECT revision, notes FROM annotation_sets WHERE document_id = ?');
  const save = db.prepare('UPDATE annotation_sets SET revision = revision + 1, notes = ? WHERE document_id = ? AND revision = ?');
  return {
    load() {
      const { revision, notes } = read.get(documentId);
      return { documentId, revision, notes: JSON.parse(notes) };
    },
    save(body) {
      if (body?.documentId !== documentId || !Number.isSafeInteger(body.revision) || !Array.isArray(body.notes)) return 400;
      const ids = new Set();
      for (const note of body.notes) {
        if (typeof note?.id !== 'string' || !note.id || ids.has(note.id) || !['A', 'B'].includes(note.set) ||
            (note.question !== undefined && typeof note.question !== 'boolean') ||
            (note.ask !== undefined && typeof note.ask !== 'boolean') ||
            (note.draft !== undefined && typeof note.draft !== 'string') ||
            (note.messages !== undefined && (!Array.isArray(note.messages) || note.messages.some(message =>
              !['comment', 'question', 'mock'].includes(message?.kind) || typeof message.text !== 'string' || !message.text.trim()))) ||
            typeof note.comment !== 'string' || note.anchor?.documentId !== documentId) return 400;
        if (note.anchor.kind === 'ink') {
          if (!isPdfInk(note.anchor) || typeof note.layerId !== 'string' || !note.layerId.trim() || note.layerId.length > 80) return 400;
        } else if (!isPdfAnchor(note.anchor)) return 400;
        ids.add(note.id);
      }
      return save.run(JSON.stringify(body.notes), documentId, body.revision).changes === 1 ? 200 : 409;
    },
    close() { db.close(); },
  };
}
