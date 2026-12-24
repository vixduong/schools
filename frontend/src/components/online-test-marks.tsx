import { useIsFetching, useMutation, useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { api } from "@/api/client";
import { type ItemMark, type Marking, markingKey, type Paper, paperQuery } from "@/api/grading";
import { TESTS_KEY } from "@/api/online-tests";
import { meQuery } from "@/api/queries";
import { ConflictChoice } from "@/components/draft-controls";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  confirmDraft,
  type DraftEdit,
  markDraftKey,
  readDraft,
  useDraftedEdits,
} from "@/lib/drafts";
import {
  isPoints,
  isSame,
  MARK_REFUSED,
  markFailure,
  type Problem,
  refusedMarks,
  type TypedMark,
  typedMark,
} from "@/lib/grading";
import { FormFailure } from "@/lib/messages";
import { pointsText, sentPoints } from "@/lib/online-tests";

type Edits = Record<string, DraftEdit>;
const keyOf = (attempt: number, item: number) => `${attempt}:${item}`;
/** The attempt and the question a typed mark is for. */
export const placeOf = (key: string) => key.split(":").map(Number) as [number, number];

const LEAVE =
  "Còn điểm chưa lưu. Những gì đã nhập còn trong bản nháp trên máy này, nhưng chưa được lưu. Rời trang?";

/** The marks typed for a class's papers and not saved yet, whichever paper is on the screen: each
 * is held by its attempt and question, with the mark it was typed over, and is sent by those. */
