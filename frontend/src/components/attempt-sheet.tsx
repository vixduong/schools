import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useBlocker } from "@tanstack/react-router";
import { CheckIcon, FlagIcon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { api } from "@/api/client";
import { attemptQuery, MY_TESTS_KEY, type SentAnswer, type Take } from "@/api/my-tests";
import { meQuery } from "@/api/queries";
import { AttemptQuestion, focusQuestion } from "@/components/attempt-question";
import { FormError } from "@/components/auth-page";
import { ContentView } from "@/components/content/content-view";
import { PageHead } from "@/components/page-head";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  type Answer,
  type Answers,
  type AttemptAnswers,
  type Clock,
  GRACE,
  isAnswered,
  isUnsaved,
  LIMIT,
  openAnswers,
  timeLeft,
  within,
} from "@/lib/attempts";
import { FormFailure, refusal } from "@/lib/messages";
import { sayTime, schoolClockTime } from "@/lib/online-tests";
import { cn } from "@/lib/utils";

const LEAVE =
  "Còn câu trả lời chưa gửi được. Câu trả lời được giữ trên máy này và chỉ gửi đi khi mở lại bài trước lúc hết giờ. Rời trang?";
const LEAVE_UNKEPT =
  "Còn câu trả lời chưa gửi được, và máy này không giữ được. Rời trang thì câu trả lời đó sẽ mất. Rời trang?";
const FAILED = "Không nộp được bài. Tải lại trang rồi thử lại.";
const NOT_SENT =
  "Chưa nộp được: còn câu trả lời chưa gửi được. Bài vẫn đang làm; có mạng lại thì bấm nộp lần nữa.";
const UNKNOWN =
  "Chưa biết bài đã nộp chưa vì mất kết nối. Trang đang hỏi lại máy chủ; nếu bài chưa nộp thì bấm nộp lần nữa.";

/** The server found these unanswered, and has not taken the test. */
class Unanswered extends Error {
  constructor(readonly items: number[]) {
    super("unanswered");
  }
}

/** An attempt on this device: its questions while it runs, what became of it once the server says
 * it is over. */
export function AttemptSheet({
  account,
  take,
  isFetching,
  onRead,
}: {
  account: number;
  take: Take;
  isFetching: boolean;
  onRead: () => void;
}) {
  const queryClient = useQueryClient();
  const [answers] = useState(() =>
    openAnswers(account, take, async (rows: SentAnswer[]) => {
      const { data, response } = await api.PUT("/api/online-tests/my-attempts/{id}/answers/", {
        params: { path: { id: take.id } },
        body: { answers: rows },
      });
      if (data) return data;
      if (response.status === 400) return "refused";
      // The session may be over, or somebody else's by now: whoever it is decides what is shown.
      if ([401, 403, 404].includes(response.status))
        void queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
      throw new Error(`HTTP ${response.status}`);
    }),
  );
  const state = useSyncExternalStore(answers.subscribe, answers.get);
  useEffect(() => answers.start(), [answers]);
  useEffect(() => answers.read(take), [answers, take]);

  const running = take.status === "running";
  // A saving may be the first to hear that it is over.
  const ended = running && state.status !== "running";
  const read = useEffectEvent(onRead);
  useEffect(() => {
    if (ended) read();
  }, [ended]);

  const unsaved = Object.values(state.of).filter(isUnsaved);
  useBlocker({
    shouldBlockFn: async ({ next }) => {
      if (next.pathname === "/login" || (await answers.flush())) return false;
      return !window.confirm(answers.get().stored ? LEAVE : LEAVE_UNKEPT);
    },
    enableBeforeUnload: running && unsaved.length > 0,
    disabled: !running || unsaved.length === 0,
  });

  const [wasRunning] = useState(running);
  return (
    <>
      <PageHead
        title={
          <span className="block text-3xl [overflow-wrap:anywhere] sm:text-4xl">{take.title}</span>
        }
        lead={take.number > 1 ? `${take.subject_name} · lần ${take.number}` : take.subject_name}
        art="gradebook"
      />
      {running ? (
        <Running
          account={account}
          take={take}
          answers={answers}
          state={state}
          unsaved={unsaved}
          isFetching={isFetching}
          onRead={onRead}
        />
      ) : (
        <Over take={take} unsaved={unsaved} focus={wasRunning} />
      )}
    </>
  );
}

