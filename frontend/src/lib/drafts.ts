import { useBlocker } from "@tanstack/react-router";
import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";

/** Unsaved gradebook cells, conduct and trait ratings, questions, online tests, the answers to them,
 * lessons, the attendance of a Preschool day or an activity, the daily log and the measurements of a
 * Preschool class and the assessments of a stage kept in this browser, so a crash or an expired session
 * loses nothing. One entry per member and gradebook, or class and term (an Account has one Membership
 * per School, and the host is the School). A part leaves the draft when the server confirms it, also
 * after its screen has gone; a draft untouched for a week is dropped; an explicit sign-out removes the
 * member's drafts (school computers are shared). */
export type DraftEdit = { text: string; expected: number | null }; // typed text; the entry last seen

const PREFIX = "gradebook-draft";
export const DRAFT_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

const prefixOf = (account: number) => `${PREFIX}:${location.host}:${account}:`;
export const draftKey = (account: number, gradebook: number) => `${prefixOf(account)}${gradebook}`;
/** A class's unsaved conduct ratings of a term, counted and cleared with the gradebook drafts. */
export const conductDraftKey = (account: number, schoolClass: number, term: number) =>
  `${prefixOf(account)}conduct-${schoolClass}-${term}`;

/** A class's unsaved qualities and competencies of a term's checkpoint. */
export const traitDraftKey = (
  account: number,
  schoolClass: number,
  term: number,
  checkpoint: string,
) => `${prefixOf(account)}traits-${schoolClass}-${term}-${checkpoint}`;

/** A gradebook's unsaved comments, apart from its cells: one must not overwrite the other. */
export const commentDraftKey = (account: number, gradebook: number) =>
  `${prefixOf(account)}comments-${gradebook}`;

/** An unsaved question, whole, as the one part `question`. A new one is `new-<random id>`, a draft
 * of its own, so that two tabs writing new questions do not erase each other. */
export const questionDraftKey = (account: number, question: number | `new-${string}`) =>
  `${prefixOf(account)}question-${question}`;

/** A Preschool class's unsaved attendance of a day, a part per child. */
export const dayDraftKey = (account: number, schoolClass: number, on: string) =>
  `${prefixOf(account)}day-${schoolClass}-${on}`;

/** The unsaved attendance of a session of an activity, a part per student. */
export const sessionDraftKey = (account: number, session: number) =>
  `${prefixOf(account)}session-${session}`;

/** A Preschool class's unsaved daily log of a day, a part per child and field. */
export const logDraftKey = (account: number, schoolClass: number, on: string) =>
  `${prefixOf(account)}log-${schoolClass}-${on}`;

/** A Preschool class's unsaved heights and weights of a day, a part per child: figures, no name. */
export const growthDraftKey = (account: number, schoolClass: number, on: string) =>
  `${prefixOf(account)}growth-${schoolClass}-${on}`;

/** The unsaved assessments of a Preschool stage, a part per child and domain. */
export const stageDraftKey = (account: number, stage: number) =>
  `${prefixOf(account)}stage-${stage}`;

/** An online test's unsaved fields, questions and classes, each a part of its own. */
export const testDraftKey = (account: number, test: number) => `${prefixOf(account)}test-${test}`;

/** The answers of an attempt the server has not taken, each a part (lib/attempts.ts). */
export const attemptDraftKey = (account: number, attempt: number) =>
  `${prefixOf(account)}attempt-${attempt}`;

/** The unsaved marks of a class's papers at a test, a part per attempt and question. */
export const markDraftKey = (account: number, test: number, schoolClass: number) =>
  `${prefixOf(account)}marks-${test}-${schoolClass}`;

/** An unsaved lesson, whole, as the one part `lesson`; a new one as a new question. */
export const lessonDraftKey = (account: number, lesson: number | `new-${string}`) =>
  `${prefixOf(account)}lesson-${lesson}`;

/** Moves the newest new question or lesson left unsaved, if there is one, under `key`, to be
 * offered there. Calling it again does nothing. */
