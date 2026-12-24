import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useRef, useState } from "react";
import { api } from "@/api/client";
import {
  GRADEBOOK_KEY,
  type SemesterAction,
  type SemesterLock,
  type SemesterSubject,
  semesterLocksQuery,
  type Term,
  termsQuery,
} from "@/api/grades";
import { meQuery } from "@/api/queries";
import { yearsQuery } from "@/api/timetable";
import { Field, FormError, fieldError, formMessage } from "@/components/auth-page";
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
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { reach } from "@/lib/capabilities";
import { SEMESTER_STATE, semesterFailure, stamp } from "@/lib/grades";

export const Route = createFileRoute("/_app/semester-locks")({ component: Screen });

const TITLE = "Khóa học kỳ";

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  if (!reach(me, "semester.lock")) {
    return (
      <section>
        <PageHead title={TITLE} lead="Bạn không có quyền khóa học kỳ." art="gradebook" />
      </section>
    );
  }
  return <Locks />;
}

function Locks() {
  const { data: me } = useSuspenseQuery(meQuery);
  const conduct = reach(me, "conduct.rate") !== undefined;
  const traits = reach(me, "traits.rate") !== undefined;
  const reportCards = reach(me, "report_card.view") !== undefined;
  const terms = useQuery(termsQuery);
  const years = useQuery(yearsQuery);
  const [picked, setPicked] = useState<number>();
  const today = new Date().toLocaleDateString("sv");
  // Today's term, else the last one started (the server orders terms by their first day).
  const started = terms.data?.filter((t) => t.starts_on <= today) ?? [];
  const term =
    terms.data?.find((t) => t.id === picked) ??
    started.find((t) => today <= t.ends_on) ??
    started.at(-1) ??
    terms.data?.[0];
  const classes = useQuery({ ...semesterLocksQuery(term?.id ?? 0), enabled: term !== undefined });
  const failed = [terms, years, classes].some((q) => q.isError);
  return (
    <section className="grid gap-6">
      <PageHead
        title={TITLE}
        lead="Khóa học kỳ của một lớp khi sổ điểm các môn của lớp đã được duyệt."
        art="gradebook"
      />
      {failed && (
        <p role="alert" className="text-destructive">
          Không tải được dữ liệu. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {term && (
        <div className="max-w-64">
          <Field id="term" label="Học kỳ">
            <NativeSelect
              id="term"
              value={term.id}
              onChange={(e) => setPicked(Number(e.target.value))}
            >
              {terms.data?.map((t) => (
                <option key={t.id} value={t.id}>
                  {[t.name, years.data?.find((y) => y.id === t.school_year)?.name]
                    .filter(Boolean)
                    .join(" · ")}
                </option>
              ))}
            </NativeSelect>
          </Field>
        </div>
      )}
      {!failed && (terms.isPending || (term && classes.isPending)) && (
        <p className="italic text-ink-3">Đang tải…</p>
      )}
      {terms.data?.length === 0 && <p className="italic text-ink-3">Chưa có học kỳ nào.</p>}
      {classes.data?.length === 0 && (
        <p className="italic text-ink-3">
          Chưa có lớp Trung học nào hay lớp Tiểu học nào trong năm học này.
        </p>
      )}
      {term && !!classes.data?.length && (
        <table className="w-full max-w-4xl text-sm">
          <thead>
            <tr className="border-b-[1.5px] border-foreground text-left">
              <th scope="col" className="py-2 pr-4">
                Lớp
              </th>
              <th scope="col" className="py-2 pr-4 max-sm:hidden">
                Sổ điểm
              </th>
              <th scope="col" className="py-2 pr-4 max-sm:hidden">
                Trạng thái
              </th>
              <th scope="col">
                <span className="sr-only">Thao tác</span>
              </th>
            </tr>
          </thead>
          {classes.data.map((entry) => (
            <ClassRows
              key={`${term.id}-${entry.school_class}`}
              term={term}
              entry={entry}
              conduct={conduct}
              traits={traits}
              reportCards={reportCards}
            />
          ))}
        </table>
      )}
    </section>
  );
}

const BLOCKING: SemesterSubject["state"][] = ["draft", "submitted", "not_opened"];

/** The lock was refused: these subjects are not approved. */
class Blocked extends Error {
  constructor(readonly subjects: SemesterSubject[]) {
    super("blocked");
  }
}

const ACTION_LABEL: Record<SemesterAction, string> = { lock: "Khóa", unlock: "Mở khóa" };

const ASK: Record<SemesterAction, { description: string; confirm: string }> = {
  lock: {
    description:
      "Sau khi khóa, không mở sổ điểm mới và không sửa được sổ điểm nào của lớp trong học kỳ này và các học kỳ trước của năm học. Muốn mở khóa, người được nhà trường giao quyền mở lại sổ điểm phải ghi lý do.",
    confirm: "Khóa học kỳ",
  },
  unlock: {
    description:
      "Sổ điểm của lớp trong học kỳ này lại mở mới và sửa được. Lý do mở khóa được lưu lại.",
    confirm: "Mở khóa",
  },
};

function CardsLink({ entry }: { entry: SemesterLock }) {
  return (
    <Link
      to="/classes/$classId/report-cards"
      params={{ classId: String(entry.school_class) }}
      aria-label={`Học bạ lớp ${entry.class_name}`}
      className="underline underline-offset-4"
    >
      Học bạ
    </Link>
  );
}

/** One class: its row, its subjects when opened, and the dialog of the step the server offers. */
function ClassRows({
  term,
  entry,
  conduct,
  traits,
  reportCards,
}: {
  term: Term;
  entry: SemesterLock;
  conduct: boolean; // the member may read the class's conduct sheet and results
  traits: boolean; // and, at Primary, its qualities and competencies, which its results also need
  reportCards: boolean; // and its report cards
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<SemesterAction | null>(null);
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);

  const step = useMutation({
    mutationFn: async (asked: SemesterAction) => {
      const body = { term: term.id, school_class: entry.school_class };
      const { data, response, error } =
        asked === "lock"
          ? await api.POST("/api/setup/semester-locks/lock/", { body })
          : await api.POST("/api/setup/semester-locks/unlock/", {
              body: { ...body, reason: reason.trim() },
            });
      if (data) return data;
      const subjects = (error as { subjects?: SemesterSubject[] } | undefined)?.subjects;
      if (response.status === 400 && subjects?.length) throw new Blocked(subjects);
      throw semesterFailure(response.status, error);
    },
    onSuccess: (data) => {
      queryClient.setQueryData(semesterLocksQuery(term.id).queryKey, (list) =>
        list?.map((c) => (c.school_class === data.school_class ? data : c)),
      );
      close();
    },
    // Done or not, the lists and the gradebooks are the server's word. A failure is said without
    // waiting for them.
    onSettled: (_, error) => {
      const read = queryClient.invalidateQueries({ queryKey: GRADEBOOK_KEY });
      return error ? undefined : read;
    },
  });

  function close() {
    step.reset();
    setAsking(null);
    setReason("");
    setMissing(false);
  }

  function send(asked: SemesterAction) {
    if (asked === "unlock" && !reason.trim()) {
      setMissing(true);
      field.current?.focus();
      return;
    }
    step.mutate(asked);
  }

  const counted = [
    ...entry.subjects.filter((s) => BLOCKING.includes(s.state)),
    ...entry.subjects.filter((s) => s.state === "approved"),
  ];
  const outside = entry.subjects.filter((s) => !counted.includes(s));
  const approved = counted.filter((s) => s.state === "approved").length;
  const locked = entry.locked ? entry.steps.at(-1) : undefined;
  const primary = entry.level_kind === "primary";
  const next = entry.can[0];
  const ask = asking ? ASK[asking] : undefined;
  const blocked = step.error instanceof Blocked ? step.error.subjects : undefined;
  const failure = blocked ? undefined : formMessage(step.error);
  const refused = missing ? "Cần ghi lý do mở khóa." : fieldError(step.error, "reason");
  const count = counted.length
    ? `${approved}/${counted.length} sổ đã duyệt`
    : "Chưa có môn nào cần duyệt";
  const state = (
    <>
      {entry.locked ? (
        <span className="font-semibold">Đã khóa</span>
      ) : entry.closed ? (
        <span className="font-semibold">Đã khóa theo học kỳ sau</span>
      ) : (
        "Chưa khóa"
      )}
      {locked && (
        <span className="text-ink-3">
          {" "}
          · {locked.by_name}, <span className="whitespace-nowrap">{stamp(locked.at)}</span>
        </span>
      )}
    </>
  );
  const fieldId = `unlock-reason-${entry.school_class}`;
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;

  return (
    <tbody className="border-b border-border">
      <tr>
        <th scope="row" className="py-2 pr-4 text-left font-normal">
          <Button
            ref={toggle}
            variant="ghost"
            className="font-semibold"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <Chevron aria-hidden="true" className="size-4 shrink-0" />
            Lớp {entry.class_name}
          </Button>
          {/* A Primary class rates qualities and competencies: no conduct sheet. */}
          {traits && primary && (
            <div className="flex flex-wrap gap-x-4 pl-6">
              <Link
                to="/classes/$classId/traits"
                params={{ classId: String(entry.school_class) }}
                // The lock warns about the end of the term.
                search={{ term: term.id, checkpoint: "end_term" }}
                aria-label={`Phẩm chất và năng lực lớp ${entry.class_name}`}
                className="underline underline-offset-4"
              >
                Phẩm chất và năng lực
              </Link>
              {conduct && (
                <Link
                  to="/classes/$classId/results"
                  params={{ classId: String(entry.school_class) }}
                  search={{ term: term.id }}
                  aria-label={`Kết quả lớp ${entry.class_name}`}
                  className="underline underline-offset-4"
                >
                  Kết quả
                </Link>
              )}
              {reportCards && <CardsLink entry={entry} />}
            </div>
          )}
          {conduct && !primary && (
            <div className="flex flex-wrap gap-x-4 pl-6">
              <Link
                to="/classes/$classId/conduct"
                params={{ classId: String(entry.school_class) }}
                search={{ term: term.id }}
                aria-label={`Rèn luyện lớp ${entry.class_name}`}
                className="underline underline-offset-4"
              >
                Rèn luyện
              </Link>
              <Link
                to="/classes/$classId/results"
                params={{ classId: String(entry.school_class) }}
                search={{ term: term.id }}
                aria-label={`Kết quả lớp ${entry.class_name}`}
                className="underline underline-offset-4"
              >
                Kết quả
              </Link>
              {reportCards && <CardsLink entry={entry} />}
            </div>
          )}
          {/* On a phone the two middle columns sit under the name, so the table reads as a list. */}
          <div className="grid gap-0.5 pl-6 sm:hidden">
            <p className="tabular-nums">{count}</p>
            <p>{state}</p>
          </div>
        </th>
        <td className="py-2 pr-4 tabular-nums max-sm:hidden">{count}</td>
        <td className="py-2 pr-4 max-sm:hidden">{state}</td>
        <td className="py-2 text-right align-middle max-sm:align-top">
          {next && (
            <Button
              ref={action}
              variant={next === "unlock" ? "destructive" : "secondary"}
              aria-label={`${ACTION_LABEL[next]} lớp ${entry.class_name}`}
              onClick={() => setAsking(next)}
            >
              {ACTION_LABEL[next]}
            </Button>
          )}
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={4} className="pb-4 pl-6">
            <div className="grid max-w-md gap-3">
              {entry.subjects.length === 0 && (
                <p className="italic text-ink-3">Lớp chưa có môn nào.</p>
              )}
              {counted.length > 0 && (
                <SubjectList label={`Các môn lớp ${entry.class_name}`} subjects={counted} />
              )}
              {outside.length > 0 && (
                <>
                  <p className="text-ink-3">
                    Các môn dưới đây không tính khi khóa: lớp không có giáo viên dạy môn, trường
                    chưa nhập số tiết, hoặc sổ mở ra mà chưa có điểm.
                  </p>
                  <SubjectList
                    label={`Môn không tính của lớp ${entry.class_name}`}
                    subjects={outside}
                  />
                </>
              )}
              {entry.steps.length > 0 && (
                <ol
                  aria-label={`Lịch sử khóa lớp ${entry.class_name}`}
                  className="grid gap-1 border-t border-border pt-3 text-sm"
                >
                  {entry.steps.map((s) => (
                    <li key={`${s.at}-${s.action}`}>
                      <span className="font-semibold">{ACTION_LABEL[s.action]}</span>
                      <span className="text-ink-3">
                        {" "}
                        · {s.by_name}, <span className="whitespace-nowrap">{stamp(s.at)}</span>
                      </span>
                      {s.reason && (
                        <span className="block wrap-anywhere text-destructive">{s.reason}</span>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </td>
        </tr>
      )}
      {/* A request in flight cannot be called back, so nothing offers to. */}
      <Dialog open={ask !== undefined} onOpenChange={(to) => !to && !step.isPending && close()}>
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
          showCloseButton={!step.isPending}
          // No trigger element for Radix to return to; after a lock the button may be gone.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (action.current ?? toggle.current)?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {asking && (
                <>
                  {ACTION_LABEL[asking]} <span className="whitespace-nowrap">{term.name}</span> của
                  lớp {entry.class_name}?
                </>
              )}
            </DialogTitle>
            <DialogDescription>{ask?.description}</DialogDescription>
          </DialogHeader>
          {asking === "unlock" && (
            <Field id={fieldId} label="Lý do mở khóa" error={refused}>
              <Input
                id={fieldId}
                ref={field}
                maxLength={500}
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value);
                  setMissing(false);
                }}
                {...(refused
                  ? { "aria-invalid": true, "aria-describedby": `${fieldId}-error` }
                  : {})}
              />
            </Field>
          )}
          {blocked && (
            <div role="alert" className="grid gap-1 text-sm text-destructive">
              <p className="font-semibold">Chưa khóa được. Các môn sau chưa được duyệt:</p>
              <ul className="list-disc pl-5">
                {blocked.map((s) => (
                  <li key={s.subject}>
                    {s.subject_name}: {SEMESTER_STATE[s.state]}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {asking === "lock" && entry.unrated > 0 && (
            <p className="text-sm font-semibold">
              Còn {entry.unrated} học sinh{" "}
              {primary
                ? "chưa được đánh giá đủ phẩm chất và năng lực cuối học kỳ."
                : "chưa xếp loại rèn luyện."}
            </p>
          )}
          <FormError message={failure} />
          <DialogFooter>
            <Button variant="secondary" disabled={step.isPending} onClick={close}>
              Hủy
            </Button>
            <Button
              variant={asking === "unlock" ? "destructive" : "default"}
              disabled={step.isPending}
              onClick={() => asking && send(asking)}
            >
              {ask?.confirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </tbody>
  );
}

function SubjectList({ label, subjects }: { label: string; subjects: SemesterSubject[] }) {
  return (
    <ul aria-label={label} className="grid divide-y divide-border">
      {subjects.map((s) => (
        <li
          key={s.subject}
          className="flex flex-wrap items-baseline justify-between gap-x-4 py-1.5"
        >
          {s.gradebook ? (
            <Link
              to="/gradebook/$gradebookId"
              params={{ gradebookId: String(s.gradebook) }}
              className="underline underline-offset-4"
            >
              {s.subject_name}
            </Link>
          ) : (
            <span>{s.subject_name}</span>
          )}
          <span className={BLOCKING.includes(s.state) ? "font-semibold" : "text-ink-3"}>
            {SEMESTER_STATE[s.state]}
          </span>
        </li>
      ))}
    </ul>
  );
}