export function useMarks(account: number, test: number, schoolClass: number) {
  const queryClient = useQueryClient();
  const draftId = markDraftKey(account, test, schoolClass);
  const { edits, setEdits, pending, setPending } = useDraftedEdits({
    draftId,
    editable: true,
    openParts: () => new Set(Object.keys(readDraft(draftId) ?? {})),
    leaveMessage: () => LEAVE,
  });
  // Each with the text it was said of: what is typed since is not refused.
  const [problems, setProblems] = useState<Record<string, { of: string; code: Problem }>>({});
  const forget = (key: string) => setProblems(({ [key]: _gone, ...rest }) => rest);

  /** The marks that count now, wherever they are shown: after them comes the reading. */
  function showMarks(attempt: number, marks: Map<number, ItemMark | null>) {
    queryClient.setQueryData<Paper>(
      paperQuery(test, attempt).queryKey,
      (old) =>
        old && {
          ...old,
          items: old.items.map((i) => ({ ...i, mark: marks.get(i.id) ?? i.mark })),
        },
    );
    queryClient.setQueriesData<Marking>(
      { queryKey: markingKey(test) },
      (old) =>
        old && {
          ...old,
          answers: old.answers.map((a) =>
            a.attempt === attempt ? { ...a, mark: marks.get(old.item.id) ?? a.mark } : a,
          ),
        },
    );
  }

  async function savePaper(attempt: number, sent: Edits, hideNames: boolean) {
    const { data, response, error } = await api.PUT(
      "/api/online-tests/tests/{id}/attempts/{attempt}/marks/",
      {
        params: { path: { id: test, attempt }, query: hideNames ? { hide_names: true } : {} },
        body: {
          marks: Object.entries(sent).map(([key, { text, expected }]) => {
            const { points, comment } = JSON.parse(text) as TypedMark;
            const item = placeOf(key)[1];
            return { item, points: sentPoints(points), comment: comment.trim(), expected };
          }),
        },
      },
    );
    if (data) {
      const marks = new Map(data.items.map((item) => [item.id, item.mark]));
      confirmDraft(draftId, sent); // also when the page was left meanwhile
      Object.keys(sent).forEach(forget);
      // Typed again since: over this mark now, or one's own would read as somebody else's.
      setEdits((current) =>
        Object.fromEntries(
          Object.entries(current).map(([key, edit]) => [
            key,
            sent[key] && edit.expected === sent[key].expected
              ? { ...edit, expected: marks.get(placeOf(key)[1])?.id ?? null }
              : edit,
          ]),
        ),
      );
      showMarks(attempt, marks);
      return true;
    }
    const refused = response.status === 400 ? refusedMarks(error) : undefined;
    if (!refused) throw markFailure(response.status, error);
    setProblems((current) => ({
      ...current,
      ...Object.fromEntries(
        refused.map((r) => {
          const key = keyOf(attempt, r.item);
          return [key, { of: sent[key]?.text ?? "", code: r.code }];
        }),
      ),
    }));
    showMarks(attempt, new Map(refused.map((r) => [r.item, r.current])));
    return false;
  }

  const save = useMutation({
    mutationFn: async ({ sent, hideNames }: { sent: Edits; hideNames: boolean }) => {
      const papers = new Map<number, Edits>();
      let whole = true;
      for (const [key, edit] of Object.entries(sent)) {
        const [attempt] = placeOf(key);
        if (isPoints((JSON.parse(edit.text) as TypedMark).points))
          papers.set(attempt, { ...papers.get(attempt), [key]: edit });
        else {
          whole = false;
          setProblems((current) => ({ ...current, [key]: { of: edit.text, code: "not_points" } }));
        }
      }
      // One after the other: the server takes the marks of a test in turns.
      for (const [attempt, marks] of papers) {
        // Signed out meanwhile: the session may be somebody else's by now.
        if (queryClient.getQueryData(meQuery.queryKey)?.account.id !== account)
          throw new Error("signed out");
        whole = (await savePaper(attempt, marks, hideNames)) && whole;
      }
      if (!whole) throw new FormFailure("Có điểm chưa lưu được. Xem lại các câu được báo lỗi.", {});
    },
    // Saved or not, the papers are the server's word. A failure is said without waiting for it.
    onSettled: (_, error) => {
      const read = queryClient.invalidateQueries({ queryKey: TESTS_KEY });
      return error ? undefined : read;
    },
  });
  const reading = useIsFetching({ queryKey: [...TESTS_KEY, test] }) > 0;
  const lost = !!save.error && !(save.error instanceof FormFailure);

  return {
    edits,
    problemOf(key: string) {
      const problem = problems[key];
      return problem && problem.of === edits[key]?.text ? problem.code : undefined;
    },
    pending,
    save,
    unsaved: Object.keys(edits).length,
    busy: save.isPending || (lost && reading), // after a lost answer the papers are read first
    submit: (hideNames: boolean) => save.mutate({ sent: edits, hideNames }),
    restore() {
      setEdits((current) => ({ ...pending, ...current }));
      setPending(null);
    },
    drop: () => setPending(null),
    change(attempt: number, item: number, mark: ItemMark | null, part: Partial<TypedMark>) {
      const key = keyOf(attempt, item);
      setEdits(({ [key]: current, ...others }): Edits => {
        const typed = { ...(current ? JSON.parse(current.text) : typedMark(mark)), ...part };
        // While another is on its way the old mark typed back is a change, not the end of one.
        const onItsWay = save.isPending && !!save.variables.sent[key];
        if (isSame(typed, mark) && !onItsWay) return others;
        // The mark it was typed over stays: a reading must not move it past somebody else's.
        const expected = current ? current.expected : (mark?.id ?? null);
        return { ...others, [key]: { text: JSON.stringify(typed), expected } };
      });
      forget(key);
    },
    /** One's own goes over the mark that came meanwhile, or that one is taken. */
    choose(attempt: number, item: number, mark: ItemMark | null, own: boolean) {
      const key = keyOf(attempt, item);
      setEdits(({ [key]: current, ...others }) =>
        own && current ? { ...others, [key]: { ...current, expected: mark?.id ?? null } } : others,
      );
      forget(key);
    },
  };
}
export type Marks = ReturnType<typeof useMarks>;

/** Enter goes from points to points, and after the last to the saving. */
function toNextPoints(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key !== "Enter") return;
  event.preventDefault();
  const fields = [
    ...(event.currentTarget.form?.querySelectorAll<HTMLInputElement>("[data-points]") ?? []),
  ];
  const next = fields[fields.indexOf(event.currentTarget) + 1];
  next?.select();
  (next ?? document.getElementById("save-marks"))?.focus();
}

const byWhom = (mark: ItemMark) => mark.by_name ?? "Máy";
const ofPoints = (points: string, of: string) => `${pointsText(points)}/${pointsText(of)} điểm`;

/** The points and the comment of one question of one paper. `whose` ends the fields' names: "câu
 * 2", "của Nguyễn An". */
