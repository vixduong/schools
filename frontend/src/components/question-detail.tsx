import { CheckIcon } from "lucide-react";
import { useId } from "react";
import type { Question, QuestionItem } from "@/api/questions";
import { ContentView } from "@/components/content/content-view";
import { gradeInText } from "@/lib/age-groups";
import { DIFFICULTIES, givenText, KINDS, letterOf } from "@/lib/questions";
import { cn } from "@/lib/utils";

/** "Hóa học · khối 8 · Axit · Biết · Chọn một phương án". */
export const aboutQuestion = (question: QuestionItem) =>
  [
    question.subject_name,
    gradeInText(question.grade_number),
    question.chapter,
    DIFFICULTIES[question.difficulty],
    KINDS[question.kind],
  ]
    .filter(Boolean)
    .join(" · ");

/** What a question asks and its options, each lettered; `note` says something of an option. */
export function QuestionText({
  question,
  note,
  className,
}: {
  question: Pick<QuestionItem, "kind" | "content" | "options">;
  note?: (id: string) => string | undefined;
  className?: string;
}) {
  return (
    <div className={cn("grid min-w-0 gap-2", className)}>
      <ContentView document={question.content} />
      {question.options.length > 0 && (
        <ol className="grid gap-1">
          {question.options.map((option, i) => {
            const said = note?.(option.id);
            return (
              <li key={option.id} className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-baseline">
                <span className="font-semibold">
                  {letterOf(question.kind, i)}
                  {question.kind === "true_false" ? ")" : "."}
                </span>
                <ContentView document={option.content} />
                {said && (
                  <span className="col-start-2 flex items-center gap-1 text-sm font-semibold text-primary">
                    {said !== "Sai" && <CheckIcon aria-hidden="true" className="size-4" />}
                    {said}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/** A question as staff read it: with its answer and its solution. `compact` in a list of them;
 * an answer is null for who may no longer read the subject's questions. */
export function QuestionDetail({
  question,
  compact = false,
}: {
  question: Pick<Question, "kind" | "content" | "options" | "solution"> & {
    answer: Question["answer"] | null;
  };
  compact?: boolean;
}) {
  const { option, statements, accepted, match_case } = question.answer ?? {};
  const id = useId();
  const Heading = compact ? "h4" : "h2";
  const heading = compact ? "text-sm font-semibold" : "font-serif text-2xl font-bold";
  return (
    <div className={cn("grid max-w-3xl", compact ? "gap-3" : "gap-6")}>
      <QuestionText
        question={question}
        note={(id) => {
          if (statements) return statements[id] ? "Đúng" : "Sai";
          return id === option ? "Đáp án đúng" : undefined;
        }}
      />
      {accepted && (
        <section aria-labelledby={`${id}-accepted`} className="grid gap-1">
          <Heading id={`${id}-accepted`} className={heading}>
            Đáp án
          </Heading>
          <ul className="list-disc pl-6">
            {accepted.map((answer) => (
              <li key={answer}>{answer}</li>
            ))}
          </ul>
          <p className="text-sm text-ink-3">
            {match_case ? "Phân biệt" : "Không phân biệt"} chữ hoa và chữ thường.
          </p>
        </section>
      )}
      {question.solution && (
        <section aria-labelledby={`${id}-solution`} className="grid gap-1">
          <Heading id={`${id}-solution`} className={heading}>
            Lời giải
          </Heading>
          <ContentView document={question.solution} />
        </section>
      )}
    </div>
  );
}

/** A student's answer, a long text as it was typed. */
export function GivenAnswer({
  item,
  given,
  label = "Bài làm",
}: {
  item: Pick<QuestionItem, "kind" | "options">;
  given: string | Record<string, boolean> | null;
  label?: string;
}) {
  return (
    <p className="border-l-2 border-border pl-3 [overflow-wrap:anywhere] whitespace-pre-wrap">
      <span className="font-semibold">{label}:</span> {givenText(item, given)}
    </p>
  );
}
