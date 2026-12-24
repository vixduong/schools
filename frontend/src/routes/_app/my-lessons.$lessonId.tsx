import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { myLessonQuery } from "@/api/lessons";
import { meQuery } from "@/api/queries";
import { ContentOutline, ContentView } from "@/components/content/content-view";
import { PageHead } from "@/components/page-head";
import { readsLessons } from "@/lib/capabilities";

export const Route = createFileRoute("/_app/my-lessons/$lessonId")({ component: Screen });

function Screen() {
  const { lessonId } = Route.useParams();
  const { data: me } = useSuspenseQuery(meQuery);
  const canRead = readsLessons(me);
  const {
    data: lesson,
    isLoading,
    isError,
  } = useQuery({ ...myLessonQuery(Number(lessonId)), enabled: canRead });
  return (
    <section className="grid gap-6">
      <p>
        <Link to="/my-lessons" className="text-sm underline underline-offset-4">
          Các bài giảng
        </Link>
      </p>
      {lesson ? (
        <PageHead
          // A title runs to 200 characters: at the usual size it would fill a phone.
          title={
            <span className="block text-3xl [overflow-wrap:anywhere] sm:text-4xl">
              {lesson.title}
            </span>
          }
          lead={[lesson.subject_name, lesson.chapter].filter(Boolean).join(" · ")}
          art="subjects"
        />
      ) : (
        <PageHead
          title="Bài giảng"
          lead={canRead ? undefined : "Trang này dành cho học sinh có lớp."}
          art="subjects"
        />
      )}
      {isLoading && <p className="italic text-ink-3">Đang tải bài giảng…</p>}
      {(lesson === null || (isError && !lesson)) && (
        <p role="alert" className="text-destructive">
          {isError
            ? "Không tải được bài giảng. Kiểm tra mạng rồi tải lại trang."
            : "Bài giảng này không có, hoặc không dành cho lớp bạn."}
        </p>
      )}
      {lesson && (
        <article className="grid max-w-2xl gap-6 [&>*]:min-w-0">
          <ContentOutline document={lesson.content} />
          <ContentView document={lesson.content} profile="lesson" />
        </article>
      )}
    </section>
  );
}
