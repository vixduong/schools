import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { api } from "@/api/client";
import { type Lesson, LESSONS_KEY, lessonQuery } from "@/api/lessons";
import { FormError, formMessage } from "@/components/auth-page";
import { LessonClasses } from "@/components/lesson-classes";
import { LessonForm, useLessonDraft } from "@/components/lesson-form";
import { PageHead } from "@/components/page-head";
import { Button } from "@/components/ui/button";
import { aboutLesson, lessonFailure } from "@/lib/lessons";

export const Route = createFileRoute("/_app/lessons/$lessonId")({ component: Screen });

function Screen() {
  const { lessonId } = Route.useParams();
  const { data: lesson, isPending, isError, isFetching } = useQuery(lessonQuery(Number(lessonId)));
  return (
    <section className="grid gap-6">
      <p>
        <Link to="/lessons" className="text-sm underline underline-offset-4">
          Danh sách bài giảng
        </Link>
      </p>
      {!lesson && <PageHead title="Bài giảng" art="subjects" />}
      {isPending && <p className="italic text-ink-3">Đang tải bài giảng…</p>}
      {isError && !lesson && (
        <p role="alert" className="text-destructive">
          Không mở được bài giảng. Bài có thể không tồn tại, hoặc bạn không có quyền xem; kiểm tra
          mạng rồi tải lại trang.
        </p>
      )}
      {lesson && <LessonPage key={lesson.id} lesson={lesson} isFetching={isFetching} />}
    </section>
  );
}

function LessonPage({ lesson, isFetching }: { lesson: Lesson; isFetching: boolean }) {
  const drafted = useLessonDraft(lesson);
  return (
    <>
      <PageHead
        // A title runs to 200 characters: at the usual size it would fill a phone.
        title={
          <span className="block text-3xl [overflow-wrap:anywhere] sm:text-4xl">
            {lesson.title}
          </span>
        }
        lead={`${aboutLesson(lesson)} · ${lesson.author_name}`}
        art="subjects"
      >
        <PutAway lesson={lesson} isFetching={isFetching} />
      </PageHead>
      <div className="grid min-w-0 grid-cols-1 gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <LessonForm drafted={drafted} isFetching={isFetching} />
        <LessonClasses lesson={lesson} unsaved={!!drafted.draft || !!drafted.pending} />
      </div>
    </>
  );
}

/** For its author, putting the lesson away and taking it back. */
function PutAway({
  lesson: { id, archived, can },
  isFetching,
}: {
  lesson: Lesson;
  isFetching: boolean;
}) {
  const queryClient = useQueryClient();
  const putAway = useMutation({
    mutationFn: async () => {
      const params = { path: { id } };
      const { data, response, error } = archived
        ? await api.POST("/api/lessons/{id}/restore/", { params })
        : await api.POST("/api/lessons/{id}/archive/", { params });
      if (!data) throw lessonFailure(response.status, error);
      return data as Lesson;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(lessonQuery(id).queryKey, data);
    },
    // Done or not, the lesson is the server's word. A failure is said without waiting for it.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: LESSONS_KEY });
    },
  });
  return (
    <div className="mt-3 grid gap-2">
      {archived && (
        <p role="status" className="text-sm font-semibold">
          Bài giảng đã cất: không còn trong danh sách. Các lớp đã giao vẫn đọc được.
        </p>
      )}
      {can.edit && (
        <Button
          variant="quiet"
          className="justify-self-start"
          disabled={putAway.isPending || (putAway.isError && isFetching)}
          onClick={() => putAway.mutate()}
        >
          {archived ? "Lấy lại" : "Cất đi"}
        </Button>
      )}
      <FormError message={formMessage(putAway.error)} />
    </div>
  );
}
