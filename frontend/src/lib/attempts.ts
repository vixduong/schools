import type { Given, SavedAnswers, SentAnswer, Take, TakeItem } from "@/api/my-tests";
import { attemptDraftKey, readDraft, signedOutSince, signOutMark, writeDraft } from "@/lib/drafts";

/** The server's time by the browser's running count, never by its clock, which may be set wrong. */
export type Clock = { deadline: number; ahead: number };

/** From a reply's `now`, as it arrives: the way there may have been long, for a large saving. */
export const clockOf = (said: { now: string; deadline: string }): Clock => ({
  deadline: Date.parse(said.deadline),
  ahead: Date.parse(said.now) - performance.now(),
});
export const timeLeft = ({ deadline, ahead }: Clock) => deadline - ahead - performance.now();
/** How long after the deadline the server still takes an answer; then it ends the attempt. */
export const GRACE = 10_000;

type Kept = { seq: number; answer: Given };
export type Answer = {
  number: number; // of the question, for the student
  answer: Given; // as it is on the screen
  base: number; // the `seq` this device last had from the server, 0 for none
  counted?: Given; // and its answer; not known yet of one restored from storage
  sent?: Kept; // gone out and not heard of: it is repeated as it was
  elsewhere?: Kept; // a newer one from another device, for the student to choose
  refused?: true; // the server cannot store it as it is
  late?: true; // it came after the end and does not count
};
export type Answers = {
  of: Record<number, Answer>; // by question
  failed: boolean; // the last saving
  stored: boolean; // this browser keeps what is not saved
  signedOut: boolean; // since the page was opened: it sends and stores nothing any more
  savedAt?: string; // the server's time
  clock: Clock;
  status: Take["status"];
};

/** By statement: the server gives them back in another order. */
const same = (a: Given | undefined, b: Given | undefined) =>
  a && b && typeof a === "object" && typeof b === "object"
    ? Object.keys(a).length === Object.keys(b).length &&
      Object.entries(a).every(([id, value]) => b[id] === value)
    : a === b;
export const isUnsaved = (a: Answer) => !!a.sent || !!a.elsewhere || !same(a.answer, a.counted);

/** As the server counts it: every statement answered, a text that is not blank. */
export const isAnswered = (item: TakeItem, given: Given | undefined) =>
  typeof given === "object" && given
    ? Object.keys(given).length === item.options.length
    : !!given?.trim();

const PAUSE = 1000; // after a change
const LONGEST = 10_000; // while typing does not pause
const RETRY = 3000;
// In the ten seconds after the deadline.
const LAST_PATIENCE = 2500;
const LAST_RETRY = 1000;
// In characters: at most three bytes each, so under the server's 1 MiB.
const PART = 300_000;
/** A saving that hangs is given up and repeated: longer for a long one on a slow line. */
const patience = (rows: SentAnswer[]) => 8000 + JSON.stringify(rows).length / 5;

/** How long a start, a handing in or a reading may take. */
export const LIMIT = 15_000;

/** Fails when `request` takes longer. It may still arrive: the same again is stored once. */
export function within<T>(ms: number, request: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const over = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms);
  });
  return Promise.race([request, over]).finally(() => clearTimeout(timer));
}

/** The open sheets, with what no storage keeps of them. */
const sheets = new Set<{ account: number; unkept: () => number }>();
/** The answers that only an open page holds: the sign-out warning counts them too. */
export const countUnkeptAnswers = (account: number) =>
  [...sheets].reduce((sum, s) => sum + (s.account === account ? s.unkept() : 0), 0);

/** The answers of an attempt: on the screen at once, in this browser's storage until the server has
 * taken them, and sent one saving at a time (docs/slices/3-slice-3.md, Deviations). `put` sends
 * them; it fails when there is no knowing whether they arrived. */
