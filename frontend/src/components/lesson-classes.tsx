import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import { api } from "@/api/client";
import {
  type Lesson,
  type LessonPublication,
  LESSONS_KEY,
  lessonPublicationsQuery,
  lessonQuery,
} from "@/api/lessons";
import { useTeaching } from "@/api/online-tests";
import { Field, FormError, formMessage } from "@/components/auth-page";
import { ContentView } from "@/components/content/content-view";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  isRead,
  listed,
  publicationFailure,
  publicationText,
  sayDay,
  schoolToday,
} from "@/lib/lessons";

type Class = { id: number; name: string };
type Step =
  | { step: "publish"; classes: Class[]; version: number; visible_from?: string }
  | { step: "withdraw"; classes: Class[] };

function send(id: number, asked: Step) {
  const params = { path: { id } };
  const classes = asked.classes.map((c) => c.id);
  if (asked.step === "withdraw")
    return api.POST("/api/lessons/{id}/withdraw/", { params, body: { classes } });
  const { version, visible_from } = asked;
  return api.POST("/api/lessons/{id}/publish/", {
    params,
    body: { classes, version, visible_from },
  });
}

/** What each class was given of the lesson, and for who may: giving it and taking it back. */
export function LessonClasses({
  lesson,
  unsaved, // something typed, or a draft on offer: not in any version yet
}: {
  lesson: Lesson;
  unsaved: boolean;
}) {
  const queryClient = useQueryClient();
  const { queryKey, ...read } = lessonPublicationsQuery(lesson.id);
  const publications = useQuery({ queryKey, ...read });
  const [asking, setAsking] = useState<Step["step"] | null>(null);
  const [shown, setShown] = useState<number | null>(null);
  const step = useMutation({
    mutationFn: async (asked: Step) => {
      const { data, response, error } = await send(lesson.id, asked);
      if (!data) {
        const names = asked.classes.map((c) => c.name);
        throw publicationFailure(response.status, error, lesson, names);
      }
      return data;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(queryKey, data);
      setAsking(null);
    },
    // Done or not, the classes are the server's word. A failure is said without waiting for it.
    onSettled: (_, error) => {
      const reading = queryClient.invalidateQueries({ queryKey: LESSONS_KEY });
      return error ? undefined : reading;
    },
  });
  const heading = useRef<HTMLHeadingElement>(null);
  // Not to the button that opened it: after the last class is taken back that one is off.
  const onClosed = (event: Event) => {
    event.preventDefault();
    heading.current?.focus();
  };
  const rows = publications.data;
  const given = rows?.filter((row) => !row.withdrawn_at) ?? [];
  const held = step.isPending || (step.isError && publications.isFetching);
  const ask = (name: Step["step"]) => () => {
    step.reset();
    setAsking(name);
  };
  const asked = {
    lesson,
    held,
    pending: step.isPending,
    error: formMessage(step.error),
    onSend: (sent: Step) => step.mutate(sent),
    onClose: () => {
      step.reset();
      setAsking(null);
    },
    onClosed,
  };

  return (
    <section aria-labelledby="lesson-classes" className="grid content-start gap-3">
      <h2
        id="lesson-classes"
        ref={heading}
        tabIndex={-1}
        className="font-serif text-2xl font-bold outline-none"
      >
        Các lớp
      </h2>
      {publications.isPending && <p className="italic text-ink-3">Đang tải các lớp…</p>}
      {publications.isError && (
        <p role="alert" className="text-destructive">
          Không tải được các lớp đã giao. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {rows?.length === 0 && <p className="italic text-ink-3">Chưa giao cho lớp nào.</p>}
      {!!rows?.length && (
        <ul className="divide-y divide-border">
          {rows.map((row) => (
            <li key={row.school_class} className="py-2">
              <span className="font-semibold">{row.school_class_name}</span>: {publicationText(row)}
              {!row.withdrawn_at && (
                <Button
                  variant="quiet"
                  className="block text-sm"
                  onClick={() => setShown(row.version)}
                >
                  Xem bản {row.version}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!!rows?.length && <p className="text-sm text-ink-3">Bản đang soạn là {lesson.latest}.</p>}
      {(lesson.can.edit || lesson.can.withdraw) && (
        <div className="flex flex-wrap gap-3">
          {lesson.can.edit && (
            <Button disabled={held || unsaved || !rows} onClick={ask("publish")}>
              Giao cho lớp
            </Button>
          )}
          {lesson.can.withdraw && (
            <Button
              variant="secondary"
              disabled={held || given.length === 0}
              onClick={ask("withdraw")}
            >
              Thu hồi
            </Button>
          )}
        </div>
      )}
      {lesson.can.edit && unsaved && <p className="text-sm text-ink-3">Lưu bài trước khi giao.</p>}
      {asking === "publish" && <PublishDialog {...asked} rows={rows ?? []} />}
      {asking === "withdraw" && <WithdrawDialog {...asked} given={given} />}
      {shown !== null && (
        <VersionDialog
          lesson={lesson}
          version={shown}
          onClose={() => setShown(null)}
          onClosed={onClosed}
        />
      )}
    </section>
  );
}

type Asked = {
  lesson: Lesson;
  held: boolean;
  pending: boolean; // a request in flight cannot be called back, so nothing offers to
  error?: string;
  onSend: (sent: Step) => void;
  onClose: () => void;
  onClosed: (event: Event) => void; // where the focus goes then
};

function PublishDialog({ lesson, rows, ...asked }: Asked & { rows: LessonPublication[] }) {
  const { classes, isPending, isError } = useTeaching(lesson.subject);
  const [picked, setPicked] = useState<Class[]>([]);
  // As it was when this opened, whatever is saved elsewhere or strikes midnight meanwhile.
  const [{ today, latest }] = useState(() => ({ today: schoolToday(), latest: lesson.latest }));
  const [day, setDay] = useState(today);
  const [noDay, setNoDay] = useState(false);
  const [version, setVersion] = useState(latest);
  const dayField = useRef<HTMLInputElement>(null);
  const rowOf = (id: number) => rows.find((row) => row.school_class === id);
  const later = day > today;
  const losing = later ? picked.filter((c) => isRead(rowOf(c.id))) : [];
  const names = (of: Class[]) => listed(of.map((c) => c.name));
  return (
    <ClassesDialog
      {...asked}
      title="Giao cho lớp"
      said={`Bài giảng khối ${lesson.grade_number}: chỉ giao được cho lớp khối ${lesson.grade_number}.`}
      confirm="Giao bài"
      classes={classes.map((c) => ({ ...c, has: publicationText(rowOf(c.id)) }))}
      none={
        isPending
          ? "Đang tải các lớp bạn dạy…"
          : isError
            ? "Không tải được các lớp bạn dạy. Kiểm tra mạng rồi tải lại trang."
            : `Năm học này bạn không dạy ${lesson.subject_name} ở lớp nào.`
      }
      picked={picked}
      onPick={setPicked}
      onConfirm={(classes) => {
        if (!day) {
          setNoDay(true);
          return dayField.current?.focus();
        }
        asked.onSend({
          step: "publish",
          classes,
          version,
          // Today is the server's to say: this computer's clock may be wrong.
          ...(day !== today && { visible_from: day }),
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id="publish-day"
          label="Cho đọc từ ngày"
          error={noDay && !day ? "Chọn ngày." : undefined}
        >
          <Input
            id="publish-day"
            ref={dayField}
            type="date"
            value={day}
            onChange={(event) => setDay(event.target.value)}
            {...(noDay &&
              !day && { "aria-invalid": true, "aria-describedby": "publish-day-error" })}
          />
        </Field>
        <Field id="publish-version" label="Bản">
          <NativeSelect
            id="publish-version"
            value={version}
            onChange={(event) => setVersion(Number(event.target.value))}
          >
            {Array.from({ length: latest }, (_, i) => latest - i).map((number) => (
              <option key={number} value={number}>
                {number === latest ? `${number} (mới nhất)` : number}
              </option>
            ))}
          </NativeSelect>
        </Field>
      </div>
      <div role="status" className="grid gap-1 text-sm">
        {picked.length > 0 && day && (
          <p>
            Học sinh lớp {names(picked)} đọc được bản {version}{" "}
            {later ? `từ ${sayDay(day)}` : "ngay khi giao"}.
          </p>
        )}
        {losing.length > 0 && (
          <p className="font-semibold">
            Lớp {names(losing)} đang đọc bài sẽ không thấy bài nữa cho đến ngày đó.
          </p>
        )}
      </div>
    </ClassesDialog>
  );
}

function WithdrawDialog({ lesson, given, ...asked }: Asked & { given: LessonPublication[] }) {
  const [picked, setPicked] = useState<Class[]>([]);
  return (
    <ClassesDialog
      {...asked}
      title="Thu hồi bài giảng"
      said={`Các lớp đã chọn không còn thấy "${lesson.title}", và không trở lại bản đã giao trước đó. Muốn cho đọc lại thì giao lại.`}
      confirm="Thu hồi bài"
      classes={given.map((row) => ({
        id: row.school_class,
        name: row.school_class_name,
        has: publicationText(row),
      }))}
      none="Không còn lớp nào có bài này."
      picked={picked}
      onPick={setPicked}
      onConfirm={(classes) => asked.onSend({ step: "withdraw", classes })}
    />
  );
}

/** A step taken for the classes that are ticked, of `classes`. */
function ClassesDialog({
  title,
  said,
  confirm,
  classes,
  none,
  picked,
  held,
  pending,
  error,
  onPick,
  onConfirm,
  onClose,
  onClosed,
  children,
}: Omit<Asked, "lesson" | "onSend"> & {
  title: string;
  said: string;
  confirm: string;
  classes: (Class & { has: string })[]; // with what each has of the lesson
  none: string; // said when there are no classes
  picked: Class[];
  onPick: (picked: Class[]) => void;
  onConfirm: (classes: Class[]) => void;
  children?: ReactNode;
}) {
  const [missing, setMissing] = useState(false);
  const list = useRef<HTMLFieldSetElement>(null);
  const isPicked = (id: number) => picked.some((c) => c.id === id);
  // Of those listed now: one taken back elsewhere meanwhile is gone, and no longer asked for.
  const chosen = classes.filter((c) => isPicked(c.id));
  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent
        showCloseButton={!pending}
        onCloseAutoFocus={onClosed}
        className="max-h-[90dvh] overflow-y-auto [&>*]:min-w-0"
      >
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (held) return;
            if (chosen.length > 0) return onConfirm(chosen);
            setMissing(true);
            list.current?.querySelector("button")?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className="[overflow-wrap:anywhere]">{said}</DialogDescription>
          </DialogHeader>
          <fieldset disabled={held} className="grid min-w-0 gap-4">
            {classes.length === 0 ? (
              <p className="italic text-ink-3">{none}</p>
            ) : (
              <fieldset ref={list} className="grid gap-2">
                <legend className="mb-2 text-sm font-semibold">Lớp</legend>
                {classes.map(({ id, name, has }) => (
                  <label
                    key={id}
                    htmlFor={`class-${id}`}
                    className="flex cursor-pointer items-start gap-2"
                  >
                    <Checkbox
                      id={`class-${id}`}
                      className="mt-1"
                      checked={isPicked(id)}
                      onCheckedChange={(checked) => {
                        setMissing(false);
                        // In the order they are listed, not ticked.
                        onPick(
                          classes.filter((c) => (c.id === id ? checked === true : isPicked(c.id))),
                        );
                      }}
                      {...(missing && {
                        "aria-invalid": true,
                        "aria-describedby": "classes-error",
                      })}
                    />
                    <span>
                      <span className="font-semibold">{name}</span>{" "}
                      <span className="text-sm text-ink-3">{has}</span>
                    </span>
                  </label>
                ))}
                {missing && (
                  <p id="classes-error" role="alert" className="text-sm text-destructive">
                    Chọn ít nhất một lớp.
                  </p>
                )}
              </fieldset>
            )}
            {children}
          </fieldset>
          <FormError message={error} />
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={pending} onClick={onClose}>
              Huỷ
            </Button>
            <Button type="submit" disabled={held || classes.length === 0}>
              {confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The version a class has, which may be older than the one on the page. */
function VersionDialog({
  lesson,
  version,
  onClose,
  onClosed,
}: Pick<Asked, "lesson" | "onClose" | "onClosed"> & { version: number }) {
  const { data, isPending } = useQuery(lessonQuery(lesson.id, version));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        onCloseAutoFocus={onClosed}
        className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl [&>*]:min-w-0"
      >
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">{(data ?? lesson).title}</DialogTitle>
          <DialogDescription>Bản {version}, như học sinh đọc.</DialogDescription>
        </DialogHeader>
        {data && <ContentView document={data.content} profile="lesson" />}
        {!data && isPending && <p className="italic text-ink-3">Đang tải…</p>}
        {!data && !isPending && (
          <p role="alert" className="text-destructive">
            Không tải được bản này. Kiểm tra mạng rồi mở lại.
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