/** After the end: when, by whom, and what on this device came too late. */
function Over({ take, unsaved, focus }: { take: Take; unsaved: Answer[]; focus: boolean }) {
  const said = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (focus) said.current?.focus(); // the questions and their buttons are gone
  }, [focus]);
  const lost = unsaved
    .filter((a) => a.late || a.elsewhere || a.refused)
    .map((a) => a.number)
    .sort((a, b) => a - b);
  return (
    <div className="grid max-w-3xl gap-3">
      <p ref={said} tabIndex={-1} className="text-lg font-semibold">
        {take.submitted_by === "time" && "Hết giờ. "}Bài đã nộp lúc{" "}
        {take.submitted_at && sayTime(take.submitted_at)}.
      </p>
      {unsaved.length > lost.length && (
        <p role="status" className="italic text-ink-3">
          Đang hỏi máy chủ về {unsaved.length - lost.length} câu trả lời còn trên máy này…
        </p>
      )}
      {lost.length > 0 && (
        <FormError
          message={`Câu ${lost.join(", ")} trả lời trên máy này không đến kịp trước lúc nộp nên không được tính.`}
        />
      )}
      <p>
        <Link to="/my-tests" className="underline underline-offset-4">
          Về danh sách bài kiểm tra
        </Link>
      </p>
    </div>
  );
}