export function openAnswers(
  account: number,
  take: Take,
  put: (answers: SentAnswer[]) => Promise<SavedAnswers | "refused">,
) {
  const key = attemptDraftKey(account, take.id);
  const mark = signOutMark();
  const kept: Record<string, string> = {}; // as this page stored them: another tab's stay
  const unkept = new Set<number>(); // unsaved, and not in the storage as they are on the screen
  const sheet = {
    account,
    unkept: () =>
      signedOut()
        ? Object.values(state.of).filter(isUnsaved).length
        : // Counted once where the storage still has an older one.
          [...unkept].filter((item) => !readDraft(key)?.[item]).length,
  };
  const listeners = new Set<() => void>();
  let state: Answers = {
    of: {},
    failed: false,
    stored: true,
    signedOut: false,
    clock: take.clock,
    status: take.status,
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waitingSince: number | undefined;
  let saving: Promise<void> | undefined;
  let overtake: (() => void) | undefined; // ends the wait for the saving that is out
  let open = false;

  function set(change: Partial<Answers>) {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  }
  const one = (item: number) => state.of[item] as Answer;
  const setOne = (item: number, answer: Answer) => set({ of: { ...state.of, [item]: answer } });

  function signedOut() {
    if (!state.signedOut && signedOutSince(mark)) set({ signedOut: true, stored: false });
    return state.signedOut;
  }

  /** What can go out now. After a sign-out nothing does: the session may be somebody else's. */
  const sendable = () =>
    signedOut()
      ? []
      : Object.entries(state.of)
          .filter(([, a]) => isUnsaved(a) && !a.elsewhere && !a.refused && !a.late)
          .map(([item]) => Number(item));

  function store(items: number[]) {
    if (signedOut()) return;
    const draft = readDraft(key) ?? {};
    const texts: Record<string, string> = {};
    for (const item of items) {
      const { answer, sent, base, number } = one(item);
      if (isUnsaved(one(item))) {
        const text = JSON.stringify({ answer, sent, number });
        texts[item] = text;
        draft[item] = { text, expected: base };
      } else if (draft[item]?.text === kept[item]) delete draft[item];
    }
    const written = writeDraft(key, draft);
    if (written) Object.assign(kept, texts);
    for (const item of items)
      if (written || !texts[item]) unkept.delete(item);
      else unkept.add(item);
    set({ stored: unkept.size === 0 });
  }

  /** It only comes nearer: a class may close early, and neither an older reading nor a reply long
   * on its way moves it back. */
  const moved = ({ ahead, deadline }: Clock): Clock => ({
    ahead: Math.max(ahead, state.clock.ahead),
    deadline: Math.min(deadline, state.clock.deadline),
  });

  /** Whether it was news. It confirms only what its saving carried: that one may have been given up
   * and the answer sent on since. */
  function heard(reply: SavedAnswers, rows: SentAnswer[]) {
    const of = { ...state.of };
    let unclear = false;
    const news = reply.answers.filter(({ item }) => {
      const row = rows.find((r) => r.item === item);
      const { sent } = one(item);
      return row && sent && sent.seq === row.seq && same(sent.answer, row.answer);
    });
    for (const { item, seq, taken, newer_elsewhere, given } of news) {
      const { sent, ...was } = of[item] as Answer;
      if (taken) of[item] = { ...was, base: seq, counted: sent?.answer };
      else if (newer_elsewhere && same(given, was.answer))
        of[item] = { ...was, base: seq, counted: given };
      else if (reply.status !== "running") of[item] = { ...was, sent, late: true };
      else if (newer_elsewhere) of[item] = { ...was, elsewhere: { seq, answer: given } };
      else unclear = true;
    }
    set({
      of,
      status: state.status === "running" ? reply.status : state.status, // it never runs again
      clock: moved(clockOf(reply)),
      ...(news.some(({ item }) => !isUnsaved(of[item] as Answer)) && {
        savedAt: reply.now,
      }),
    });
    store(news.map((a) => a.item));
    if (unclear) throw new Error("not taken");
    return news.length > 0;
  }

  /** The reply to a saving given up still counts, and what waited behind it goes at once. */
  function heardLate(reply: SavedAnswers | "refused", rows: SentAnswer[]) {
    if (!open || reply === "refused" || !heard(reply, rows)) return;
    set({ failed: false });
    if (saving) overtake?.();
    else next();
  }

  async function send() {
    clearTimeout(timer);
    waitingSince = undefined;
    let due = sendable();
    let alone = false; // after a refusal of several: which one it is about is found one by one
    while (due.length) {
      const part: number[] = [];
      const rows: SentAnswer[] = [];
      let size = 0;
      for (const item of due) {
        const a = one(item);
        const sent = a.sent ?? { seq: a.base + 1, answer: a.answer };
        size += JSON.stringify(sent.answer).length + 100;
        if (part.length && (alone || size > PART)) break;
        setOne(item, { ...a, sent });
        part.push(item);
        rows.push({ item, ...sent, base: a.base });
      }
      store(part); // before it goes: after a reload the same is sent again
      try {
        const left = Math.max(0, timeLeft(state.clock)) + LAST_PATIENCE;
        const ms = ended() ? patience(rows) : Math.min(patience(rows), left);
        const out = put(rows);
        let waiting = true;
        out.then((late) => waiting || heardLate(late, rows)).catch(() => {}); // the retry says it
        const overtaken = new Promise<void>((resolve) => (overtake = resolve));
        const reply = await within(ms, Promise.race([out, overtaken])).finally(
          () => (waiting = false),
        );
        if (!reply) break;
        if (reply !== "refused") heard(reply, rows);
        else if (part.length > 1) {
          alone = true;
          continue;
        } else {
          const [item] = part as [number];
          setOne(item, { ...one(item), sent: undefined, refused: true });
          store(part);
        }
      } catch {
        return set({ failed: true });
      }
      due = due.slice(part.length);
    }
    set({ failed: false });
  }

  /** The server takes nothing more: it is only asked what became of the rest. */
  const ended = () => timeLeft(state.clock) < -GRACE;

  /** One saving at a time: who asks meanwhile waits for the one that is out. */
  function save() {
    saving ??= send().finally(() => {
      saving = undefined;
      next();
    });
    return saving;
  }
  function next() {
    if (!sendable().length) return;
    if (timeLeft(state.clock) > 0 || ended()) schedule(state.failed ? RETRY : PAUSE);
    else schedule(state.failed ? LAST_RETRY : 0);
  }
  function schedule(ms: number) {
    clearTimeout(timer);
    if (open) timer = setTimeout(save, ms);
  }
  const saveNow = () => void (sendable().length && save());

  function read(taken: Take) {
    const of = { ...state.of };
    const settled: number[] = [];
    for (const [i, { id, given, seq }] of taken.items.entries()) {
      const was = of[id];
      const fresh = { number: i + 1, answer: given, counted: given, base: seq };
      if (!was || (!isUnsaved(was) && seq > was.base)) of[id] = fresh;
      else if (was.counted === undefined) {
        // Over an answer this device had not seen nothing is assumed: the saving asks.
        if (!was.sent && same(was.answer, given)) of[id] = fresh;
        else if (seq === was.base) of[id] = { ...was, counted: given };
        settled.push(id);
      }
    }
    set({ of, status: taken.status, clock: moved(taken.clock) });
    if (settled.length) store(settled);
    if (open) saveNow();
  }

  for (const [item, { text, expected }] of Object.entries(readDraft(key) ?? {})) {
    state.of[Number(item)] = { ...JSON.parse(text), base: expected ?? 0 };
    kept[item] = text;
  }
  read(take);

  return {
    get: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** While the page is open: retries, and a saving at once when a field is left, the tab hides or
     * the network is back. */
    start: () => {
      open = true;
      sheets.add(sheet);
      saveNow();
      window.addEventListener("online", saveNow);
      document.addEventListener("visibilitychange", saveNow);
      document.addEventListener("focusout", saveNow);
      return () => {
        open = false;
        sheets.delete(sheet);
        clearTimeout(timer);
        window.removeEventListener("online", saveNow);
        document.removeEventListener("visibilitychange", saveNow);
        document.removeEventListener("focusout", saveNow);
      };
    },
    read,
    saveNow,
    change: (item: number, typed: Given) => {
      // Half of a surrogate pair and a NUL cannot be stored; an empty text is no answer.
      const answer =
        typeof typed === "string"
          ? typed.replace(/\p{Cs}/gu, "�").replaceAll("\0", "") || null
          : typed;
      setOne(item, { ...one(item), answer, refused: undefined });
      store([item]);
      waitingSince ??= performance.now();
      schedule(Math.min(PAUSE, Math.max(0, waitingSince + LONGEST - performance.now())));
    },
    /** One's own answer goes over the one from elsewhere, or that one is taken. */
    choose: (item: number, own: boolean) => {
      const { elsewhere, ...was } = one(item);
      if (!elsewhere) return;
      const { seq, answer } = elsewhere;
      setOne(item, {
        number: was.number,
        answer: own ? was.answer : answer,
        counted: answer,
        base: seq,
      });
      store([item]);
      saveNow();
    },
    /** Sends all there is. Whether the server now has every answer. */
    flush: async () => {
      do await save();
      while (!state.failed && sendable().length);
      return !Object.values(state.of).some(isUnsaved);
    },
  };
}
export type AttemptAnswers = ReturnType<typeof openAnswers>;
