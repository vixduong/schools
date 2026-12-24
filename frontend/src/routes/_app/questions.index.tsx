import { useInfiniteQuery, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { Me } from "@/api/client";
import { meQuery } from "@/api/queries";
import {
  chaptersQuery,
  type QuestionFilters,
  type QuestionItem,
  questionsQuery,
  useBankSubjects,
} from "@/api/questions";
import rest from "@/art/rest.webp";
import { Field } from "@/components/auth-page";
import { PageHead } from "@/components/page-head";
import { aboutQuestion, QuestionText } from "@/components/question-detail";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { reach } from "@/lib/capabilities";
import { plainText } from "@/lib/content";
import { DIFFICULTIES, GRADES, KINDS } from "@/lib/questions";

export const Route = createFileRoute("/_app/questions/")({
  // Read in the screen (`filtersOf`): what is imported for it here would load with the first page.
  validateSearch: (search: Record<string, unknown>) => search,
  component: Screen,
});

const oneOf = <T extends string>(names: Record<T, string>, value: unknown) =>
  typeof value === "string" && Object.hasOwn(names, value) ? (value as T) : undefined;

/** The filters an address names; anything else in it is no filter. */
const filtersOf = (search: Record<string, unknown>): QuestionFilters => ({
  subject: Number(search.subject) || undefined,
  grade: GRADES.find((grade) => grade === Number(search.grade)),
  chapter: search.chapter ? String(search.chapter) : undefined,
  kind: oneOf(KINDS, search.kind),
  difficulty: oneOf(DIFFICULTIES, search.difficulty),
  mine: search.mine === true || undefined,
  archived: search.archived === true || undefined,
});

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const canSee = !!reach(me, "question.view");
  return (
    <section className="grid gap-6">
      <PageHead
        title="Ngân hàng câu hỏi"
        lead={
          canSee
            ? "Câu hỏi của tổ, dùng chung giữa các giáo viên."
            : "Bạn không có quyền xem ngân hàng câu hỏi."
        }
        art="subjects"
      >
        {reach(me, "question.author") === "write" && (
          <Button asChild className="mt-3">
            <Link to="/questions/new">Viết câu hỏi</Link>
          </Button>
        )}
      </PageHead>
      {canSee && <Bank me={me} />}
    </section>
  );
}

function Bank({ me }: { me: Me }) {
  const filters = filtersOf(Route.useSearch());
  const navigate = Route.useNavigate();
  const questions = useInfiniteQuery(questionsQuery(filters));
  const everything = useInfiniteQuery(questionsQuery(filtersOf({})));
  const found = questions.data?.pages.flatMap((page) => page.results) ?? [];
  const subjects = useBankSubjects(me, [
    ...(everything.data?.pages.flatMap((page) => page.results) ?? []),
    ...found,
  ]);
  const chapters = useQuery(chaptersQuery({ subject: filters.subject, grade: filters.grade }));
  const filtered = Object.values(filters).some((value) => value !== undefined);
  const set = (part: QuestionFilters) => navigate({ search: { ...filters, ...part } });

  return (
    <div className="grid max-w-4xl gap-6">
      <div role="search" aria-label="Lọc câu hỏi" className="grid gap-3">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <Filter
            id="subject"
            label="Môn"
            value={filters.subject}
            options={subjects.map((s) => [s.id, s.name])}
            onChange={(value) => set({ subject: Number(value) || undefined, chapter: undefined })}
          />
          <Filter
            id="grade"
            label="Khối"
            value={filters.grade}
            options={GRADES.map((grade) => [grade, String(grade)])}
            onChange={(value) => set({ grade: Number(value) || undefined, chapter: undefined })}
          />
          <Filter
            id="chapter"
            label="Chương"
            value={filters.chapter}
            options={(chapters.data ?? []).map((chapter) => [chapter, chapter])}
            onChange={(value) => set({ chapter: value || undefined })}
          />
          <Filter
            id="difficulty"
            label="Mức độ"
            value={filters.difficulty}
            options={Object.entries(DIFFICULTIES)}
            onChange={(value) => set({ difficulty: oneOf(DIFFICULTIES, value) })}
          />
          <Filter
            id="kind"
            label="Dạng"
            value={filters.kind}
            options={Object.entries(KINDS)}
            onChange={(value) => set({ kind: oneOf(KINDS, value) })}
          />
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <label htmlFor="mine" className="flex items-center gap-2">
            <Checkbox
              id="mine"
              checked={!!filters.mine}
              onCheckedChange={(checked) => set({ mine: checked === true || undefined })}
            />
            Của tôi
          </label>
          <label htmlFor="archived" className="flex items-center gap-2">
            <Checkbox
              id="archived"
              checked={!!filters.archived}
              onCheckedChange={(checked) => set({ archived: checked === true || undefined })}
            />
            Đã cất
          </label>
        </div>
      </div>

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
            {filtered ? "Không có câu hỏi nào khớp. Bỏ bớt điều kiện lọc." : "Chưa có câu hỏi nào."}
          </p>
        </div>
      )}
      <ul className="divide-y divide-border">
        {found.map((question) => (
          <Item key={question.id} question={question} />
        ))}
      </ul>
      {questions.hasNextPage && (
        <Button
          variant="secondary"
          className="justify-self-start"
          disabled={questions.isFetchingNextPage}
          onClick={() => questions.fetchNextPage()}
        >
          Xem thêm
        </Button>
      )}
    </div>
  );
}

function Filter({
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

function Item({ question }: { question: QuestionItem }) {
  return (
    <li className="grid gap-2 py-4">
      <p className="text-sm text-ink-3">{aboutQuestion(question)}</p>
      <QuestionText question={question} className="[--picture-height:12rem]" />
      <p className="flex flex-wrap items-center gap-x-4 text-sm">
        <span className="text-ink-3">{question.author_name}</span>
        <Button asChild variant="quiet">
          <Link
            to="/questions/$questionId"
            params={{ questionId: String(question.id) }}
            aria-label={`Mở câu hỏi: ${plainText(question.content).trim().slice(0, 80)}`}
          >
            Mở câu hỏi
          </Link>
        </Button>
      </p>
    </li>
  );
}
