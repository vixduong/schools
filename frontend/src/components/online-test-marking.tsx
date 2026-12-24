import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import {
  type ClassAttempts,
  markingQuery,
  type PaperItem,
  paperQuery,
  testItemsQuery,
} from "@/api/grading";
import type { OnlineTestDetail } from "@/api/online-tests";
import { Field, FormError, formMessage, useFocusRefused } from "@/components/auth-page";
import { DraftBanner } from "@/components/draft-controls";
import { type Corrected, CorrectedNote, KeyDialog } from "@/components/online-test-key";
import {
  AppMarked,
  MarkFields,
  type Marks,
  placeOf,
  useMarks,
} from "@/components/online-test-marks";
import { GivenAnswer, QuestionDetail } from "@/components/question-detail";
import { LevelRadios } from "@/components/rating-sheet";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { formatAverage } from "@/lib/grades";
import { FormFailure } from "@/lib/messages";
import { pointsText, sayTime } from "@/lib/online-tests";
import { KINDS } from "@/lib/questions";

type Sitting = { id: number; name: string; unmarked: number };
const sittingsOf = (schoolClass: ClassAttempts): Sitting[] =>
  schoolClass.students.flatMap((s) =>
    (s.grading?.attempts ?? []).map(({ id, number, unmarked }) => ({
      id,
      unmarked,
      name: number > 1 ? `${s.student_name}, lần ${number}` : s.student_name,
    })),
  );

const MODES = [
  { value: "paper", label: "Theo học sinh" },
  { value: "question", label: "Theo câu" },
];

/** Marks a class's papers, one student or one written question at a time. Which one is no part of
 * the address: what is typed for the others stays while one goes from one to the next. */
