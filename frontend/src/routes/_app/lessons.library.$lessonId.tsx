import {
  type MutationState,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { api } from "@/api/client";
import {
  type Lesson,
  LESSONS_KEY,
  type LibraryLesson,
  lessonQuery,
  libraryLessonQuery,
} from "@/api/lessons";
import { meQuery } from "@/api/queries";
import { useAuthoredSubjects } from "@/api/questions";
import {
  Field,
  FormError,
  fieldError,
  formMessage,
  invalidProps,
  useFocusRefused,
} from "@/components/auth-page";
import { ContentOutline, ContentView } from "@/components/content/content-view";
import { Downloads } from "@/components/downloads";
import { UnsureSaved } from "@/components/draft-controls";
import { PageHead } from "@/components/page-head";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { reach } from "@/lib/capabilities";
import { aboutShared, copyFailure } from "@/lib/lessons";
import { notRead } from "@/lib/exports";
import { FormFailure } from "@/lib/messages";
import { GRADES } from "@/lib/questions";

export const Route = createFileRoute("/_app/lessons/library/$lessonId")({ component: Screen });

function Screen() {
  const { lessonId } = Route.useParams();
  return <SharedLesson key={lessonId} id={Number(lessonId)} />;
}

type Where = { subject: number; grade_number: number };

/** The number of the version shared, for who also reads the later ones: an export that names none
 * would be of the latest. A colleague is told no number, and is given the one that is shared. */
async function sharedVersion(id: number): Promise<number | undefined> {
  const { data, response } = await api.GET("/api/lessons/{id}/", { params: { path: { id } } });
  if (response.status === 404) return undefined;
  if (!data) throw new Error("lesson");
  if (data.shared_version === null) throw notRead();
  return data.shared_version;
}

/** A colleague's lesson in the version they share, to read and to copy. */
function SharedLesson({ id }: { id: number }) {
  const queryClient = useQueryClient();
  const navigate = Route.useNavigate();
  const { data: me } = useSuspenseQuery(meQuery);
  const { subjects, isError: noSubjects } = useAuthoredSubjects();
  const { data: lesson, isPending, isError } = useQuery(libraryLessonQuery(id));
  // The lesson as it was then: the dialog outlasts the end of the sharing.
  const [copying, setCopying] = useState<LibraryLesson | null>(null);
  const mutationKey = [...LESSONS_KEY, "copy", id];
  const copy = useMutation({
    mutationKey,
    gcTime: Infinity, // for `last`, when the page is opened again
    mutationFn: async (body: Where) => {
      const { data, response, error } = await api.POST("/api/lessons/{id}/copy/", {
        params: { path: { id } },
        body,
      });
      if (!data) throw copyFailure(response.status, error);
      return data as Lesson;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(lessonQuery(data.id).queryKey, data);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: LESSONS_KEY });
    },
  });
  // The last copy of this lesson, also one sent before the page was left. After a refusal nothing
  // was made; after a lost answer only the list says whether it was.
  const last = useMutationState({
    filters: { mutationKey },
    select: ({ state }) => state as MutationState<Lesson, Error, Where>,
  }).at(-1);
  const pending = last?.status === "pending";
  const lost = last?.status === "error" && !(last.error instanceof FormFailure);
  const opener = useRef<HTMLButtonElement>(null);
  const gone = useRef<HTMLParagraphElement>(null);
  return (
    <section className="grid gap-6">
      <p>
        <Link
          to="/lessons"
          search={{ tab: "library" }}
          className="text-sm underline underline-offset-4"
        >
          Bài giảng của tổ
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
          lead={aboutShared(lesson)}
          art="subjects"
        >
          {reach(me, "question.author") === "write" && (
            <div className="mt-3 grid gap-2">
              <Button
                ref={opener}
                className="justify-self-start"
                disabled={subjects.length === 0 || pending || copy.isSuccess}
                onClick={() => setCopying(lesson)}
              >
                Chép về của tôi
              </Button>
              {pending && (
                <p role="status" className="text-sm text-ink-3">
                  Đang chép…
                </p>
              )}
              <FormError
                message={
                  noSubjects
                    ? "Không tải được các môn bạn dạy nên chưa chép được. Tải lại trang."
                    : undefined
                }
              />
            </div>
          )}
        </PageHead>
      ) : (
        <PageHead title="Bài giảng" art="subjects" />
      )}
      {/* Sent before the page was left: one sent from this page opens its copy. */}
      {last?.status === "success" && last.data && !copy.isSuccess && (
        <p role="status" className="flex flex-wrap gap-x-4 text-sm">
          <span>Bạn đã chép bài này.</span>
          <Link
            to="/lessons/$lessonId"
            params={{ lessonId: String(last.data.id) }}
            className="underline underline-offset-4"
          >
            Mở bài chép
          </Link>
        </p>
      )}
      {isPending && <p className="italic text-ink-3">Đang tải bài giảng…</p>}
      {(lesson === null || (isError && !lesson)) && (
        <p ref={gone} tabIndex={-1} role="alert" className="text-destructive outline-none">
          {isError
            ? "Không tải được bài giảng. Kiểm tra mạng rồi tải lại trang."
            : "Bài giảng này không có, hoặc không còn được chia sẻ với bạn."}
        </p>
      )}
      {lesson && (
        <Downloads
          kinds={["lesson"]}
          of={{
            id,
            stamp: lesson.shared_at,
            queryKey: libraryLessonQuery(id).queryKey,
            version: () => sharedVersion(id),
          }}
        />
      )}
      {lesson && (
        <article className="grid max-w-2xl gap-6 [&>*]:min-w-0">
          <ContentOutline document={lesson.content} />
          <ContentView document={lesson.content} profile="lesson" />
        </article>
      )}
      {copying && (
        <CopyDialog
          lesson={copying}
          subjects={subjects}
          sent={lost ? last.variables : undefined}
          pending={pending}
          error={copy.error}
          onCopy={(where) => {
            // Not `isPending`, which a second press may come before.
            if (queryClient.isMutating({ mutationKey })) return;
            copy.mutate(where, {
              // Passed here: a page left meanwhile is not left again.
              onSuccess: ({ id: made }) => {
                setCopying(null);
                navigate({
                  to: "/lessons/$lessonId",
                  params: { lessonId: String(made) },
                  state: { copiedFrom: copying.author_name },
                });
              },
            });
          }}
          onClose={() => {
            copy.reset(); // a refusal; a lost answer stays in `last`
            setCopying(null);
          }}
          onClosed={() => (opener.current ?? gone.current)?.focus()}
        />
      )}
    </section>
  );
}

