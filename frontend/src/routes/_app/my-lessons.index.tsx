import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { myLessonsQuery } from "@/api/lessons";
import { meQuery } from "@/api/queries";
import rest from "@/art/rest.webp";
import { Field } from "@/components/auth-page";
import { PageHead } from "@/components/page-head";
import { NativeSelect } from "@/components/ui/native-select";
import { viDate } from "@/lib/attendance";
import { readsLessons } from "@/lib/capabilities";

export const Route = createFileRoute("/_app/my-lessons/")({ component: Screen });

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const canRead = readsLessons(me);
  const { data: lessons, isLoading, isError } = useQuery({ ...myLessonsQuery, enabled: canRead });
  const [chosen, setChosen] = useState(0);
  const subjects = [...new Map(lessons?.map((l) => [l.subject, l.subject_name]))];
  // One whose lessons are gone is no choice any more.
  const subject = subjects.some(([id]) => id === chosen) ? chosen : 0;
  const shown = lessons?.filter((l) => !subject || l.subject === subject);
  return (
    <section className="grid gap-6">
      <PageHead
        title="Bài giảng"
        lead={
          canRead
            ? "Bài thầy cô giao cho lớp, mới nhất ở trên."
            : "Trang này dành cho học sinh có lớp."
        }
        art="subjects"
      />
      {isLoading && <p className="italic text-ink-3">Đang tải bài giảng…</p>}
      {isError && (
        <p role="alert" className="text-destructive">
          Không tải được bài giảng. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {lessons?.length === 0 && (
        <div>
          <img src={rest} alt="" width={390} height={291} className="w-52" />
          <p className="italic text-ink-3">Chưa có bài giảng nào.</p>
        </div>
      )}
      {subjects.length > 1 && (
        <div className="w-full max-w-60">
          <Field id="my-lessons-subject" label="Môn">
            <NativeSelect
              id="my-lessons-subject"
              value={subject}
              onChange={(event) => setChosen(Number(event.target.value))}
            >
              <option value={0}>Tất cả</option>
              {subjects.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </NativeSelect>
          </Field>
        </div>
      )}
      <ul className="max-w-2xl divide-y divide-border">
        {shown?.map((lesson) => (
          <li key={lesson.id} className="grid gap-1 py-3">
            <Link
              to="/my-lessons/$lessonId"
              params={{ lessonId: String(lesson.id) }}
              className="justify-self-start py-1 font-semibold underline underline-offset-4 [overflow-wrap:anywhere]"
            >
              {lesson.title}
            </Link>
            <p className="text-sm text-ink-3 [overflow-wrap:anywhere]">
              {[lesson.subject_name, lesson.chapter].filter(Boolean).join(" · ")} · từ{" "}
              <span className="tabular-nums">{viDate(lesson.visible_from, true)}</span>
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