export function Marking({
  account,
  test,
  schoolClass,
  first,
}: {
  account: number;
  test: OnlineTestDetail;
  schoolClass: ClassAttempts;
  first?: number; // the attempt to begin with
}) {
  const sittings = sittingsOf(schoolClass);
  const marks = useMarks(account, test.id, schoolClass.school_class);
  const [mode, setMode] = useState("paper");
  const [hideNames, setHideNames] = useState(false);
  // Chosen once: after a saving the list says of another that it is the first to wait for a mark.
  const [attempt, setAttempt] = useState(
    () => first ?? (sittings.find((s) => s.unmarked) ?? sittings[0])?.id ?? 0,
  );
  const [chosenItem, setChosenItem] = useState<number>();
  const [correcting, setCorrecting] = useState<{ item: PaperItem; number: number } | null>(null);
  const [corrected, setCorrected] = useState<Corrected[]>([]);
  const form = useRef<HTMLFormElement>(null);
  useFocusRefused(form, marks.save.error);

  const byQuestion = mode === "question";
  const items = useQuery({
    ...testItemsQuery(
      test.id,
      sittings.map((s) => s.id),
    ),
    enabled: byQuestion && sittings.length > 0,
  });
  const written = (items.data ?? [])
    .map(({ id, kind }, i) => ({ id, kind, name: `Câu ${i + 1}` }))
    .filter(({ kind }) => kind === "written");
  const item = chosenItem ?? written[0]?.id;
  const name = sittings.find((s) => s.id === attempt)?.name ?? "Bài làm";
  const hidden = byQuestion && hideNames;

  const places = byQuestion ? written : sittings;
  const at = places.findIndex((p) => p.id === (byQuestion ? item : attempt));
  const go = (id: number) => {
    if (byQuestion) setChosenItem(id);
    else setAttempt(id);
  };
  function step(by: -1 | 1) {
    const next = places[at + by];
    if (!next) return;
    go(next.id);
    setTimeout(() => {
      const heading = document.getElementById("marked");
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView?.({ block: "start" });
    });
  }

  // What is typed and not on the screen: where it is, by the id of the question or the attempt.
  const list = useQuery({
    ...markingQuery(test.id, {
      item: item ?? 0,
      school_class: schoolClass.school_class,
      hide_names: hideNames,
    }),
    enabled: byQuestion && item !== undefined,
  });
  const elsewhere = new Map<string, { where: string; show: () => void }>();
  let unnamed = 0;
  for (const key of Object.keys(marks.edits)) {
    const [ofAttempt, ofItem] = placeOf(key);
    const here = byQuestion
      ? ofItem === item &&
        (list.isPending || list.data?.answers.some((a) => a.attempt === ofAttempt))
      : ofAttempt === attempt;
    if (here) continue;
    const question = byQuestion && ofItem !== item && written.find((w) => w.id === ofItem);
    if (question)
      elsewhere.set(`question ${ofItem}`, {
        where: question.name.toLowerCase(),
        show: () => setChosenItem(ofItem),
      });
    else if (!elsewhere.has(`attempt ${ofAttempt}`)) {
      const whose = !hidden && sittings.find((s) => s.id === ofAttempt)?.name;
      if (!whose) unnamed += 1;
      elsewhere.set(`attempt ${ofAttempt}`, {
        where: whose || `chấm theo học sinh${unnamed > 1 ? ` (${unnamed})` : ""}`,
        show: () => {
          setMode("paper");
          setAttempt(ofAttempt);
        },
      });
    }
  }

  if (sittings.length === 0)
    return <p className="italic text-ink-3">Lớp chưa có bài nào đã nộp để chấm.</p>;
  const canCorrect = test.status === "published" && test.can.edit_classes; // its author's right
  return (
    <div className="grid max-w-3xl gap-6">
      <div className="grid gap-4">
        {test.items.some(({ kind }) => kind === "written") && (
          <LevelRadios
            label="Cách chấm"
            name="marking-mode"
            options={MODES}
            value={mode}
            disabled={false}
            onChange={setMode}
          />
        )}
        {byQuestion ? (
          <>
            {written.length > 0 && (
              <div className="max-w-64">
                <Field id="marking-item" label="Câu tự luận">
                  <NativeSelect
                    id="marking-item"
                    value={item}
                    onChange={(event) => setChosenItem(Number(event.target.value))}
                  >
                    {written.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
              </div>
            )}
            <div className="flex items-start gap-2">
              <Checkbox
                id="hide-names"
                className="mt-1"
                checked={hideNames}
                onCheckedChange={(checked) => setHideNames(checked === true)}
              />
              <label htmlFor="hide-names">Ẩn tên học sinh</label>
            </div>
          </>
        ) : (
          <div className="max-w-md">
            <Field id="marking-attempt" label="Bài làm">
              <NativeSelect
                id="marking-attempt"
                value={attempt}
                onChange={(event) => setAttempt(Number(event.target.value))}
              >
                {sittings.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.unmarked > 0 && ` (chờ chấm ${s.unmarked} câu)`}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          </div>
        )}
      </div>
      {marks.pending && (
        <DraftBanner
          label="Bản nháp điểm chưa lưu"
          disabled={marks.busy}
          onRestore={marks.restore}
          onDrop={marks.drop}
        >
          Còn {Object.keys(marks.pending).length} điểm chưa lưu từ lần trước
        </DraftBanner>
      )}
      {corrected.map((one) => (
        <CorrectedNote key={one.item} corrected={one} />
      ))}
      <form
        ref={form}
        noValidate
        className="grid gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          if (!marks.busy && marks.unsaved) marks.submit(hidden);
        }}
      >
        <div className="grid gap-4">
          {!byQuestion ? (
            <PaperToMark
              key={attempt}
              test={test.id}
              attempt={attempt}
              name={name}
              marks={marks}
              onCorrect={
                canCorrect ? (asked, number) => setCorrecting({ item: asked, number }) : undefined
              }
            />
          ) : items.isError ? (
            <Failed>Không tải được các câu hỏi. Kiểm tra mạng rồi tải lại trang.</Failed>
          ) : item === undefined ? (
            <Loading>Đang tải các câu hỏi…</Loading>
          ) : (
            <QuestionToMark
              key={item}
              test={test.id}
              schoolClass={schoolClass.school_class}
              item={item}
              title={written[at]?.name ?? ""}
              hideNames={hideNames}
              marks={marks}
            />
          )}
        </div>
        <div className="sticky bottom-0 z-[var(--z-sticky)] -mx-2 grid gap-2 border-t-[1.5px] border-foreground bg-card px-2 py-3">
          <FormError message={formMessage(marks.save.error)} />
          {elsewhere.size > 0 && (
            <p className="flex flex-wrap items-center gap-x-3 text-sm">
              Chưa lưu ở chỗ khác:
              {[...elsewhere].map(([place, { where, show }]) => (
                <Button
                  key={place}
                  type="button"
                  variant="quiet"
                  className="h-auto whitespace-normal"
                  aria-label={`Mở chỗ chưa lưu: ${where}`}
                  onClick={show}
                >
                  {where}
                </Button>
              ))}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button type="button" variant="secondary" disabled={at <= 0} onClick={() => step(-1)}>
              {byQuestion ? "Câu trước" : "Bài trước"}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={at < 0 || at >= places.length - 1}
              onClick={() => step(1)}
            >
              {byQuestion ? "Câu sau" : "Bài sau"}
            </Button>
            <p role="status" className="ml-auto text-sm text-ink-3">
              {marks.save.isPending
                ? "Đang lưu…"
                : marks.unsaved
                  ? `Chưa lưu ${marks.unsaved} điểm`
                  : marks.save.isSuccess
                    ? "Đã lưu"
                    : ""}
            </p>
            <Button id="save-marks" type="submit" disabled={!marks.unsaved || marks.busy}>
              Lưu điểm
            </Button>
          </div>
        </div>
      </form>
      {correcting && (
        <KeyDialog
          {...correcting}
          test={test.id}
          attempt={attempt}
          onDone={(one) => setCorrected((all) => [...all.filter((c) => c.item !== one.item), one])}
          onClose={() => setCorrecting(null)}
        />
      )}
    </div>
  );
}

const Loading = ({ children }: { children: ReactNode }) => (
  <p className="italic text-ink-3">{children}</p>
);
const Failed = ({ children }: { children: ReactNode }) => (
  <p role="alert" className="text-destructive">
    {children}
  </p>
);
const Marked = ({ children }: { children: ReactNode }) => (
  <h2
    id="marked"
    tabIndex={-1}
    className="scroll-mt-4 font-serif text-2xl font-bold [overflow-wrap:anywhere] sm:scroll-mt-32"
  >
    {children}
  </h2>
);

function PaperToMark({
  test,
  attempt,
  name,
  marks,
  onCorrect,
}: {
  test: number;
  attempt: number;
  name: string;
  marks: Marks;
  onCorrect?: (item: PaperItem, number: number) => void;
}) {
  const { data: paper, error } = useQuery(paperQuery(test, attempt));
  return (
    <>
      <Marked>{name}</Marked>
      {!paper && !error && <Loading>Đang tải bài làm…</Loading>}
      {!paper && error && (
        <Failed>
          {error instanceof FormFailure
            ? error.form
            : "Không tải được bài làm. Kiểm tra mạng rồi tải lại trang."}
        </Failed>
      )}
      {paper && (
        <>
          <p className="text-sm text-ink-3">
            Nộp lúc {sayTime(paper.submitted_at)} ·{" "}
            <span className="font-semibold text-foreground">
              {paper.result === null
                ? `còn ${paper.unmarked} câu chờ chấm`
                : `kết quả ${formatAverage(paper.result)}`}
            </span>
          </p>
          <ol className="divide-y divide-border">
            {paper.items.map((item, i) => (
              <li key={item.id} aria-label={`Câu ${i + 1}`} className="grid gap-3 py-5">
                <About number={i + 1} item={item} />
                <QuestionDetail question={item} compact />
                <GivenAnswer item={item} given={item.given} />
                {item.kind === "written" ? (
                  <MarkFields
                    marks={marks}
                    attempt={attempt}
                    item={item}
                    mark={item.mark}
                    whose={`câu ${i + 1}`}
                  />
                ) : (
                  <AppMarked
                    marks={marks}
                    attempt={attempt}
                    item={item}
                    mark={item.mark}
                    number={i + 1}
                  >
                    {onCorrect && (
                      <Button
                        type="button"
                        variant="quiet"
                        aria-label={`Sửa đáp án câu ${i + 1}`}
                        onClick={() => onCorrect(item, i + 1)}
                      >
                        Sửa đáp án
                      </Button>
                    )}
                  </AppMarked>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
    </>
  );
}

const About = ({ number, item }: { number: number; item: Pick<PaperItem, "kind" | "points"> }) => (
  <p className="text-sm text-ink-3">
    <span className="font-semibold text-foreground">Câu {number}</span> · {pointsText(item.points)}{" "}
    điểm · {KINDS[item.kind]}
  </p>
);

function QuestionToMark({
  test,
  schoolClass,
  item,
  title,
  hideNames,
  marks,
}: {
  test: number;
  schoolClass: number;
  item: number;
  title: string;
  hideNames: boolean;
  marks: Marks;
}) {
  const { data, isError } = useQuery(
    markingQuery(test, { item, school_class: schoolClass, hide_names: hideNames }),
  );
  return (
    <>
      <Marked>{title}</Marked>
      {!data && !isError && <Loading>Đang tải các bài làm…</Loading>}
      {!data && isError && (
        <Failed>Không tải được các bài làm. Kiểm tra mạng rồi tải lại trang.</Failed>
      )}
      {data && (
        <>
          <p className="text-sm text-ink-3">
            {pointsText(data.item.points)} điểm · đã chấm{" "}
            {data.answers.filter((a) => a.mark).length}/{data.answers.length} bài
          </p>
          <QuestionDetail question={data.item} compact />
          <ol className="divide-y divide-border">
            {data.answers.map((answer, i) => {
              // Of one who sat it again both are here.
              const again = answer.number > 1 ? `, lần ${answer.number}` : "";
              const whose = answer.student_name ? answer.student_name + again : `bài ${i + 1}`;
              return (
                <li key={answer.attempt} className="grid gap-3 py-5">
                  <h3 className="font-semibold [overflow-wrap:anywhere] first-letter:uppercase">
                    {whose}
                  </h3>
                  <GivenAnswer item={data.item} given={answer.given} />
                  <MarkFields
                    marks={marks}
                    attempt={answer.attempt}
                    item={data.item}
                    mark={answer.mark}
                    whose={`của ${whose}`}
                  />
                </li>
              );
            })}
          </ol>
        </>
      )}
    </>
  );
}
