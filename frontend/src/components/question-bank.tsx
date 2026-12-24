import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  bankSubjectsQuery,
  chaptersQuery,
  type QuestionFilters,
  type QuestionItem,
  questionsQuery,
} from "@/api/questions";
import rest from "@/art/rest.webp";
import { Field } from "@/components/auth-page";
import { aboutQuestion, QuestionText } from "@/components/question-detail";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { DIFFICULTIES, GRADES, KINDS, oneOf } from "@/lib/questions";

/** The filters of the bank. With `fixed`, a test's subject and Grade, those two are not asked, nor
 * the archived questions, which go into no test. */
export function BankFilters({
  filters,
  fixed,
  onChange,
}: {
  filters: QuestionFilters;
  fixed?: boolean;
  onChange: (part: QuestionFilters) => void;
}) {
  const subjects = useQuery({ ...bankSubjectsQuery, enabled: !fixed });
  const chapters = useQuery(chaptersQuery({ subject: filters.subject, grade: filters.grade }));
  return (
    <div role="search" aria-label="Lọc câu hỏi" className="grid gap-3">
      <div
        className={fixed ? "grid gap-3 sm:grid-cols-3" : "grid grid-cols-2 gap-3 md:grid-cols-5"}
      >
        {!fixed && (
          <>
            <Filter
              id="bank-subject"
              label="Môn"
              value={filters.subject}
              options={(subjects.data ?? []).map((s) => [s.id, s.name])}
              onChange={(value) =>
                onChange({ subject: Number(value) || undefined, chapter: undefined })
              }
            />
            <Filter
              id="bank-grade"
              label="Khối"
              value={filters.grade}
              options={GRADES.map((grade) => [grade, String(grade)])}
              onChange={(value) =>
                onChange({ grade: Number(value) || undefined, chapter: undefined })
              }
            />
          </>
        )}
        <Filter
          id="bank-chapter"
          label="Chương"
          value={filters.chapter}
          options={(chapters.data ?? []).map((chapter) => [chapter, chapter])}
          onChange={(value) => onChange({ chapter: value || undefined })}
        />
        <Filter
          id="bank-difficulty"
          label="Mức độ"
          value={filters.difficulty}
          options={Object.entries(DIFFICULTIES)}
          onChange={(value) => onChange({ difficulty: oneOf(DIFFICULTIES, value) })}
        />
        <Filter
          id="bank-kind"
          label="Dạng"
          value={filters.kind}
          options={Object.entries(KINDS)}
          onChange={(value) => onChange({ kind: oneOf(KINDS, value) })}
        />
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <label htmlFor="bank-mine" className="flex items-center gap-2">
          <Checkbox
            id="bank-mine"
            checked={!!filters.mine}
            onCheckedChange={(checked) => onChange({ mine: checked === true || undefined })}
          />
          Của tôi
        </label>
        {!fixed && (
          <label htmlFor="bank-archived" className="flex items-center gap-2">
            <Checkbox
              id="bank-archived"
              checked={!!filters.archived}
              onCheckedChange={(checked) => onChange({ archived: checked === true || undefined })}
            />
            Đã cất
          </label>
        )}
      </div>
    </div>
  );
}

export function Filter({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value?: string | number;
  options: (readonly [string | number, string])[];
  onChange: (value: string) => void;
}) {
  // One the address names stays chosen while its list is still on the way, or lacks it.
  const known = value === undefined || options.some(([option]) => option === value);
  return (
    <Field id={id} label={label}>
      <NativeSelect id={id} value={value ?? ""} onChange={(event) => onChange(event.target.value)}>
        <option value="">Tất cả</option>
        {!known && <option value={value}>{typeof value === "string" ? value : "Đã chọn"}</option>}
        {options.map(([option, name]) => (
          <option key={option} value={option}>
            {name}
          </option>
        ))}
      </NativeSelect>
    </Field>
  );
}

/** The questions that match, 50 a page, each with what `action` offers of it. */
export function BankList({
  filters,
  fixed,
  action,
}: {
  filters: QuestionFilters;
  fixed?: boolean; // as in `BankFilters`
  action: (question: QuestionItem) => ReactNode;
}) {
  const questions = useInfiniteQuery(questionsQuery(filters));
  const found = questions.data?.pages.flatMap((page) => page.results) ?? [];
  // Of a test, subject and Grade are no filter of the person's.
  const filtered = Object.entries(filters).some(
    ([name, value]) => value !== undefined && !(fixed && (name === "subject" || name === "grade")),
  );
  return (
    <>
      {questions.isPending && <p className="italic text-ink-3">Đang tải câu hỏi…</p>}
      {questions.isError && (
        <p role="alert" className="text-destructive">
          Không tải được câu hỏi. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {questions.data && found.length === 0 && (
        <div>
          <img src={rest} alt="" width={390} height={291} className="w-52" />
          <p className="italic text-ink-3">
            {filtered
              ? "Không có câu hỏi nào khớp. Bỏ bớt điều kiện lọc."
              : fixed
                ? "Chưa có câu hỏi nào cho môn và khối này."
                : "Chưa có câu hỏi nào."}
          </p>
        </div>
      )}
      <ul className="divide-y divide-border">
        {found.map((question) => (
          <li key={question.id} className="grid gap-2 py-4">
            <p className="text-sm text-ink-3">{aboutQuestion(question)}</p>
            <QuestionText question={question} className="[--picture-height:12rem]" />
            <p className="flex flex-wrap items-center gap-x-4 text-sm">
              <span className="text-ink-3">{question.author_name}</span>
              {action(question)}
            </p>
          </li>
        ))}
      </ul>
      {questions.hasNextPage && (
        <Button
          type="button"
          variant="secondary"
          className="justify-self-start"
          disabled={questions.isFetchingNextPage}
          onClick={() => questions.fetchNextPage()}
        >
          Xem thêm
        </Button>
      )}
    </>
  );
}
