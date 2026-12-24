import { FlagIcon } from "lucide-react";
import { memo } from "react";
import type { Given, TakeItem } from "@/api/my-tests";
import { ContentView } from "@/components/content/content-view";
import { ConflictChoice } from "@/components/draft-controls";
import { QuestionText } from "@/components/question-detail";
import { LevelRadios } from "@/components/rating-sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { Answer, AttemptAnswers } from "@/lib/attempts";
import { plainText } from "@/lib/content";
import { pointsText } from "@/lib/online-tests";
import { letterOf } from "@/lib/questions";
import { cn } from "@/lib/utils";

const TRUTH = [
  { value: "true", label: "Đúng" },
  { value: "false", label: "Sai" },
];

export const focusQuestion = (item: number) => {
  const heading = document.getElementById(`question-${item}`);
  heading?.focus({ preventScroll: true });
  heading?.scrollIntoView?.({ block: "start" });
};

/** One question of an attempt with the field of its kind, and the choice when another device
 * answered it too. */
export const AttemptQuestion = memo(function AttemptQuestion({
  item,
  number,
  answer,
  answers,
  closed,
  flagged,
  onFlag,
}: {
  item: TakeItem;
  number: number;
  answer: Answer;
  answers: AttemptAnswers;
  closed: boolean; // the time is over
  flagged: boolean;
  onFlag: (item: number) => void;
}) {
  const choose = (own: boolean) => {
    answers.choose(item.id, own);
    focusQuestion(item.id); // the buttons are gone
  };
  return (
    <li className="grid gap-3 py-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h2
          id={`question-${item.id}`}
          tabIndex={-1}
          className="scroll-mt-4 font-sans text-base font-semibold sm:scroll-mt-32"
        >
          Câu {number}
          <span className="text-sm font-normal text-ink-3"> · {pointsText(item.points)} điểm</span>
        </h2>
        <Button
          variant="quiet"
          aria-label={flagged ? `Bỏ đánh dấu câu ${number}` : `Đánh dấu câu ${number} để xem lại`}
          onClick={() => onFlag(item.id)}
        >
          <FlagIcon aria-hidden="true" className={cn("size-4", flagged && "fill-current")} />
          {flagged ? "Bỏ đánh dấu" : "Đánh dấu"}
        </Button>
      </div>
      <QuestionText question={{ ...item, options: [] }} />
      <AnswerField
        item={item}
        number={number}
        answer={answer}
        closed={closed}
        onChange={(given) => answers.change(item.id, given)}
      />
      {answer.refused && (
        <p id={`answer-${item.id}-error`} role="alert" className="text-sm text-destructive">
          Câu trả lời này không lưu được. Sửa lại rồi chờ báo đã lưu.
        </p>
      )}
      {answer.elsewhere && (
        <div className="grid gap-2 text-sm">
          <p role="alert" className="text-destructive">
            Câu {number} vừa được trả lời khác ở máy khác. Chọn câu trả lời được tính; chưa chọn thì
            câu ở máy kia được tính.
          </p>
          <p className="font-semibold">Câu trả lời ở máy kia:</p>
          <p className="max-h-48 overflow-y-auto border-l-2 border-border pl-3 [overflow-wrap:anywhere] whitespace-pre-wrap">
            {givenText(item, answer.elsewhere.answer)}
          </p>
          <ConflictChoice
            name={`câu ${number}`}
            takeLabel="Lấy câu kia"
            disabled={closed}
            onKeep={() => choose(true)}
            onTake={() => choose(false)}
          />
        </div>
      )}
    </li>
  );
});

function AnswerField({
  item,
  number,
  answer,
  closed,
  onChange,
}: {
  item: TakeItem;
  number: number;
  answer: Answer;
  closed: boolean;
  onChange: (given: Given) => void;
}) {
  const given = answer.answer;
  const name = `answer-${item.id}`;
  const invalid = answer.refused && {
    "aria-invalid": true as const,
    "aria-describedby": `${name}-error`,
  };
  if (item.kind === "single_choice")
    return (
      <div role="radiogroup" aria-label={`Trả lời câu ${number}`} {...invalid}>
        {item.options.map((option, i) => (
          <label
            key={option.id}
            className="grid cursor-pointer grid-cols-[1rem_1.5rem_minmax(0,1fr)] items-baseline gap-x-2 rounded-[var(--radius-hand)] px-2 py-2 hover:bg-secondary has-checked:bg-secondary has-disabled:cursor-auto"
          >
            <input
              type="radio"
              name={name}
              className="size-4 translate-y-0.5 accent-[var(--color-accent)]"
              checked={given === option.id}
              disabled={closed}
              onChange={() => onChange(option.id)}
            />
            <span className="font-semibold">{letterOf(item.kind, i)}.</span>
            <ContentView document={option.content} />
          </label>
        ))}
      </div>
    );
  if (item.kind === "true_false") {
    const truths = given && typeof given === "object" ? given : {};
    return (
      <ol className="divide-y divide-border">
        {item.options.map((option, i) => {
          const letter = letterOf(item.kind, i);
          return (
            <li
              key={option.id}
              className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-baseline gap-x-2 gap-y-2 py-2 sm:grid-cols-[1.5rem_minmax(0,1fr)_auto]"
            >
              <span className="font-semibold">{letter})</span>
              <ContentView document={option.content} />
              <span className="max-sm:col-start-2">
                <LevelRadios
                  label={`Câu ${number}, ý ${letter}`}
                  name={`${name}-${option.id}`}
                  options={TRUTH}
                  value={option.id in truths ? String(truths[option.id]) : ""}
                  disabled={closed}
                  onChange={(value) => onChange({ ...truths, [option.id]: value === "true" })}
                />
              </span>
            </li>
          );
        })}
      </ol>
    );
  }
  const field = {
    id: name,
    value: typeof given === "string" ? given : "",
    disabled: closed,
    ...invalid,
  };
  return (
    <div className="grid gap-2">
      <label htmlFor={name} className="text-sm font-semibold">
        Trả lời câu {number}
      </label>
      {item.kind === "short_answer" ? (
        <Input
          {...field}
          className="max-w-sm"
          autoComplete="off"
          maxLength={200}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Textarea
          {...field}
          className="min-h-48"
          maxLength={20_000}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </div>
  );
}

/** An answer in words: "B. Giấm", "a) Đúng, b) Sai", or the text itself. */
function givenText(item: TakeItem, given: Given) {
  if (!given) return "Để trống";
  if (typeof given === "object")
    return item.options
      .flatMap(({ id }, i) =>
        id in given ? [`${letterOf(item.kind, i)}) ${given[id] ? "Đúng" : "Sai"}`] : [],
      )
      .join(", ");
  const chosen = item.options.findIndex((option) => option.id === given);
  const option = item.options[chosen];
  return option ? `${letterOf(item.kind, chosen)}. ${plainText(option.content)}` : given;
}
