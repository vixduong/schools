import { useInfiniteQuery, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { type LessonFilters, lessonsQuery } from "@/api/lessons";
import { meQuery } from "@/api/queries";
import { bankSubjectsQuery } from "@/api/questions";
import rest from "@/art/rest.webp";
import { Field } from "@/components/auth-page";
import { PageHead } from "@/components/page-head";
import { Filter } from "@/components/question-bank";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { reach } from "@/lib/capabilities";
import { aboutLesson } from "@/lib/lessons";
import { GRADES } from "@/lib/questions";

export const Route = createFileRoute("/_app/lessons/")({
  // Read in the screen (`filtersOf`): what is imported for it here would load with the first page.
  validateSearch: (search: Record<string, unknown>) => search,
  component: Screen,
});

/** The filters an address names; anything else in it is no filter. */
const filtersOf = (search: Record<string, unknown>): LessonFilters => ({
  subject: Number(search.subject) || undefined,
  grade: GRADES.find((grade) => grade === Number(search.grade)),
  q: String(search.q ?? "").trim() || undefined,
  archived: search.archived === true || undefined,
});

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  // Not `lessons.view`, which a Primary teacher has: the server refuses them.
  const canSee = !!reach(me, "question.view");
  return (
    <section className="grid gap-6">
      <PageHead
        title="Bài giảng"
        lead={
          canSee
            ? "Soạn bài rồi giao cho lớp; mỗi lớp đọc đúng bản đã giao."
            : "Bạn không có quyền xem bài giảng."
        }
        art="subjects"
      >
        {reach(me, "question.author") === "write" && (
          <Button asChild className="mt-3">
            <Link to="/lessons/new">Soạn bài giảng</Link>
          </Button>
        )}
      </PageHead>
      {canSee && <Lessons />}
    </section>
  );
}

function Lessons() {
  const filters = filtersOf(Route.useSearch());
  const navigate = Route.useNavigate();
  const change = (part: LessonFilters) => navigate({ search: { ...filters, ...part } });
  const subjects = useQuery(bankSubjectsQuery);
  const lessons = useInfiniteQuery(lessonsQuery(filters));
  const found = lessons.data?.pages.flatMap((page) => page.results) ?? [];
  const filtered = Object.values(filters).some((value) => value !== undefined);
  return (
    <div className="grid max-w-4xl gap-6">
      <div role="search" aria-label="Lọc bài giảng" className="grid gap-3">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-[1fr_1fr_2fr]">
          <Filter
            id="lessons-subject"
            label="Môn"
            value={filters.subject}
            options={(subjects.data ?? []).map((s) => [s.id, s.name])}
            onChange={(value) => change({ subject: Number(value) || undefined })}
          />
          <Filter
            id="lessons-grade"
            label="Khối"
            value={filters.grade}
            options={GRADES.map((grade) => [grade, String(grade)])}
            onChange={(value) => change({ grade: Number(value) || undefined })}
          />
          <Words
            words={filters.q ?? ""}
            onFind={(words) => change({ q: words.trim() || undefined })}
          />
        </div>
        <label htmlFor="lessons-archived" className="flex w-fit items-center gap-2 text-sm">
          <Checkbox
            id="lessons-archived"
            checked={!!filters.archived}
            onCheckedChange={(checked) => change({ archived: checked === true || undefined })}
          />
          Đã cất
        </label>
      </div>
      {lessons.isPending && <p className="italic text-ink-3">Đang tải bài giảng…</p>}
      {lessons.isError && (
        <p role="alert" className="text-destructive">
          Không tải được bài giảng. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {lessons.data && found.length === 0 && (
        <div>
          <img src={rest} alt="" width={390} height={291} className="w-52" />
          <p className="italic text-ink-3">
            {filtered
              ? "Không có bài giảng nào khớp. Bỏ bớt điều kiện lọc."
              : "Chưa có bài giảng nào."}
          </p>
        </div>
      )}
      <ul className="divide-y divide-border">
        {found.map((lesson) => (
          <li key={lesson.id} className="grid gap-1 py-3">
            <Link
              to="/lessons/$lessonId"
              params={{ lessonId: String(lesson.id) }}
              className="justify-self-start font-semibold underline underline-offset-4 [overflow-wrap:anywhere]"
            >
              {lesson.title}
            </Link>
            <p className="text-sm text-ink-3 [overflow-wrap:anywhere]">
              {aboutLesson(lesson)} · {lesson.author_name}
            </p>
          </li>
        ))}
      </ul>
      {lessons.hasNextPage && (
        <Button
          type="button"
          variant="secondary"
          className="justify-self-start"
          disabled={lessons.isFetchingNextPage}
          onClick={() => lessons.fetchNextPage()}
        >
          Xem thêm
        </Button>
      )}
    </div>
  );
}

function Words({ words, onFind }: { words: string; onFind: (words: string) => void }) {
  const [typed, setTyped] = useState(words);
  // As the address says, also after going back.
  const [was, setWas] = useState(words);
  if (words !== was) {
    setWas(words);
    setTyped(words);
  }
  return (
    <form
      className="flex items-end gap-2 max-md:col-span-2"
      onSubmit={(event) => {
        event.preventDefault();
        onFind(typed);
      }}
    >
      <div className="min-w-0 flex-1">
        <Field id="lessons-words" label="Tìm trong tên và nội dung">
          <Input
            id="lessons-words"
            type="search"
            maxLength={200}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </Field>
      </div>
      <Button type="submit" variant="secondary">
        Tìm
      </Button>
    </form>
  );
}