export function MarkFields({
  marks,
  attempt,
  item,
  mark,
  whose,
  hint,
  children,
}: {
  marks: Marks;
  attempt: number;
  item: { id: number; points: string };
  mark: ItemMark | null;
  whose: string;
  hint?: string;
  children?: ReactNode;
}) {
  const key = keyOf(attempt, item.id);
  const id = `mark-${attempt}-${item.id}`;
  const edit = marks.edits[key];
  const typed = edit ? (JSON.parse(edit.text) as TypedMark) : typedMark(mark);
  const stale = !!edit && edit.expected !== (mark?.id ?? null) && !isSame(typed, mark);
  const problem = stale ? undefined : marks.problemOf(key);
  const invalid = { "aria-invalid": true, "aria-describedby": `${id}-error` };
  const change = (part: Partial<TypedMark>) => marks.change(attempt, item.id, mark, part);
  const choose = (own: boolean) => {
    marks.choose(attempt, item.id, mark, own);
    document.getElementById(id)?.focus(); // the buttons go
  };
  return (
    <div className="grid gap-2">
      <div className="grid gap-x-4 gap-y-2 sm:grid-cols-[auto_minmax(0,1fr)]">
        <div className="grid content-start gap-1">
          <label htmlFor={id} className="text-sm font-semibold">
            Điểm<span className="sr-only"> {whose}</span>
          </label>
          <div className="flex items-center gap-2 tabular-nums">
            <Input
              id={id}
              data-points
              className="w-20"
              inputMode="decimal"
              autoComplete="off"
              value={typed.points}
              onChange={(event) => change({ points: event.target.value })}
              onKeyDown={toNextPoints}
              {...((stale || (problem && problem !== "comment_required")) && invalid)}
            />
            /{pointsText(item.points)}
          </div>
        </div>
        <div className="grid gap-1">
          <label htmlFor={`${id}-comment`} className="text-sm font-semibold">
            Nhận xét<span className="sr-only"> {whose}</span>
          </label>
          <Textarea
            id={`${id}-comment`}
            className="min-h-16"
            maxLength={1000}
            value={typed.comment}
            onChange={(event) => change({ comment: event.target.value })}
            {...(problem === "comment_required" && invalid)}
          />
        </div>
      </div>
      {hint && <p className="text-sm text-ink-3">{hint}</p>}
      {problem && (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {MARK_REFUSED[problem]}
        </p>
      )}
      {stale && mark && (
        <div className="grid gap-1 text-sm">
          <p id={`${id}-error`} role="alert" className="text-destructive [overflow-wrap:anywhere]">
            {byWhom(mark)} vừa chấm {ofPoints(mark.points, item.points)}
            {mark.comment && `: “${mark.comment}”`}. Chọn điểm được tính.
          </p>
          <ConflictChoice
            name={whose}
            takeLabel="Lấy điểm kia"
            disabled={marks.save.isPending}
            onKeep={() => choose(true)}
            onTake={() => choose(false)}
          />
        </div>
      )}
      {(children || edit || mark?.by_name) && (
        <p className="flex flex-wrap items-center gap-x-4 text-sm text-ink-3">
          {edit ? "Chưa lưu" : mark?.by_name && <span>{mark.by_name} chấm</span>}
          {children}
        </p>
      )}
    </div>
  );
}

/** A question the app marked: its mark in words, and the fields once it is to be corrected. */
export function AppMarked({
  marks,
  attempt,
  item,
  mark,
  number,
  children,
}: {
  marks: Marks;
  attempt: number;
  item: { id: number; points: string };
  mark: ItemMark | null;
  number: number;
  children?: ReactNode; // what else may be done with the question
}) {
  const [open, setOpen] = useState(false);
  const typed = !!marks.edits[keyOf(attempt, item.id)];
  if (open || typed)
    return (
      <MarkFields
        marks={marks}
        attempt={attempt}
        item={item}
        mark={mark}
        whose={`câu ${number}`}
        hint="Ghi lý do sửa ở phần nhận xét: học sinh đọc được."
      >
        {children}
      </MarkFields>
    );
  return (
    <div className="grid gap-1 text-sm">
      {mark && (
        <p>
          <span className="font-semibold">
            {byWhom(mark)} chấm: {ofPoints(mark.points, item.points)}
          </span>
          {mark.comment && <span className="[overflow-wrap:anywhere]"> · {mark.comment}</span>}
        </p>
      )}
      <div className="flex flex-wrap gap-x-4">
        <Button
          type="button"
          variant="quiet"
          aria-label={`Sửa điểm câu ${number}`}
          onClick={() => {
            setOpen(true);
            setTimeout(() => document.getElementById(`mark-${attempt}-${item.id}`)?.focus());
          }}
        >
          Sửa điểm
        </Button>
        {children}
      </div>
    </div>
  );
}
