import { useIsFetching, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import { api } from "@/api/client";
import { type PaperItem, paperQuery } from "@/api/grading";
import { TESTS_KEY } from "@/api/online-tests";
import type { components } from "@/api/schema";
import { TRUTH } from "@/components/attempt-question";
import { Field, FormError, formMessage } from "@/components/auth-page";
import { ContentView } from "@/components/content/content-view";
import { LevelRadios } from "@/components/rating-sheet";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { keyFailure } from "@/lib/grading";
import { FormFailure } from "@/lib/messages";
import { letterOf } from "@/lib/questions";

type Answer = components["schemas"]["Answer"];
export type Corrected = components["schemas"]["KeyCorrected"] & { number: number };

/** Another key for a question that students have answered. `item` as it was when this was opened:
 * a key corrected elsewhere since is not corrected over. */
export function KeyDialog({
  test,
  attempt,
  item,
  number,
  onDone,
  onClose,
}: {
  test: number;
  attempt: number; // the paper it was opened from
  item: PaperItem;
  number: number;
  onDone: (corrected: Corrected) => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [answer, setAnswer] = useState(item.answer);
  const [lines, setLines] = useState(item.answer.accepted?.join("\n") ?? "");
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const [lost, setLost] = useState(false); // an answer, once
  const field = useRef<HTMLInputElement>(null);
  const correct = useMutation({
    mutationFn: async (body: components["schemas"]["CorrectKey"]) => {
      const { data, response, error } = await api.POST(
        "/api/online-tests/items/{id}/correct-key/",
        {
          params: { path: { id: item.id } },
          body,
        },
      );
      if (!data) throw keyFailure(response.status, error);
      return data;
    },
    onError: (error) => {
      if (!(error instanceof FormFailure)) setLost(true);
    },
    // Done or not, the papers are the server's word. A failure is said without waiting for it.
    onSettled: (_, error) => {
      const read = queryClient.invalidateQueries({ queryKey: TESTS_KEY });
      return error ? undefined : read;
    },
  });
  const reading = useIsFetching({ queryKey: TESTS_KEY }) > 0;
  const { isPending } = correct;
  const { data: paper } = useQuery(paperQuery(test, attempt));
  const now = paper?.items.find((i) => i.id === item.id);
  const maybeSaved = lost && !isPending && !reading && !!now && now.correction !== item.correction;
  const held = isPending || (correct.isError && reading) || maybeSaved;
  return (
    <Dialog open onOpenChange={(open) => !open && !isPending && onClose()}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto [&>*]:min-w-0"
        showCloseButton={!isPending}
      >
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (held) return;
            if (!reason.trim()) {
              setMissing(true);
              field.current?.focus();
              return;
            }
            const accepted = lines.split("\n").filter((line) => line.trim());
            correct.mutate(
              {
                answer: item.kind === "short_answer" ? { ...answer, accepted } : answer,
                reason: reason.trim(),
                expected: item.correction,
              },
              {
                onSuccess: (data) => {
                  onDone({ ...data, number });
                  onClose();
                },
              },
            );
          }}
        >
          <DialogHeader>
            <DialogTitle>Sửa đáp án câu {number}</DialogTitle>
            <DialogDescription>
              Bài đã nộp của mọi lớp được máy chấm lại câu này, kể cả lớp đã trả bài. Điểm do người
              chấm giữ nguyên. Câu trong ngân hàng không đổi theo.
            </DialogDescription>
          </DialogHeader>
          <fieldset disabled={held} className="grid min-w-0 gap-4">
            <AnswerFields
              item={item}
              answer={answer}
              lines={lines}
              held={held}
              onChange={(part) => setAnswer((current) => ({ ...current, ...part }))}
              onLines={setLines}
            />
            <Field
              id="key-reason"
              label="Lý do sửa"
              error={missing ? "Cần ghi lý do sửa đáp án." : undefined}
            >
              <Input
                id="key-reason"
                ref={field}
                maxLength={500}
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value);
                  setMissing(false);
                }}
                {...(missing && { "aria-invalid": true, "aria-describedby": "key-reason-error" })}
              />
            </Field>
          </fieldset>
          <FormError
            message={
              maybeSaved
                ? `Đáp án câu này đã đổi: lần sửa vừa rồi có thể đã được lưu. Đóng hộp này để xem đáp án mới, rồi xem lại các bài do người chấm có điểm câu ${number}: điểm đó được giữ nguyên.`
                : formMessage(correct.error)
            }
          />
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={isPending} onClick={onClose}>
              Huỷ
            </Button>
            <Button type="submit" disabled={held}>
              Sửa đáp án
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AnswerFields({
  item,
  answer,
  lines,
  held,
  onChange,
  onLines,
}: {
  item: PaperItem;
  answer: Answer;
  lines: string;
  held: boolean;
  onChange: (part: Answer) => void;
  onLines: (lines: string) => void;
}): ReactNode {
  if (item.kind === "short_answer")
    return (
      <>
        <div className="grid gap-1.5">
          <label htmlFor="key-accepted" className="text-sm font-semibold">
            Các đáp án được nhận, mỗi dòng một đáp án
          </label>
          <Textarea
            id="key-accepted"
            className="min-h-24"
            value={lines}
            onChange={(event) => onLines(event.target.value)}
          />
        </div>
        <div className="flex items-start gap-2">
          <Checkbox
            id="key-case"
            className="mt-1"
            checked={answer.match_case ?? false}
            onCheckedChange={(checked) => onChange({ match_case: checked === true })}
          />
          <label htmlFor="key-case">Phân biệt chữ hoa và chữ thường</label>
        </div>
      </>
    );
  const single = item.kind === "single_choice";
  return (
    <div
      role={single ? "radiogroup" : "group"}
      aria-label="Đáp án đúng"
      className="grid gap-1 divide-y divide-border"
    >
      {item.options.map((option, i) =>
        single ? (
          <label
            key={option.id}
            className="grid cursor-pointer grid-cols-[1rem_1.5rem_minmax(0,1fr)] items-baseline gap-x-2 px-2 py-2 hover:bg-secondary has-checked:bg-secondary"
          >
            <input
              type="radio"
              name="key-option"
              className="size-4 translate-y-0.5 accent-[var(--color-accent)]"
              checked={answer.option === option.id}
              onChange={() => onChange({ option: option.id })}
            />
            <span className="font-semibold">{letterOf(item.kind, i)}.</span>
            <ContentView document={option.content} />
          </label>
        ) : (
          <div
            key={option.id}
            className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-baseline gap-x-2 gap-y-2 py-2 sm:grid-cols-[1.5rem_minmax(0,1fr)_auto]"
          >
            <span className="font-semibold">{letterOf(item.kind, i)})</span>
            <ContentView document={option.content} />
            <span className="max-sm:col-start-2">
              <LevelRadios
                label={`Ý ${letterOf(item.kind, i)}`}
                name={`key-${option.id}`}
                options={TRUTH}
                value={String(answer.statements?.[option.id] ?? "")}
                disabled={held}
                onChange={(value) =>
                  onChange({
                    statements: { ...answer.statements, [option.id]: value === "true" },
                  })
                }
              />
            </span>
          </div>
        ),
      )}
    </div>
  );
}

/** What a corrected key did, and what it leaves to the teacher. */
export function CorrectedNote({
  corrected: { number, changed, person_differs },
}: {
  corrected: Corrected;
}) {
  return (
    <div role="status" className="grid gap-1">
      <p>
        <span className="font-semibold">Đã sửa đáp án câu {number}.</span> {changed} bài đổi điểm
        câu này.
        {person_differs > 0 && (
          <span className="font-semibold">
            {" "}
            {person_differs} bài do người chấm có điểm câu {number} khác đáp án mới: điểm đó được
            giữ nguyên, bạn xem lại từng bài.
          </span>
        )}
      </p>
    </div>
  );
}
