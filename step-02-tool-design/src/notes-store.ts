import { z } from "zod";

/**
 * Notes live in Workers KV, never in the Worker's memory.
 *
 * Why not memory: Cloudflare runs many copies of this Worker in many places
 * and starts or stops them whenever it likes. A note saved in a variable would
 * exist in one copy only, so the next call (answered by another copy) would not
 * find it, and every redeploy or restart would wipe it. KV is shared by all
 * copies, so every request sees the same notes.
 */

export const NOTE_KINDS = ["call", "meeting", "email", "follow_up", "other"] as const;

/** `note_` plus 12 lowercase letters or digits. Checked in the schema so a made-up ID fails early. */
export const NOTE_ID_PATTERN = /^note_[a-z0-9]{12}$/;

export const NoteSchema = z.object({
  id: z.string(),
  account: z.string(),
  kind: z.enum(NOTE_KINDS),
  body: z.string(),
  createdAt: z.string(),
});
export type Note = z.infer<typeof NoteSchema>;

/** A note without its body: small enough to list many at once. */
export type NoteSummary = Omit<Note, "body"> & { preview: string };

const KEY_PREFIX = "note:";
const PREVIEW_LENGTH = 80;

const keyFor = (id: string) => `${KEY_PREFIX}${id}`;

function newId(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return "note_" + Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

export async function createNote(
  kv: KVNamespace,
  input: { account: string; kind: Note["kind"]; body: string },
): Promise<Note> {
  const note: Note = {
    id: newId(),
    account: input.account,
    kind: input.kind,
    body: input.body,
    createdAt: new Date().toISOString(),
  };
  const summary: NoteSummary = {
    id: note.id,
    account: note.account,
    kind: note.kind,
    createdAt: note.createdAt,
    preview: note.body.slice(0, PREVIEW_LENGTH),
  };
  // The summary rides along as KV metadata, so listing never has to read each value.
  await kv.put(keyFor(note.id), JSON.stringify(note), { metadata: summary });
  return note;
}

export async function getNote(kv: KVNamespace, id: string): Promise<Note | null> {
  const stored = await kv.get<Note>(keyFor(id), "json");
  return stored;
}

/** Returns true if a note was there to delete. */
export async function deleteNote(kv: KVNamespace, id: string): Promise<boolean> {
  const existing = await kv.get(keyFor(id));
  if (existing === null) return false;
  await kv.delete(keyFor(id));
  return true;
}

/**
 * One page of notes. `limit` is the KV page size, so a page never holds more
 * than `limit` notes. With an account filter a page can hold fewer (or none)
 * while `nextCursor` is still set, so callers keep going until it is null.
 * Within a page the notes are sorted newest first.
 */
export async function listNotes(
  kv: KVNamespace,
  options: { account?: string; limit: number; cursor?: string },
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const wanted = options.account?.toLowerCase();
  const result = await kv.list<NoteSummary>({
    prefix: KEY_PREFIX,
    limit: options.limit,
    cursor: options.cursor,
  });

  const notes: NoteSummary[] = [];
  for (const key of result.keys) {
    const summary = key.metadata;
    if (!summary) continue;
    if (wanted && summary.account.toLowerCase() !== wanted) continue;
    notes.push(summary);
  }
  notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return { notes, nextCursor: result.list_complete ? null : result.cursor };
}