export function adoptNewDraft(account: number, kind: "question" | "lesson", key: string) {
  if (readDraft(key)) return;
  const [newest] = draftKeysOf(account)
    .filter((k) => k.startsWith(`${prefixOf(account)}${kind}-new`))
    .flatMap((k) => {
      const edits = readDraft(k);
      return edits ? [{ k, edits, at: JSON.parse(localStorage.getItem(k)!).at as number }] : [];
    })
    .sort((a, b) => b.at - a.at);
  if (!newest) return;
  writeDraft(key, newest.edits);
  // Not when the storage is full: the old one is then the only copy.
  if (readDraft(key)) localStorage.removeItem(newest.k);
}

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
 * draft is a safety net. False when it could not be kept. */
export function writeDraft(key: string, edits: Record<string, DraftEdit>): boolean {
  try {
    if (Object.keys(edits).length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify({ at: Date.now(), edits }));
    return true;
  } catch {
    return false;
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

/** When this browser last signed somebody out. */
const signedOutKey = () => `drafts-cleared:${location.host}`;

/** What `read` finds in storage, or `none` where storage is off. */
function storedOr<T>(none: T, read: () => T): T {
  try {
    return read();
  } catch {
    return none;
  }
}

/** The mark of the last sign-out here, for `signedOutSince`. */
export const signOutMark = () => storedOr(null, () => localStorage.getItem(signedOutKey()));

/** Signed out, from this tab or another, since the mark read `mark`: what that removed stays
 * removed. Marks are not put in order: the device's clock may have been set in between. */
export const signedOutSince = (mark: string | null) => ![null, mark].includes(signOutMark());

/** Leaving says the draft is kept, and another tab on the same draft writes only its own over it:
 * the typed parts are written again, beside what is stored. Returns that write, for the screen's
 * router blocker; a tab closed or reloaded is listened for here. */
export function useKeptOnLeave(key: string, edits: Draft, pending: Draft | null) {
  const [mark] = useState(signOutMark);
  function keep() {
    if (!Object.keys(edits).length || signedOutSince(mark)) return;
    writeDraft(key, { ...readDraft(key), ...pending, ...edits });
  }
  useEffect(() => {
    window.addEventListener("beforeunload", keep);
    return () => window.removeEventListener("beforeunload", keep);
  });
  return keep;
}

/** What is typed on one screen and not yet saved, kept as draft `draftId`. The stored draft is
 * offered (`pending`), never applied, and only the parts in `openParts`, those that can still be
 * changed. A screen that is not `editable` holds nothing typed; its stored draft stays. Leaving
 * with typed parts asks first, with `leaveMessage`; without one the page asks itself. */
export function useDraftedEdits({
  draftId,
  editable,
  openParts,
  leaveMessage,
}: {
  draftId: string;
  editable: boolean;
  openParts: () => Set<string>;
  leaveMessage?: (edits: Draft) => string;
}) {
  const [edits, setEdits] = useState<Draft>({});

  function storedDraft() {
    const open = openParts();
    const usable = Object.entries(readDraft(draftId) ?? {}).filter(([part]) => open.has(part));
    return usable.length ? Object.fromEntries(usable) : null;
  }
  const [pending, setPending] = useState<Draft | null>(() => (editable ? storedDraft() : null));
  // A screen that turns writable while open (unlocked, returned) offers the draft again. Set
  // during the render, so the effect below never sees it writable without it.
  const [wasEditable, setWasEditable] = useState(editable);
  if (editable !== wasEditable) {
    setWasEditable(editable);
    if (editable) setPending(storedDraft());
  }

  // Locked meanwhile: nothing typed can be saved and the leave prompt must not hold it.
  useEffect(() => {
    if (!editable) setEdits((current) => (Object.keys(current).length ? {} : current));
  }, [editable]);

  useConfirmedDraft(draftId, setEdits, setPending);

  // Nothing is written on the mount or as the screen turns writable: the edits are empty then,
  // and writing would renew an old draft's age or delete it.
  const couldWrite = useRef(false);
  useEffect(() => {
    if (editable && couldWrite.current) writeDraft(draftId, { ...pending, ...edits });
    couldWrite.current = editable;
  }, [edits, pending, editable, draftId]);

  const keep = useKeptOnLeave(draftId, edits, pending);
  const typed = Object.keys(edits).length > 0;
  useBlocker({
    // A session that ends goes to /login and keeps the draft; leaving otherwise asks first.
    shouldBlockFn: ({ next }) => {
      if (next.pathname === "/login") return false;
      keep();
      return !!leaveMessage && !window.confirm(leaveMessage(edits));
    },
    enableBeforeUnload: !!leaveMessage && typed,
    disabled: !typed,
  });

  return { edits, setEdits, pending, setPending };
}

/** Where a navigation goes. */
export type Next = { pathname: string; search: unknown };

/** Asks before text that no draft keeps is left behind: on leaving the page, and by the returned
 * function, true when it may go. `keeps`: whether the text stays at another address. */
export function useUnkeptText(
  typed: boolean,
  message: string,
  keeps: (next: Next) => boolean = () => false,
) {
  const mayGo = () => !typed || window.confirm(message);
  useBlocker({
    shouldBlockFn: ({ next }) => next.pathname !== "/login" && !keeps(next) && !mayGo(),
    enableBeforeUnload: typed,
    disabled: !typed,
  });
  return mayGo;
}

/** The student a part of a rating sheet belongs to: its key starts with the id. */
const studentOf = (part: string) => Number(part.split(":")[0]);

/** Typed parts of a student a refetch took off the list can no longer be sent: they are dropped,
 * and the students named. A part's key starts with the student's id. */
export function useGoneStudents({
  students,
  edits,
  setEdits,
  editable,
}: {
  students: { id: number; name: string }[];
  edits: Draft;
  setEdits: Dispatch<SetStateAction<Draft>>;
  editable: boolean;
}) {
  const [gone, setGone] = useState<string[]>([]);
  const names = useRef(new Map<number, string>()); // of every student listed so far
  for (const s of students) names.current.set(s.id, s.name);

  useEffect(() => {
    if (!editable) return;
    const here = new Set(students.map((s) => s.id));
    const missing = [...new Set(Object.keys(edits).map(studentOf))].filter((id) => !here.has(id));
    if (!missing.length) return;
    setEdits((current) =>
      Object.fromEntries(Object.entries(current).filter(([part]) => here.has(studentOf(part)))),
    );
    setGone(missing.map((id) => names.current.get(id) ?? ""));
  }, [students, edits, editable, setEdits]);

  return [gone, setGone] as const;
}

/** None where storage is off. */
const draftKeysOf = (account: number): string[] =>
  storedOr([], () => Object.keys(localStorage).filter((k) => k.startsWith(prefixOf(account))));

const countParts = (keys: string[]) =>
  keys.reduce((sum, key) => sum + Object.keys(readDraft(key) ?? {}).length, 0);

/** How many parts this member has waiting in drafts: cells, ratings and comments. */
export const countDrafts = (account: number) => countParts(draftKeysOf(account));

/** The comments among them, which the sign-out warning counts apart from cells. */
export const countCommentDrafts = (account: number) =>
  countParts(draftKeysOf(account).filter((k) => k.startsWith(`${prefixOf(account)}comments-`)));

/** The unsaved questions among them, counted apart as well. */
export const countQuestionDrafts = (account: number) =>
  countParts(draftKeysOf(account).filter((k) => k.startsWith(`${prefixOf(account)}question-`)));

/** The unsaved lessons among them, counted apart as well. */
export const countLessonDrafts = (account: number) =>
  countParts(draftKeysOf(account).filter((k) => k.startsWith(`${prefixOf(account)}lesson-`)));

/** The children among them whose attendance of a day is not saved. */
export const countDayDrafts = (account: number) =>
  countParts(draftKeysOf(account).filter((k) => k.startsWith(`${prefixOf(account)}day-`)));

/** The children among them whose height and weight of a day are not saved. */
export const countGrowthDrafts = (account: number) =>
  countParts(draftKeysOf(account).filter((k) => k.startsWith(`${prefixOf(account)}growth-`)));

/** The students among them whose attendance of an activity is not saved. */
export const countSessionDrafts = (account: number) =>
  countParts(draftKeysOf(account).filter((k) => k.startsWith(`${prefixOf(account)}session-`)));

/** The daily logs among them, which the sign-out warning counts by child: how many parts they
 * hold, and of how many children. */
export const countLogDrafts = (account: number) => countByChild(account, "log-");

/** The assessments of stages among them, counted as well by child. */
export const countStageDrafts = (account: number) => countByChild(account, "stage-");

function countByChild(account: number, kind: string) {
  const parts = draftKeysOf(account)
    .filter((k) => k.startsWith(`${prefixOf(account)}${kind}`))
    .flatMap((k) => Object.keys(readDraft(k) ?? {}));
  return { parts: parts.length, children: new Set(parts.map(studentOf)).size };
}

/** The online test drafts among them, which the sign-out warning counts by test. */
export function countTestDrafts(account: number) {
  const drafts = draftKeysOf(account).filter((k) => k.startsWith(`${prefixOf(account)}test-`));
  return { parts: countParts(drafts), tests: drafts.filter((k) => readDraft(k)).length };
}

/** The answers among them that a test has not taken. */
export const countAttemptDrafts = (account: number) =>
  countParts(draftKeysOf(account).filter((k) => k.startsWith(`${prefixOf(account)}attempt-`)));

/** The unsaved marks among them. */
export const countMarkDrafts = (account: number) =>
  countParts(draftKeysOf(account).filter((k) => k.startsWith(`${prefixOf(account)}marks-`)));

/** The conduct, quality and competency drafts, which the sign-out warning counts by student: how
 * many parts they hold, and of how many students. */
export function countRatingDrafts(account: number) {
  const prefix = prefixOf(account);
  const parts = draftKeysOf(account)
    .filter((k) => /^(conduct|traits)-/.test(k.slice(prefix.length)))
    .flatMap((k) => Object.keys(readDraft(k) ?? {}));
  return { parts: parts.length, students: new Set(parts.map(studentOf)).size };
}

/** "2 ô, 1 nhận xét và đánh giá của 3 học sinh": what is unsaved, leaving out what there is none
 * of. */
export const unsavedText = (
  cells: number,
  comments: number,
  students = 0,
  questions = 0,
  tests = 0,
  answers = 0,
  lessons = 0,
  children = 0,
  marks = 0,
  participants = 0,
  logged = 0,
  measured = 0,
  assessed = 0,
) =>
  new Intl.ListFormat("vi").format(
    [
      cells && `${cells} ô`,
      comments && `${comments} nhận xét`,
      students && `đánh giá của ${students} học sinh`,
      questions && `${questions} câu hỏi`,
      tests && `${tests} bài kiểm tra`,
      answers && `${answers} câu trả lời bài kiểm tra`,
      lessons && `${lessons} bài giảng`,
      children && `điểm danh của ${children} trẻ`,
      marks && `${marks} điểm chấm bài`,
      participants && `điểm danh hoạt động của ${participants} học sinh`,
      logged && `nhật ký của ${logged} trẻ`,
      measured && `số đo của ${measured} trẻ`,
      assessed && `nhận xét giai đoạn của ${assessed} trẻ`,
    ].filter((named) => typeof named === "string"),
  );

/** Every draft of the member on this browser (an explicit sign-out). */
export function clearDrafts(account: number) {
  // Storage that is full or off must not stop the sign-out, which clears the screen after this.
  storedOr(undefined, () => {
    for (const key of draftKeysOf(account)) localStorage.removeItem(key);
    localStorage.setItem(signedOutKey(), String(Date.now()));
  });
}
