import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useLocation } from "@tanstack/react-router";
import { api } from "@/api/client";
import { type Lesson, LESSONS_KEY, lessonQuery } from "@/api/lessons";
import { FormError, formMessage } from "@/components/auth-page";
import { Downloads } from "@/components/downloads";
import { LessonClasses } from "@/components/lesson-classes";
import { LessonForm, useLessonDraft } from "@/components/lesson-form";
import { LessonSharing } from "@/components/lesson-sharing";
import { PageHead } from "@/components/page-head";
import { Button } from "@/components/ui/button";
import { aboutLesson, isMine, lessonFailure } from "@/lib/lessons";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** On the page of a copy just made: the author of the original, whom the API does not name. */
    copiedFrom?: string;
  }
}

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
  const copiedFrom = useLocation({ select: ({ state }) => state.copiedFrom });
  const unsaved = !!drafted.draft || !!drafted.pending;
  return (
    <>
      <PageHead
        // A title runs to 200 characters: at the usual size it would fill a phone.
        title={
          <span className="block text-3xl [overflow-wrap:anywhere] sm:text-4xl">
            {lesson.title}
          </span>
        }
        lead={`${aboutLesson(lesson)} · ${isMine(lesson) ? "bài của bạn" : lesson.author_name}`}
        art="subjects"
      >
        {copiedFrom && (
          <p className="mt-3 text-sm font-semibold">
            Đây là bài chép của bạn. Sửa ở đây không đổi bài gốc của {copiedFrom}.
          </p>
        )}
        <PutAway lesson={lesson} isFetching={isFetching} />
      </PageHead>
      <div className="grid min-w-0 grid-cols-1 gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <LessonForm drafted={drafted} isFetching={isFetching} />
        <div className="grid content-start gap-8">
          <LessonClasses lesson={lesson} unsaved={unsaved} />
          <LessonSharing lesson={lesson} unsaved={unsaved} isFetching={isFetching} />
          <Downloads
            kinds={["lesson"]}
            of={{
              id: lesson.id,
              stamp: lesson.number,
              queryKey: lessonQuery(lesson.id).queryKey,
              about: `bản ${lesson.number}`,
              version: async () => lesson.number,
            }}
            unsaved={unsaved}
          />
        </div>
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
