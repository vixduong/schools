import type { Difficulty, Question, QuestionKind, QuestionOption } from "@/api/questions";
import type { components } from "@/api/schema";
import {
  blankDocument,
  type ContentDocument,
  isEmpty,
  isKnown,
  plainText,
  toDocument,
} from "@/lib/content";

export const KINDS: Record<QuestionKind, string> = {
  single_choice: "Chọn một phương án",
  true_false: "Đúng hoặc sai",
  short_answer: "Trả lời ngắn",
  written: "Tự luận",
};
export const DIFFICULTIES: Record<Difficulty, string> = {
  know: "Biết",
  understand: "Hiểu",
  apply: "Vận dụng",
};
/** `value` when it is one of `names`' keys, as an address or a select gives it. */
export const oneOf = <T extends string>(names: Record<T, string>, value: unknown) =>
  typeof value === "string" && Object.hasOwn(names, value) ? (value as T) : undefined;
export const GRADES = [6, 7, 8, 9, 10, 11, 12];
export const MAX_OPTIONS = 6;
export const MAX_ACCEPTED = 10;

/** "A" for an option, "a" for a statement, as exam papers letter them. */
export const letterOf = (kind: QuestionKind, place: number) =>
  String.fromCharCode((kind === "true_false" ? 97 : 65) + place);

/** A student's answer in words: "B. Giấm", "a) Đúng, b) Sai", or the text itself. */
export function givenText(
  { kind, options }: { kind: QuestionKind; options: QuestionOption[] },
  given: string | Record<string, boolean> | null,
) {
  if (!given) return "Để trống";
  if (typeof given === "object")
    return options
      .flatMap(({ id }, i) =>
        id in given ? [`${letterOf(kind, i)}) ${given[id] ? "Đúng" : "Sai"}`] : [],
      )
      .join(", ");
  const chosen = options.findIndex((option) => option.id === given);
  const option = options[chosen];
  return option ? `${letterOf(kind, chosen)}. ${plainText(option.content)}` : given;
}

/** A question as it is being written. Each kind keeps its own answers, so trying another kind loses
 * nothing; only the chosen kind's are sent. */
export type TypedQuestion = {
  subject: string;
  grade: string;
  kind: QuestionKind;
  chapter: string;
  difficulty: Difficulty;
  content: ContentDocument;
  options: QuestionOption[];
  right: string; // the id of the right option
  statements: (QuestionOption & { truth: "true" | "false" | "" })[];
  accepted: string[];
  matchCase: boolean;
  solution: ContentDocument;
};

/** The id only ties an answer to its option: the server gives new ones at each saving. */
export const blankOption = (): QuestionOption => ({
  id: crypto.randomUUID(),
  content: blankDocument(),
});
const four = <T>(make: () => T) => Array.from({ length: 4 }, make);

export const blankQuestion = (): TypedQuestion => ({
  subject: "",
  grade: "",
  kind: "single_choice",
  chapter: "",
  difficulty: "know",
  content: blankDocument(),
  options: four(blankOption),
  right: "",
  statements: four(() => ({ ...blankOption(), truth: "" })),
  accepted: [""],
  matchCase: false,
  solution: blankDocument(),
});

/** Every document of it is one this page knows all of. What it does not know is stripped on the way
 * into the editor, and an unknown solution reads as none: saving would lose it. */
export const isReadable = ({ content, solution, options, statements }: TypedQuestion) =>
  [content, solution, ...[...options, ...statements].map((o) => o.content)].every((d) =>
    isKnown(d),
  );

export function typedQuestion(question: Question): TypedQuestion {
  const { kind, answer } = question;
  const options = question.options.map((o) => ({ id: o.id, content: toDocument(o.content) }));
  return {
    ...blankQuestion(),
    subject: String(question.subject),
    grade: String(question.grade_number),
    kind,
    chapter: question.chapter,
    difficulty: question.difficulty,
    content: toDocument(question.content),
    ...(kind === "single_choice" && { options, right: answer.option ?? "" }),
    ...(kind === "true_false" && {
      statements: options.map((o) => ({
        ...o,
        truth: answer.statements?.[o.id] ? ("true" as const) : ("false" as const),
      })),
    }),
    ...(kind === "short_answer" && {
      accepted: answer.accepted ?? [""],
      matchCase: answer.match_case ?? false,
    }),
    solution: question.solution ? toDocument(question.solution) : blankDocument(),
  };
}

function answerOf(typed: TypedQuestion): components["schemas"]["Answer"] {
  switch (typed.kind) {
    case "single_choice":
      return { option: typed.right };
    case "true_false":
      // One not chosen is left out, which the server refuses as an answer that does not fit.
      return {
        statements: Object.fromEntries(
          typed.statements.filter((s) => s.truth).map((s) => [s.id, s.truth === "true"]),
        ),
      };
    case "short_answer":
      return { accepted: typed.accepted.filter((a) => a.trim()), match_case: typed.matchCase };
    case "written":
      return {};
  }
}

/** What a saving sends, without the subject and Grade, which only a new question names. */
export const versionBody = (typed: TypedQuestion) => ({
  kind: typed.kind,
  chapter: typed.chapter.trim(),
  difficulty: typed.difficulty,
  content: typed.content,
  options:
    typed.kind === "single_choice"
      ? typed.options
      : typed.kind === "true_false"
        ? typed.statements.map(({ id, content }) => ({ id, content }))
        : [],
  answer: answerOf(typed),
  solution: isEmpty(typed.solution) ? null : typed.solution,
});