function Running({
  account,
  take,
  answers,
  state,
  unsaved,
  isFetching,
  onRead,
}: {
  account: number;
  take: Take;
  answers: AttemptAnswers;
  state: Answers;
  unsaved: Answer[];
  isFetching: boolean;
  onRead: () => void;
}) {
  const over = useOver(state.clock, onRead, answers);
  const [flags, toggleFlag] = useFlags(`attempt-flags:${account}:${take.id}`);
  const [asking, setAsking] = useState(false);
  const numberOf = new Map(take.items.map((item, i) => [item.id, i + 1]));
  const given = take.items.filter((item) => isAnswered(item, state.of[item.id]?.answer));
  const missing = take.items.filter((item) => !given.includes(item)).map((item) => item.id);
  /** "câu 2, 5" */
  const named = (items: number[]) => `câu ${items.map((id) => numberOf.get(id)).join(", ")}`;
  const check = take.items
    .map((item) => item.id)
    .filter((id) => state.of[id]?.elsewhere || state.of[id]?.refused);

  const queryClient = useQueryClient();
  const handIn = useMutation({
    mutationFn: async (asked: number[]) => {
      if (check.length)
        throw new FormFailure(`Chưa nộp được: xem lại ${named(check)} trước khi nộp.`, {});
      if (!(await answers.flush())) throw new FormFailure(NOT_SENT, {});
      const { data, response, error } = await within(
        LIMIT,
        api.POST("/api/online-tests/my-attempts/{id}/submit/", {
          params: { path: { id: take.id } },
          body: { unanswered_ok: asked.length > 0 },
        }),
      );
      if (data) return data;
      const found = (error as { unanswered?: number[] } | undefined)?.unanswered;
      if (response.status === 400 && found) throw new Unanswered(found);
      throw refusal(response.status, error, FAILED);
    },
    onSuccess: async (data) => {
      const { queryKey } = attemptQuery(account, take.id);
      await queryClient.cancelQueries({ queryKey }); // a reading from before would open it again
      queryClient.setQueryData(queryKey, { ...take, ...data, items: [] } as Take);
    },
    // Handed in or not is the server's word. A failure is said without waiting for it.
    onSettled: (_, error) => {
      const read = queryClient.invalidateQueries({ queryKey: MY_TESTS_KEY });
      return error ? undefined : read;
    },
  });
  const unanswered = handIn.error instanceof Unanswered ? handIn.error.items : missing;

  return (
    <>
      {take.instructions && (
        <section aria-label="Lời dặn" className="max-w-3xl">
          <ContentView document={take.instructions} />
        </section>
      )}
      <div className="grid items-start gap-x-12 gap-y-2 lg:grid-cols-[minmax(0,48rem)_16rem]">
        <nav
          aria-label="Danh sách câu"
          className="grid gap-2 lg:sticky lg:top-32 lg:col-start-2 lg:max-h-[calc(100dvh-14rem)] lg:overflow-y-auto lg:p-1"
        >
          <p
            id="numbers"
            tabIndex={-1}
            className="scroll-mt-4 text-sm font-semibold sm:scroll-mt-32"
          >
            Đã trả lời {given.length}/{take.items.length} câu
          </p>
          <ol className="flex flex-wrap gap-2">
            {take.items.map((item, i) => {
              const done = given.includes(item);
              const flagged = flags.includes(item.id);
              return (
                <li key={item.id}>
                  <Button
                    variant={done ? "default" : "secondary"}
                    className="gap-1 px-3 tabular-nums"
                    aria-label={`Câu ${i + 1}, ${done ? "đã trả lời" : "chưa trả lời"}${flagged ? ", đã đánh dấu" : ""}`}
                    onClick={() => focusQuestion(item.id)}
                  >
                    {i + 1}
                    {done && <CheckIcon aria-hidden="true" className="size-3" />}
                    {flagged && <FlagIcon aria-hidden="true" className="size-3 fill-current" />}
                  </Button>
                </li>
              );
            })}
          </ol>
        </nav>
        {/* The bar below must not cover what the keyboard is on. */}
        <ol className="max-w-3xl divide-y divide-border lg:col-start-1 lg:row-start-1 [&_:is(input,textarea,button)]:scroll-mb-32">
          {take.items.map((item, i) => (
            <AttemptQuestion
              key={item.id}
              item={item}
              number={i + 1}
              answer={state.of[item.id] as Answer}
              answers={answers}
              closed={over}
              flagged={flags.includes(item.id)}
              onFlag={toggleFlag}
            />
          ))}
        </ol>
      </div>

      <div className="sticky bottom-0 z-[var(--z-sticky)] -mx-2 flex flex-wrap items-center gap-x-6 gap-y-1 border-t-[1.5px] border-foreground bg-card px-2 py-3">
        <TimeLeft clock={state.clock} onJump={onRead} />
        <SaveState
          state={state}
          unsaved={unsaved.length}
          held={check.length}
          over={over}
          check={check.length ? named(check) : ""}
        />
        <Button
          className="ml-auto"
          disabled={over}
          onClick={() => {
            handIn.reset();
            setAsking(true);
          }}
        >
          Nộp bài
        </Button>
      </div>

      {asking && (!over || handIn.isPending) && (
        <Dialog open onOpenChange={(open) => !open && !handIn.isPending && setAsking(false)}>
          <DialogContent showCloseButton={!handIn.isPending}>
            <DialogHeader>
              <DialogTitle>Nộp bài?</DialogTitle>
              <DialogDescription>Nộp rồi thì không sửa được câu trả lời nữa.</DialogDescription>
            </DialogHeader>
            {unanswered.length > 0 ? (
              <p role="status" className="font-semibold">
                Chưa trả lời đủ: {named(unanswered)}.
              </p>
            ) : (
              <p>Đã trả lời đủ {take.items.length} câu.</p>
            )}
            <FormError message={failure(handIn.error)} />
            <DialogFooter>
              <Button
                variant="secondary"
                disabled={handIn.isPending}
                onClick={() => setAsking(false)}
              >
                Làm tiếp
              </Button>
              <Button
                // After a failure the reading may say it is handed in: not sent again before.
                disabled={handIn.isPending || (handIn.isError && isFetching)}
                onClick={() => handIn.mutate(unanswered)}
              >
                {handIn.isPending ? "Đang nộp…" : unanswered.length > 0 ? "Nộp luôn" : "Nộp bài"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

function failure(error: Error | null) {
  if (!error || error instanceof Unanswered) return undefined;
  return error instanceof FormFailure ? error.form : UNKNOWN;
}

/** Whether the time is over. Then what is typed goes out at once, and after the server's ten
 * seconds the attempt is read until the server says it has ended. */
function useOver(clock: Clock, onRead: () => void, answers: AttemptAnswers) {
  const [over, setOver] = useState(() => timeLeft(clock) <= 0);
  useEffect(() => {
    const left = timeLeft(clock);
    setOver(left <= 0);
    if (left <= 0) return;
    const timer = setTimeout(() => setOver(true), left);
    return () => clearTimeout(timer);
  }, [clock]);
  const read = useEffectEvent(() => {
    if (timeLeft(clock) < -GRACE) onRead();
  });
  useEffect(() => {
    if (!over) return;
    answers.saveNow();
    const poll = setInterval(read, 2000);
    return () => clearInterval(poll);
  }, [over, answers]);
  return over;
}

const MINUTE = 60_000;
/** The last of the 10, 5 and 1 minutes that `left` has passed. */
const markOf = (left: number) => [1, 5, 10].find((minutes) => left <= minutes * MINUTE);

/** "Còn 24:10", said aloud at 10, 5 and 1 minutes only. */
function TimeLeft({ clock, onJump }: { clock: Clock; onJump: () => void }) {
  const [left, setLeft] = useState(() => timeLeft(clock));
  const [spoken, setSpoken] = useState("");
  const mark = useRef(markOf(left));
  const skew = useRef<number>(undefined);
  const tick = useEffectEvent(() => {
    const now = timeLeft(clock);
    setLeft(now);
    if (mark.current !== markOf(now)) {
      mark.current = markOf(now);
      if (now > 0) setSpoken(`Còn ${Math.ceil(now / MINUTE)} phút`);
    }
    // The two run apart when the device slept, or when its clock was set: the server is asked.
    const apart = Date.now() - performance.now();
    if (Math.abs(apart - (skew.current ?? apart)) > 2000) onJump();
    skew.current = apart;
  });
  useEffect(() => {
    tick();
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [clock]);
  const seconds = Math.max(0, Math.ceil(left / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return (
    <>
      <p role="timer" className="text-lg font-semibold tabular-nums">
        Còn {hours > 0 && `${hours}:`}
        {two(minutes)}:{two(seconds % 60)}
      </p>
      <p role="status" aria-label="Báo giờ" className="sr-only">
        {spoken}
      </p>
    </>
  );
}

/** What the server has of the answers. "Đã lưu" only when it has every one. */
function SaveState({
  state,
  unsaved,
  held,
  over,
  check,
}: {
  state: Answers;
  unsaved: number;
  held: number; // of them, those that wait for the student
  over: boolean;
  check: string; // "câu 2, 5"
}) {
  const waiting = unsaved - held;
  let said = "";
  if (waiting && state.signedOut)
    said =
      "Chưa lưu: bạn đã đăng xuất ở tab khác nên trang này không gửi được nữa. Chép lại câu chưa lưu rồi tải lại trang.";
  else if (over)
    said = !waiting
      ? "Đã hết giờ. Đang chờ máy chủ thu bài…"
      : state.failed
        ? `Đã hết giờ. Còn ${waiting} câu chưa gửi được, đang thử lại: đừng đóng trang.`
        : "Đã hết giờ. Đang gửi câu vừa trả lời…";
  else if (waiting && state.failed)
    said = `Chưa lưu, đang thử lại${state.stored ? "" : ". Máy này không giữ được bài: đừng đóng trang"}.`;
  else if (check) said = `Chưa lưu ${check}: cần bạn xem lại.`;
  return (
    <div className={cn("text-sm", over && "max-sm:order-last max-sm:basis-full")}>
      {/* Not said aloud each second of typing: only what goes wrong is. */}
      {!said &&
        (unsaved ? "Đang lưu…" : state.savedAt && `Đã lưu ${schoolClockTime(state.savedAt)}`)}
      <p role="status" aria-label="Lưu bài" className="font-semibold">
        {said}
      </p>
    </div>
  );
}

/** The questions marked to come back to: this tab's, for the page loaded again. */
function useFlags(key: string) {
  const [flags, setFlags] = useState<number[]>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(key) ?? "[]");
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      sessionStorage.setItem(key, JSON.stringify(flags));
    } catch {
      // only a reload forgets them
    }
  }, [key, flags]);
  const toggle = useCallback(
    (item: number) =>
      setFlags((now) => (now.includes(item) ? now.filter((id) => id !== item) : [...now, item])),
    [],
  );
  return [flags, toggle] as const;
}
