import {
  type InfiniteData,
  type UseInfiniteQueryResult,
  useInfiniteQuery,
  useQuery,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import {
  type LessonFilters,
  type LibraryFilters,
  lessonsQuery,
  libraryChaptersQuery,
  libraryQuery,
} from "@/api/lessons";
import { meQuery } from "@/api/queries";
import { bankSubjectsQuery } from "@/api/questions";
import rest from "@/art/rest.webp";
import { Field } from "@/components/auth-page";
import { PageHead } from "@/components/page-head";
import { Filter } from "@/components/question-bank";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { reach } from "@/lib/capabilities";
import { aboutLesson, aboutShared } from "@/lib/lessons";
import { GRADES } from "@/lib/questions";

export const Route = createFileRoute("/_app/lessons/")({
  // Read in the screen (`filtersOf`): what is imported for it here would load with the first page.
  validateSearch: (search: Record<string, unknown>) => search,
  component: Screen,
});

/** The filters both tabs have, as the address names them; anything else in it is no filter. */
const filtersOf = (search: Record<string, unknown>) => ({
  subject: Number(search.subject) || undefined,
  grade: GRADES.find((grade) => grade === Number(search.grade)),
  q: String(search.q ?? "").trim() || undefined,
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
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <Tabs
      value={search.tab === "library" ? "library" : "own"}
      onValueChange={(tab) =>
        navigate({ search: { ...(tab === "library" && { tab }), ...filtersOf(search) } })
      }
      className="max-w-4xl"
    >
      <TabsList variant="line">
        <TabsTrigger value="own">Bài soạn</TabsTrigger>
        <TabsTrigger value="library">Của tổ</TabsTrigger>
      </TabsList>
      <TabsContent value="own" className="grid gap-6 pt-4">
        <Own />
      </TabsContent>
      <TabsContent value="library" className="grid gap-6 pt-4">
        <Library />
      </TabsContent>
    </Tabs>
  );
}

/** The member's own lessons, and those of others they answer for, as they are written. */
function Own() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const filters: LessonFilters = {
    ...filtersOf(search),
    archived: search.archived === true || undefined,
  };
  const change = (part: LessonFilters) => navigate({ search: { ...filters, ...part } });
  const lessons = useInfiniteQuery(lessonsQuery(filters));
  return (
    <>
      <div role="search" aria-label="Lọc bài giảng" className="grid gap-3">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-[1fr_1fr_2fr]">
          <SubjectAndGrade filters={filters} onChange={change} />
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
      <Found
        lessons={lessons}
        filters={filters}
        none="Chưa có bài giảng nào."
        to="/lessons/$lessonId"
        about={(lesson) => `${aboutLesson(lesson)} · ${lesson.author_name}`}
      />
    </>
  );
}

/** What the group shares. */
function Library() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const filters: LibraryFilters = {
    ...filtersOf(search),
    chapter: search.chapter ? String(search.chapter) : undefined,
  };
  const change = (part: LibraryFilters) =>
    navigate({ search: { tab: "library", ...filters, ...part } });
  const { subject, grade } = filters;
  const chapters = useQuery(libraryChaptersQuery({ subject, grade }));
  const lessons = useInfiniteQuery(libraryQuery(filters));
  return (
    <>
      <div
        role="search"
        aria-label="Lọc bài giảng của tổ"
        className="grid grid-cols-2 gap-3 md:grid-cols-[1fr_1fr_1fr_2fr]"
      >
        <SubjectAndGrade
          filters={filters}
          onChange={(part) => change({ ...part, chapter: undefined })}
        />
        <div className="max-md:col-span-2">
          <Filter
            id="lessons-chapter"
            label="Chương"
            value={filters.chapter}
            options={(chapters.data ?? []).map((chapter) => [chapter, chapter])}
            onChange={(value) => change({ chapter: value || undefined })}
          />
        </div>
        <Words
          words={filters.q ?? ""}
          onFind={(words) => change({ q: words.trim() || undefined })}
        />
      </div>
      <Found
        lessons={lessons}
        filters={filters}
        none="Tổ chưa có bài giảng nào được chia sẻ."
        to="/lessons/library/$lessonId"
        about={aboutShared}
      />
    </>
  );
}

function SubjectAndGrade({
  filters,
  onChange,
}: {
  filters: LibraryFilters;
  onChange: (part: { subject?: number; grade?: number }) => void;
}) {
  const subjects = useQuery(bankSubjectsQuery);
  return (
    <>
      <Filter
        id="lessons-subject"
        label="Môn"
        value={filters.subject}
        options={(subjects.data ?? []).map((s) => [s.id, s.name])}
        onChange={(value) => onChange({ subject: Number(value) || undefined })}
      />
      <Filter
        id="lessons-grade"
        label="Khối"
        value={filters.grade}
        options={GRADES.map((grade) => [grade, String(grade)])}
        onChange={(value) => onChange({ grade: Number(value) || undefined })}
      />
    </>
  );
}

/** The lessons that match, 50 a page. */
function Found<T extends { id: number; title: string }>({
  lessons,
  filters,
  none,
  to,
  about,
}: {
  lessons: UseInfiniteQueryResult<InfiniteData<{ results: T[] }>>;
  filters: LessonFilters | LibraryFilters;
  none: string; // said when there are none at all
  to: "/lessons/$lessonId" | "/lessons/library/$lessonId";
  about: (lesson: T) => string;
}) {
  const found = lessons.data?.pages.flatMap((page) => page.results) ?? [];
  const filtered = Object.values(filters).some((value) => value !== undefined);
  return (
    <>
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
            {filtered ? "Không có bài giảng nào khớp. Bỏ bớt điều kiện lọc." : none}
          </p>
        </div>
      )}
      <ul className="divide-y divide-border">
        {found.map((lesson) => (
          <li key={lesson.id} className="grid gap-1 py-3">
            <Link
              to={to}
              params={{ lessonId: String(lesson.id) }}
              className="justify-self-start font-semibold underline underline-offset-4 [overflow-wrap:anywhere]"
            >
              {lesson.title}
            </Link>
            <p className="text-sm text-ink-3 [overflow-wrap:anywhere]">{about(lesson)}</p>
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
    </>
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
