import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDownIcon, ArrowUpIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { OnlineTestDetail } from "@/api/online-tests";
import { type QuestionFilters, questionQuery, QUESTION_SAVE_KEY } from "@/api/questions";
import { fieldError, invalidProps } from "@/components/auth-page";
import { PartForm, type TestPart } from "@/components/online-test-part";
import { BankFilters, BankList } from "@/components/question-bank";
import { QuestionDetail } from "@/components/question-detail";
import { QuestionForm } from "@/components/question-form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { gradeInText } from "@/lib/age-groups";
import { plainText } from "@/lib/content";
import { chosenItem, pointsText, totalPoints, type TypedItem } from "@/lib/online-tests";
import { DIFFICULTIES, KINDS } from "@/lib/questions";
import { cn } from "@/lib/utils";

const about = (item: TypedItem) =>
  [item.chapter, DIFFICULTIES[item.difficulty], KINDS[item.kind]].filter(Boolean).join(" · ");

const Empty = () => <p className="italic text-ink-3">Bài chưa có câu hỏi nào.</p>;
const Total = ({ items }: { items: { points: string }[] }) => (
  <p className="font-semibold tabular-nums">Tổng điểm: {totalPoints(items)}</p>
);

/** The questions of a test that is not edited here, with their answers. */
export function TestQuestions({ test }: { test: OnlineTestDetail }) {
  if (test.items.length === 0) return <Empty />;
  return (
    <>
      <ol className="divide-y divide-border">
        {test.items.map((item, i) => (
          <li key={item.question} aria-label={`Câu ${i + 1}`} className="grid gap-2 py-4">
            <p className="text-sm text-ink-3">
              <span className="font-semibold text-foreground">Câu {i + 1}</span> ·{" "}
              {pointsText(item.points)} điểm · {about(item)}
            </p>
            <QuestionDetail question={item} compact />
          </li>
        ))}
      </ol>
      <Total items={test.items} />
    </>
  );
}

