import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { api } from "@/api/client";
import { meQuery } from "@/api/queries";
import {
  buildCountsQuery,
  type CardDetail,
  type ClassCards,
  classCardsQuery,
  type NotMade,
  type ReportCard,
  reportCardQuery,
  type StudentName,
  toSignQuery,
} from "@/api/report-cards";
import { Field, FormError, fieldError, formMessage } from "@/components/auth-page";
import { PageHead } from "@/components/page-head";
import { ReportCardContent } from "@/components/report-card-content";
import { CardFiles, ClassFiles, type FileRights } from "@/components/report-card-files";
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
import { reach } from "@/lib/capabilities";
import { labelOf } from "@/lib/conduct";
import { stamp } from "@/lib/grades";
import {
  CARD_EVENT,
  CARD_STATUS,
  cardFailure,
  NO_PROVIDER,
  notMadeWhy,
  sameState,
  STEP_NAME,
  STEPS,
  signsCards,
} from "@/lib/report-cards";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/classes/$classId/report-cards")({ component: Screen });

function Screen() {
  const classId = Number(Route.useParams().classId);
  const { data: me } = useSuspenseQuery(meQuery);
  const list = useQuery(classCardsQuery(classId));
  const toSign = useQuery({ ...toSignQuery, enabled: signsCards(me) });
  const mine = toSign.data?.some((group) => group.school_class === classId);
  const live = list.data?.cards.filter((card) => card.status !== "revoked") ?? [];
  // As far as the build's own reads say; this one never asks.
  const counts = useQuery({ ...buildCountsQuery(classId), enabled: false });
  const files = {
    canBuild: reach(me, "report_card.build") !== undefined,
    canXml: !!list.data?.can.includes("download_xml"),
    built: counts.data?.built,
  };

  return (
    <section className="grid gap-6">
      <PageHead
        title={`Học bạ${list.data ? ` lớp ${list.data.class_name}` : ""}`}
        lead="Học bạ số của từng học sinh trong năm học và các chữ ký."
        art="gradebook"
      />
      {list.isError && (
        <p role="alert" className="text-destructive">
          Không tải được học bạ của lớp. Kiểm tra mạng rồi tải lại trang; nếu vẫn lỗi, bạn có thể
          không có quyền xem lớp này.
        </p>
      )}
      {list.isPending && <p className="italic text-ink-3">Đang tải…</p>}
      {toSign.data === null && <p className="font-semibold">{NO_PROVIDER}</p>}
      <p className="flex flex-wrap gap-x-6 gap-y-2">
        <Link
          to="/classes/$classId/results"
          params={{ classId: String(classId) }}
          className="underline underline-offset-4"
        >
          Kết quả lớp
        </Link>
        {mine && (
          <Link to="/sign" className="font-semibold underline underline-offset-4">
            Ký học bạ
          </Link>
        )}
      </p>
      {list.data && (
        <div key={classId} className="grid max-w-5xl gap-6">
          {list.data.can.includes("revoke") && (
            <Make
              classId={classId}
              list={list.data}
              canLock={reach(me, "semester.lock") !== undefined}
            />
          )}
          {live.length > 0 && <Chain cards={live} />}
          {live.some((card) => card.status === "issued") && (
            <ClassFiles classId={classId} {...files} />
          )}
          {list.data.cards.length === 0 ? (
            <p className="italic text-ink-3">Lớp chưa có học bạ nào.</p>
          ) : (
            <ul
              aria-label="Học bạ của học sinh"
              className="grid divide-y divide-border border-y border-border"
            >
              {list.data.cards.map((card) => (
                <Row
                  key={card.id}
                  classId={classId}
                  card={card}
                  canRevoke={list.data.can.includes("revoke")}
                  files={files}
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

/** The four signature steps with what is signed, over the cards not revoked. */
function Chain({ cards }: { cards: ReportCard[] }) {
  const subjects = new Map<number, { name: string; signed: boolean }>();
  for (const card of cards)
    for (const { subject, subject_name: name, signed } of card.subjects)
      subjects.set(subject, { name, signed: signed && (subjects.get(subject)?.signed ?? true) });
  const open = [...subjects.values()].filter((s) => !s.signed).map((s) => s.name);
  const stepsDone = (card: ReportCard) => {
    const at = STEPS.findIndex((s) => s.status === card.status);
    return at === -1 ? STEPS.length : at; // past them all: issued
  };
  const current = Math.min(...cards.map(stepsDone));

  return (
    <ol aria-label="Các bước ký" className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
      {STEPS.map(({ step, label }, i) => (
        <li
          key={step}
          aria-current={i === current ? "step" : undefined}
          className={cn(
            "grid content-start gap-0.5 border-t-[1.5px] pt-2",
            i === current ? "border-foreground" : "border-border",
          )}
        >
          <p className="font-semibold">
            {i + 1}. {label}
          </p>
          <p className="tabular-nums">
            {step === "subject"
              ? `${subjects.size - open.length}/${subjects.size} môn đã ký`
              : `${cards.filter((c) => stepsDone(c) > i).length}/${cards.length} học bạ đã ký`}
          </p>
          {step === "subject" && open.length > 0 && open.length < subjects.size && (
            <p className="text-ink-3">Chưa ký: {open.join(", ")}</p>
          )}
          {i === current && <p className="italic text-ink-3">Đang chờ bước này</p>}
        </li>
      ))}
    </ol>
  );
}

/** Making the class's cards, or why it cannot be done yet; then who has none, and why. */
function Make({ classId, list, canLock }: { classId: number; list: ClassCards; canLock: boolean }) {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  // Who got no card, and a Primary class's students whose award nobody has decided: no card of the
  // class is made until the board says to go on. Kept here, as a second request forgets the first
  // answer.
  const [notMade, setNotMade] = useState<NotMade[]>([]);
  const [undecided, setUndecided] = useState<StudentName[]>([]);
  const button = useRef<HTMLButtonElement>(null);
  const question = useRef<HTMLParagraphElement>(null);
  const asked = undecided.length > 0;
  // The question takes the focus, again for a new list: a repeated Enter must not answer it unread.
  useEffect(() => {
    if (undecided.length > 0) question.current?.focus();
  }, [undecided]);

  const make = useMutation({
    mutationFn: async () => {
      const before = new Set(list.cards.map((card) => card.id));
      const { data, response, error } = await api.POST("/api/setup/report-cards/make/", {
        body: {
          school_class: classId,
          ...(asked && { awards_checked: undecided.map((student) => student.id) }),
        },
      });
      if (!data) throw cardFailure(response.status, error);
      const {
        not_made,
        undecided_awards = [],
        ...cards
      } = { undecided_awards: undefined, ...data };
      // The answer does not say which cards this call made: others' are new here too.
      const made = cards.cards.some((card) => !before.has(card.id));
      return { cards, not_made, undecided: undecided_awards, made };
    },
    onSuccess: ({ cards, not_made, undecided }) => {
      queryClient.setQueryData(classCardsQuery(classId).queryKey, cards);
      setNotMade(not_made);
      setUndecided(undecided);
      if (undecided.length === 0) setAsking(false);
    },
    // Not awaited: a failure is said at once.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["report-cards"] });
    },
  });

  function close() {
    make.reset();
    setAsking(false);
  }

  return (
    <div className="grid justify-items-start gap-3">
      {list.can.includes("make") ? (
        <Button
          ref={button}
          onClick={() => {
            make.reset();
            setNotMade([]);
            setUndecided([]);
            setAsking(true);
          }}
        >
          Lập học bạ
        </Button>
      ) : list.locked ? (
        <p className="italic text-ink-3">
          Học kỳ cuối đã khóa. Lập được học bạ từ ngày cuối của học kỳ đó.
        </p>
      ) : (
        <p className="italic text-ink-3">
          Khóa học kỳ cuối của năm học cho lớp này rồi mới lập được học bạ.{" "}
          {canLock && (
            <Link to="/semester-locks" className="underline underline-offset-4">
              Khóa học kỳ
            </Link>
          )}
        </p>
      )}
      <p role="status" className="font-semibold empty:sr-only">
        {make.data &&
          !make.data.undecided.length &&
          (make.data.made ? "Đã lập học bạ." : "Không có học bạ nào được lập thêm.")}
      </p>
      <NotMadeList students={notMade} />
      {/* A request in flight cannot be called back, so nothing offers to. */}
      <Dialog
        open={asking}
        onOpenChange={(to) => {
          if (!to && !make.isPending) close();
        }}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
          showCloseButton={!make.isPending}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            button.current?.focus();
          }}
        >
          {asked ? (
            <>
              <DialogHeader>
                <DialogTitle>
                  {undecided.length} học sinh Hoàn thành tốt chưa được xét danh hiệu Tiêu biểu
                </DialogTitle>
                <DialogDescription ref={question} tabIndex={-1}>
                  Chưa lập học bạ nào. Giáo viên chủ nhiệm đề nghị danh hiệu ở kết quả lớp. Lập rồi
                  thì muốn đề nghị phải thu hồi học bạ.
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-3 text-sm">
                <ul aria-label="Chưa xét danh hiệu" className="list-disc pl-5 wrap-anywhere">
                  {undecided.map((student) => (
                    <li key={student.id}>{student.name}</li>
                  ))}
                </ul>
                <Link
                  to="/classes/$classId/results"
                  params={{ classId: String(classId) }}
                  className="w-fit underline underline-offset-4"
                >
                  Xem kết quả lớp
                </Link>
                <NotMadeList students={notMade} />
              </div>
            </>
          ) : (
            <DialogHeader>
              <DialogTitle>Lập học bạ lớp {list.class_name}?</DialogTitle>
              <DialogDescription>
                Mỗi học sinh đã đủ kết quả cả năm và chưa có học bạ được lập một học bạ. Khi học bạ
                còn hiệu lực, học kỳ của lớp không mở khóa được và các buổi nghỉ của học sinh không
                đổi được. Muốn sửa phải thu hồi học bạ, sửa, rồi lập lại.
              </DialogDescription>
            </DialogHeader>
          )}
          <FormError message={formMessage(make.error)} />
          <DialogFooter>
            <Button variant="secondary" disabled={make.isPending} onClick={close}>
              Hủy
            </Button>
            <Button disabled={make.isPending} onClick={() => make.mutate()}>
              {asked ? "Vẫn lập học bạ" : "Lập học bạ"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Who got no card, and why. */
function NotMadeList({ students }: { students: NotMade[] }) {
  const id = useId();
  if (students.length === 0) return null;
  return (
    <div className="grid gap-1 text-sm">
      <p id={id} className="font-semibold">
        Chưa lập được học bạ
      </p>
      <ul aria-labelledby={id} className="grid gap-0.5">
        {students.map((student) => (
          <li key={student.id} className="wrap-anywhere">
            {student.name}: <span className="text-ink-3">{notMadeWhy(student)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One card: its state, and on opening the name, what it says. */
function Row({
  classId,
  card,
  canRevoke,
  files,
}: {
  classId: number;
  card: ReportCard;
  canRevoke: boolean;
  files: FileRights;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const flip = () => {
    // A copy kept elsewhere (/sign keeps what it read) that the row has left behind is dropped.
    const { queryKey } = reportCardQuery(card.id);
    const kept = queryClient.getQueryData(queryKey);
    if (!open && kept && !sameState(card, kept)) queryClient.removeQueries({ queryKey });
    setOpen(!open);
  };
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <li className="grid gap-3 py-3">
      <div className="grid gap-x-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-baseline">
        <h2 className="font-sans font-semibold">
          <Button
            ref={toggle}
            variant="ghost"
            className="h-auto max-w-full justify-start px-0 py-0 text-left font-semibold whitespace-normal has-[>svg]:px-0"
            aria-expanded={open}
            onClick={flip}
          >
            <Chevron aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 wrap-anywhere">{card.student_name}</span>
          </Button>
        </h2>
        <div className="pl-6 text-sm sm:text-right">
          <p className={cn(card.status === "revoked" ? "text-destructive" : "text-foreground")}>
            {labelOf(CARD_STATUS, card.status)}
            {card.status === "signing_subjects" && (
              <span className="tabular-nums text-ink-3">
                {" "}
                · {card.subjects.filter((s) => s.signed).length}/{card.subjects.length} môn đã ký
              </span>
            )}
          </p>
          {card.replaces !== null && <p className="italic text-ink-3">Thay học bạ đã thu hồi</p>}
        </div>
      </div>
      {card.status === "issued" && <CardFiles card={card} {...files} />}
      {open && (
        <Opened
          classId={classId}
          card={card}
          canRevoke={canRevoke}
          returnFocus={() => toggle.current?.focus()}
        />
      )}
    </li>
  );
}

function Opened({
  classId,
  card,
  canRevoke,
  returnFocus,
}: {
  classId: number;
  card: ReportCard;
  canRevoke: boolean;
  returnFocus: () => void;
}) {
  const queryClient = useQueryClient();
  const detail = useQuery(reportCardQuery(card.id));
  // The card is not read again by itself, each read being in its log; the list is, in case the
  // card is the newer of the two.
  const changed = !!detail.data && !detail.isFetching && !sameState(card, detail.data);
  useEffect(() => {
    if (changed) queryClient.invalidateQueries({ queryKey: classCardsQuery(classId).queryKey });
  }, [changed, classId, queryClient]);
  return (
    <div className="grid gap-5 pl-6">
      <p role="status" className="font-semibold empty:sr-only">
        {changed && "Học bạ có thay đổi, mở lại để xem."}
      </p>
      {detail.isPending && <p className="italic text-ink-3">Đang mở học bạ…</p>}
      {detail.isError && (
        <p role="alert" className="text-destructive">
          Không mở được học bạ này. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {detail.data && (
        <>
          <ReportCardContent card={detail.data} />
          <Signatures card={detail.data} />
          {detail.data.events && <History events={detail.data.events} />}
        </>
      )}
      {/* Stays for a revoked card: its dialog may be saying that another person revoked it. */}
      {detail.data && canRevoke && (
        <Revoke classId={classId} card={card} returnFocus={returnFocus} />
      )}
    </div>
  );
}

function Signatures({ card }: { card: CardDetail }) {
  const id = `signatures-${card.id}`;
  return (
    <div className="grid gap-1 text-sm">
      <p id={id} className="font-semibold text-ink-3">
        Chữ ký
      </p>
      {card.signatures.length === 0 ? (
        <p className="italic text-ink-3">Chưa có chữ ký nào.</p>
      ) : (
        <ul aria-labelledby={id} className="grid gap-0.5">
          {card.signatures.map((s) => (
            <li key={`${s.step}-${s.subject}`}>
              <span className="font-semibold">
                {[labelOf(STEP_NAME, s.step), s.subject_name].filter(Boolean).join(", ")}
              </span>
              <span className="text-ink-3">
                {" "}
                · {s.signer_name}, <span className="whitespace-nowrap">{stamp(s.signed_at)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The card's log, folded: every read is a line of it. */
function History({ events }: { events: NonNullable<CardDetail["events"]> }) {
  return (
    <details className="group text-sm">
      <summary className="flex w-fit cursor-pointer items-center gap-1 rounded-md font-semibold text-ink-3 underline underline-offset-4">
        Lịch sử ({events.length})
        <ChevronDownIcon aria-hidden="true" className="size-4 group-open:rotate-180" />
      </summary>
      <ol aria-label="Lịch sử" className="grid gap-0.5 pt-2">
        {events.map((event) => {
          const said = [event.reason, event.purpose, event.recipient].filter(Boolean);
          return (
            <li key={event.id}>
              <span className="font-semibold">{labelOf(CARD_EVENT, event.kind)}</span>
              <span className="text-ink-3">
                {" "}
                · {event.by_name}, <span className="whitespace-nowrap">{stamp(event.at)}</span>
              </span>
              {said.length > 0 && <span className="block wrap-anywhere">{said.join(" · ")}</span>}
            </li>
          );
        })}
      </ol>
    </details>
  );
}

function Revoke({
  classId,
  card,
  returnFocus,
}: {
  classId: number;
  card: ReportCard;
  returnFocus: () => void;
}) {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  const revoke = useMutation({
    mutationFn: async () => {
      const { data, response, error } = await api.POST("/api/setup/report-cards/{id}/revoke/", {
        params: { path: { id: card.id } },
        body: { reason: reason.trim() },
      });
      if (!data) {
        // Revoked by another person meanwhile: the history read here is short of that.
        if (error?.status?.includes("wrong_state"))
          queryClient.invalidateQueries({ queryKey: reportCardQuery(card.id).queryKey });
        throw cardFailure(response.status, error);
      }
      return data;
    },
    onSuccess: async (data) => {
      close();
      // The dialog's focus goes back before this button leaves with the card's old state.
      returnFocus();
      queryClient.setQueryData(classCardsQuery(classId).queryKey, (list) =>
        list ? { ...list, cards: list.cards.map((c) => (c.id === data.id ? data : c)) } : list,
      );
      await queryClient.invalidateQueries({ queryKey: reportCardQuery(card.id).queryKey });
    },
    // Not awaited: a failure is said at once.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["report-cards"] });
    },
  });

  function close() {
    revoke.reset();
    setAsking(false);
    setReason("");
    setMissing(false);
  }

  const live = card.status !== "revoked";
  const id = `revoke-reason-${card.id}`;
  const refused = missing ? "Cần ghi lý do thu hồi." : fieldError(revoke.error, "reason");
  return (
    <>
      {live && (
        <Button
          variant="destructive"
          className="justify-self-start"
          aria-label={`Thu hồi học bạ của ${card.student_name}`}
          onClick={() => setAsking(true)}
        >
          Thu hồi
        </Button>
      )}
      <Dialog open={asking} onOpenChange={(to) => !to && !revoke.isPending && close()}>
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
          showCloseButton={!revoke.isPending}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            returnFocus();
          }}
        >
          <DialogHeader>
            <DialogTitle>Thu hồi học bạ của {card.student_name}?</DialogTitle>
            <DialogDescription>
              Học bạ đã thu hồi vẫn xem được nhưng không dùng nữa và không khôi phục được. Lần lập
              học bạ sau sẽ lập học bạ mới cho học sinh này, và phải ký lại từ đầu.
            </DialogDescription>
          </DialogHeader>
          <Field id={id} label="Lý do thu hồi" error={refused}>
            <Input
              id={id}
              ref={field}
              maxLength={500}
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
                setMissing(false);
              }}
              {...(refused ? { "aria-invalid": true, "aria-describedby": `${id}-error` } : {})}
            />
          </Field>
          <FormError message={formMessage(revoke.error)} />
          <DialogFooter>
            <Button variant="secondary" disabled={revoke.isPending} onClick={close}>
              Hủy
            </Button>
            <Button
              variant="destructive"
              disabled={revoke.isPending || !live}
              onClick={() => {
                if (reason.trim()) return revoke.mutate();
                setMissing(true);
                field.current?.focus();
              }}
            >
              Thu hồi
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
