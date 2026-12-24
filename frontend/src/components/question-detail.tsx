import { CheckIcon } from "lucide-react";
import type { Question, QuestionItem } from "@/api/questions";
import { ContentView } from "@/components/content/content-view";
import { DIFFICULTIES, KINDS, letterOf } from "@/lib/questions";
import { cn } from "@/lib/utils";

/** "Hóa học · khối 8 · Axit · Nhận biết · Chọn một phương án". */
export const aboutQuestion = (question: QuestionItem) =>
  [
    question.subject_name,
    `khối ${question.grade_number}`,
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
  question: QuestionItem;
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

/** A question as staff read it: with its answer and its solution. */
export function QuestionDetail({ question }: { question: Question }) {
  const { option, statements, accepted, match_case } = question.answer;
  return (
    <div className="grid max-w-3xl gap-6">
      <QuestionText
        question={question}
        note={(id) => {
          if (statements) return statements[id] ? "Đúng" : "Sai";
          return id === option ? "Đáp án đúng" : undefined;
        }}
      />
      {accepted && (
        <section aria-labelledby="accepted" className="grid gap-1">
          <h2 id="accepted" className="font-serif text-2xl font-bold">
            Đáp án
          </h2>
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
        <section aria-labelledby="solution" className="grid gap-1">
          <h2 id="solution" className="font-serif text-2xl font-bold">
            Lời giải
          </h2>
          <ContentView document={question.solution} />
        </section>
      )}
    </div>
  );
}