/** The questions of one's own draft: in order, with points; more from the bank or written new. */
export function EditQuestions({
  test,
  part,
  warning,
}: {
  test: OnlineTestDetail;
  part: TestPart<TypedItem[]>;
  warning?: string;
}) {
  const queryClient = useQueryClient();
  const [picking, setPicking] = useState(false);
  const [writing, setWriting] = useState(false);
  // Closed while it saves, the question would be in the bank and silently not in the test.
  const savingNew = useIsMutating({ mutationKey: QUESTION_SAVE_KEY }) > 0;
  const items = part.value;
  const add = (item: TypedItem) => part.change((current) => [...current, item]);
  /** What was refused is named by its place: rows that move leave it behind. */
  const change = (update: (current: TypedItem[]) => TypedItem[]) => {
    part.save.reset();
    part.change(update);
  };

  function move(from: number, by: -1 | 1) {
    const to = from + by;
    const { question } = items[from] as TypedItem;
    change((current) => {
      const moved = [...current];
      moved.splice(to, 0, ...moved.splice(from, 1));
      return moved;
    });
    // At an end that button is off: the other one of the same question takes the keyboard.
    const way = to === 0 ? 1 : to === items.length - 1 ? -1 : by;
    setTimeout(() => document.getElementById(`move${way}-${question}`)?.focus());
  }

  // Taken on demand, and whole: what the version says and which it is come from one reading.
  const newer = useMutation({
    mutationFn: (question: number) =>
      queryClient.fetchQuery({ ...questionQuery(question), staleTime: 0 }),
    onSuccess: (question) =>
      change((current) =>
        current.map((item) =>
          item.question === question.id ? { ...chosenItem(question), points: item.points } : item,
        ),
      ),
  });

  return (
    <div
      className={cn(
        "grid items-start gap-6",
        picking ? "lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]" : "max-w-3xl",
      )}
    >
      <PartForm
        part={part}
        conflict="danh sách câu"
        saveLabel="Lưu danh sách câu"
        warning={warning}
      >
        {items.length === 0 ? (
          <Empty />
        ) : (
          <ol className="divide-y divide-border">
            {items.map((item, i) => {
              const newest = test.items.find((t) => t.question === item.question)?.newest_version;
              const name = `points-${i}`;
              return (
                <li key={item.question} aria-label={`Câu ${i + 1}`} className="grid gap-2 py-4">
                  <p className="text-sm text-ink-3">
                    <span className="font-semibold text-foreground">Câu {i + 1}</span> ·{" "}
                    {about(item)}
                  </p>
                  <QuestionDetail question={item} compact />
                  {newest !== undefined && newest !== item.question_version && (
                    <p className="flex flex-wrap items-center gap-x-4 text-sm">
                      <span className="font-semibold">Có bản mới của câu này</span>
                      <Button
                        type="button"
                        variant="quiet"
                        aria-label={`Dùng bản mới, câu ${i + 1}`}
                        disabled={newer.isPending}
                        onClick={() => newer.mutate(item.question)}
                      >
                        Dùng bản mới
                      </Button>
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <label htmlFor={name} className="text-sm font-semibold">
                      Điểm câu {i + 1}
                    </label>
                    <Input
                      id={name}
                      className="w-20"
                      inputMode="decimal"
                      value={item.points}
                      onChange={(event) =>
                        part.change((current) =>
                          current.with(i, { ...item, points: event.target.value }),
                        )
                      }
                      {...invalidProps(part.save.error, name)}
                    />
                    <span className="ml-auto flex gap-1">
                      {(
                        [
                          [-1, "lên", ArrowUpIcon, i === 0],
                          [1, "xuống", ArrowDownIcon, i === items.length - 1],
                        ] as const
                      ).map(([by, way, Icon, end]) => (
                        <Button
                          key={by}
                          id={`move${by}-${item.question}`}
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={`Đưa câu ${i + 1} ${way}`}
                          title={`Đưa câu ${i + 1} ${way}`}
                          disabled={end}
                          onClick={() => move(i, by)}
                        >
                          <Icon aria-hidden="true" className="size-4" />
                        </Button>
                      ))}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Bỏ câu ${i + 1}`}
                        title={`Bỏ câu ${i + 1}`}
                        onClick={() => {
                          change((current) => current.filter((t) => t.question !== item.question));
                          setTimeout(() => document.getElementById("pick-questions")?.focus());
                        }}
                      >
                        <XIcon aria-hidden="true" className="size-4" />
                      </Button>
                    </span>
                  </div>
                  {fieldError(part.save.error, name) && (
                    <p id={`${name}-error`} className="text-sm text-destructive">
                      {fieldError(part.save.error, name)}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
        )}
        {newer.isError && (
          <p role="alert" className="text-sm text-destructive">
            Không tải được bản mới. Kiểm tra mạng rồi bấm lại.
          </p>
        )}
        <Total items={items} />
        <div className="flex flex-wrap gap-3">
          <Button
            id="pick-questions"
            type="button"
            variant="secondary"
            aria-expanded={picking}
            onClick={() => setPicking(!picking)}
          >
            {picking ? "Đóng ngân hàng" : "Chọn từ ngân hàng"}
          </Button>
          <Button type="button" variant="secondary" onClick={() => setWriting(true)}>
            Viết câu mới
          </Button>
        </div>
      </PartForm>
      {/* Outside the form: Enter in a filter must not save the test. */}
      {picking && <Picker test={test} items={items} held={part.held} onPick={add} />}
      {writing && (
        <Dialog open onOpenChange={(open) => !open && !savingNew && setWriting(false)}>
          <DialogContent
            className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl [&>*]:min-w-0"
            showCloseButton={!savingNew}
          >
            <DialogHeader>
              <DialogTitle>Viết câu mới</DialogTitle>
              <DialogDescription>
                Câu môn {test.subject_name}, {gradeInText(test.grade_number)}: lưu vào ngân hàng của
                tổ rồi thêm vào bài.
              </DialogDescription>
            </DialogHeader>
            {/* Here, not in the form above: a submit would bubble to it, portal or not. */}
            <QuestionForm
              fixed={{ subject: test.subject, grade: test.grade_number }}
              onSaved={(question) => {
                add(chosenItem(question));
                setWriting(false);
              }}
            />
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

/** The bank of the test's subject and Grade, beside the list. */
function Picker({
  test,
  items,
  held,
  onPick,
}: {
  test: OnlineTestDetail;
  items: TypedItem[];
  held: boolean;
  onPick: (item: TypedItem) => void;
}) {
  const [asked, setAsked] = useState<QuestionFilters>({});
  const filters = { subject: test.subject, grade: test.grade_number, ...asked };
  const chosen = new Set(items.map((item) => item.question));
  // On a narrow screen it opens below the list and its buttons, out of sight.
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.scrollIntoView?.({ block: "nearest" }); // Chrome returns a promise: not to React
  }, []);
  return (
    <section
      ref={panel}
      aria-label="Chọn câu từ ngân hàng"
      className="grid min-w-0 content-start gap-4 lg:sticky lg:top-20 lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto lg:pr-2"
    >
      <h3 className="font-serif text-xl font-bold">Ngân hàng câu hỏi</h3>
      <BankFilters
        filters={filters}
        fixed
        onChange={(part) => setAsked((current) => ({ ...current, ...part }))}
      />
      <BankList
        filters={filters}
        fixed
        action={(question) => {
          const there = chosen.has(question.id);
          const words = there ? "Đã có trong bài" : "Thêm vào bài";
          return (
            <Button
              type="button"
              variant="quiet"
              className="disabled:no-underline"
              disabled={there || held}
              aria-label={`${words}: ${plainText(question.content).trim().slice(0, 80)}`}
              onClick={() => onPick(chosenItem(question))}
            >
              {words}
            </Button>
          );
        }}
      />
    </section>
  );
}