function CopyDialog({
  lesson,
  subjects,
  sent,
  pending,
  error,
  onCopy,
  onClose,
  onClosed,
}: {
  lesson: LibraryLesson;
  subjects: { id: number; name: string }[];
  sent?: Where; // the copy whose answer was lost
  pending: boolean; // a request in flight cannot be called back, so nothing offers to
  error: Error | null;
  onCopy: (where: Where) => void;
  onClose: () => void;
  onClosed: () => void;
}) {
  const [picked, setPicked] = useState(sent?.subject ?? lesson.subject);
  const [grade, setGrade] = useState(sent?.grade_number ?? lesson.grade_number);
  const subject = subjects.find((s) => s.id === picked)?.id ?? subjects[0]?.id;
  const lost = !!sent;
  const send = () => {
    if (!pending && subject) onCopy({ subject, grade_number: grade });
  };
  const form = useRef<HTMLFormElement>(null);
  useFocusRefused(form, error);
  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent
        showCloseButton={!pending}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
        className="max-h-[90dvh] overflow-y-auto [&>*]:min-w-0"
      >
        <form
          ref={form}
          noValidate
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!lost) send();
          }}
        >
          <DialogHeader>
            <DialogTitle>Chép về của tôi</DialogTitle>
            <DialogDescription className="[overflow-wrap:anywhere]">
              "{lesson.title}" thành một bài giảng mới của bạn. Sửa bài chép không đổi bài gốc của{" "}
              {lesson.author_name}.
            </DialogDescription>
          </DialogHeader>
          <fieldset disabled={pending || lost} className="grid min-w-0 gap-4">
            <Field id="subject" label="Chép vào môn" error={fieldError(error, "subject")}>
              <NativeSelect
                id="subject"
                value={subject ?? ""}
                onChange={(event) => setPicked(Number(event.target.value))}
                {...invalidProps(error, "subject")}
              >
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field
              id="grade_number"
              label="Khối của bài chép"
              error={fieldError(error, "grade_number")}
            >
              <NativeSelect
                id="grade_number"
                value={grade}
                onChange={(event) => setGrade(Number(event.target.value))}
                {...invalidProps(error, "grade_number")}
              >
                {GRADES.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          </fieldset>
          {lost ? (
            <UnsureSaved name="bài chép" to="/lessons" again="chép lại" onMissing={send} />
          ) : (
            <FormError message={formMessage(error)} />
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={pending} onClick={onClose}>
              Huỷ
            </Button>
            <Button type="submit" disabled={pending || lost || !subject}>
              Chép bài
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
