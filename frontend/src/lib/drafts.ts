import { type Dispatch, type SetStateAction, useEffect } from "react";

/** Unsaved gradebook cells and conduct ratings kept in this browser, so a crash or an expired
 * session loses nothing. One entry per member and gradebook, or class and term (an Account has one
 * Membership per School, and the host is the School). A part leaves the draft when the server
 * confirms it, also after its screen has gone; a draft untouched for a week is dropped; an
 * explicit sign-out removes the member's drafts (school computers are shared). */
export type DraftEdit = { text: string; expected: number | null }; // typed text; the entry last seen

const PREFIX = "gradebook-draft";
export const DRAFT_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

const prefixOf = (account: number) => `${PREFIX}:${location.host}:${account}:`;
export const draftKey = (account: number, gradebook: number) => `${prefixOf(account)}${gradebook}`;
/** A class's unsaved conduct ratings of a term, counted and cleared with the gradebook drafts. */
export const conductDraftKey = (account: number, schoolClass: number, term: number) =>
  `${prefixOf(account)}conduct-${schoolClass}-${term}`;

/** The saved edits, or null when there is none, it is older than a week, or it is unreadable. */
export function readDraft(key: string): Record<string, DraftEdit> | null {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? "null") as {
      at?: unknown;
      edits?: Record<string, { text?: unknown; expected?: unknown }>;
    } | null;
    if (!stored) return null;
    if (typeof stored.at !== "number" || Date.now() - stored.at > DRAFT_LIFETIME_MS) {
      localStorage.removeItem(key);
      return null;
    }
    const edits: Record<string, DraftEdit> = {};
    for (const [cell, edit] of Object.entries(stored.edits ?? {})) {
      const { text, expected } = edit;
      if (typeof text === "string" && (expected === null || typeof expected === "number"))
        edits[cell] = { text, expected };
    }
    return Object.keys(edits).length ? edits : null;
  } catch {
    return null;
  }
}

/** Keep `edits` as the draft; none left removes it. Storage that is full or off is no error: the
 * draft is a safety net. */
export function writeDraft(key: string, edits: Record<string, DraftEdit>) {
  try {
    if (Object.keys(edits).length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify({ at: Date.now(), edits }));
  } catch {
    // nothing to do: the draft is a safety net
  }
}

type Draft = Record<string, DraftEdit>;

/** `draft` without what `sent` saved; a part typed differently since stays. */
const without = (draft: Draft, sent: Draft): Draft =>
  Object.fromEntries(Object.entries(draft).filter(([part, e]) => sent[part]?.text !== e.text));

const screens = new Set<(key: string, sent: Draft) => void>();

/** The server confirmed `sent`: take it out of the stored draft and tell the screen now open on
 * it, which need not be the one that sent it. */
export function confirmDraft(key: string, sent: Draft) {
  const stored = readDraft(key);
  if (stored) writeDraft(key, without(stored, sent));
  for (const screen of screens) screen(key, sent);
}

/** For the screen of draft `key`: drop what a save confirmed. An offered draft is older than the
 * save, so all of its sent parts go; a typed one only while it still says what was sent. */
export function useConfirmedDraft(
  key: string,
  setEdits: Dispatch<SetStateAction<Draft>>,
  setPending: Dispatch<SetStateAction<Draft | null>>,
) {
  useEffect(() => {
    const screen = (confirmed: string, sent: Draft) => {
      if (confirmed !== key) return;
      setEdits((current) => without(current, sent));
      setPending((current) => {
        const left = Object.entries(current ?? {}).filter(([part]) => !(part in sent));
        return left.length ? Object.fromEntries(left) : null;
      });
    };
    screens.add(screen);
    return () => {
      screens.delete(screen);
    };
  }, [key, setEdits, setPending]);
}

function draftKeysOf(account: number): string[] {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(prefixOf(account))) keys.push(key);
  }
  return keys;
}

/** How many cells this member has waiting in drafts, in every gradebook. */
export function countDrafts(account: number): number {
  return draftKeysOf(account).reduce(
    (sum, key) => sum + Object.keys(readDraft(key) ?? {}).length,
    0,
  );
}

/** Every draft of the member on this browser (an explicit sign-out). */
export function clearDrafts(account: number) {
  for (const key of draftKeysOf(account)) localStorage.removeItem(key);
}
