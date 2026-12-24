import {
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  ACTIVITIES_KEY,
  type Activity,
  activityQuery,
  type Registration,
  registrationsQuery,
} from "@/api/activities";
import { api } from "@/api/client";
import { meQuery } from "@/api/queries";
import { ActivityForm } from "@/components/activity-form";
import { AdjustPointsDialog } from "@/components/activity-points";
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
import { Textarea } from "@/components/ui/textarea";
import {
  ACTIVITY_STATES,
  activityFailure,
  audienceOf,
  countsOf,
  isLive,
  sessionText,
  removalFailure,
} from "@/lib/activities";
import { viDate } from "@/lib/attendance";
import { schoolClock } from "@/lib/timetable";

export const Route = createFileRoute("/_app/activities/$activityId")({ component: Screen });

function Screen() {
  const { activityId } = Route.useParams();
  const { data: activity, isPending, isError } = useQuery(activityQuery(Number(activityId)));
  return (
    <section className="grid gap-6">
      <p>
        <Link to="/activities" className="text-sm underline underline-offset-4">
          Hoạt động
        </Link>
      </p>
      {isPending && <p className="italic text-ink-3">Đang tải hoạt động…</p>}
      {isError && !activity && (
        <p role="alert" className="text-destructive">
          Không mở được hoạt động. Hoạt động có thể không tồn tại, hoặc bạn không có quyền xem; kiểm
          tra mạng rồi tải lại trang.
        </p>
      )}
      {activity && <Detail key={activity.id} activity={activity} />}
    </section>
  );
}

/** A step asked about first: the activity's own, or one student taken off it. */
type Step = { kind: "open" | "close" | "cancel" } | { kind: "remove"; row: Registration };

const CONFIRM: Record<Step["kind"], string> = {
  open: "Mở đăng ký",
  close: "Đóng đăng ký",
  cancel: "Hủy hoạt động",
  remove: "Rút tên",
};

function Detail({ activity }: { activity: Activity }) {
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQuery);
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState<Step>();
  const top = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement>(null);
  const { id, status, can_manage: canManage } = activity;

  const step = useMutation({
    mutationFn: async ({ asked, reason }: { asked: Step; reason: string }) => {
      const params = { path: { id } };
      if (asked.kind === "remove") {
        const { data, response, error } = await api.POST(
          "/api/setup/activities/{id}/registrations/{registration}/remove/",
          { params: { path: { id, registration: asked.row.id } }, body: { reason } },
        );
        if (!data) throw removalFailure(response.status, error);
        return void queryClient.setQueryData(registrationsQuery(id).queryKey, data);
      }
      const { data, response, error } =
        asked.kind === "cancel"
          ? await api.POST("/api/setup/activities/{id}/cancel/", { params, body: { reason } })
          : asked.kind === "open"
            ? await api.POST("/api/setup/activities/{id}/open/", { params })
            : await api.POST("/api/setup/activities/{id}/close/", { params });
      if (!data) throw activityFailure(response.status, error);
      queryClient.setQueryData(activityQuery(id).queryKey, data);
    },
    onSuccess: () => setAsking(undefined),
    // Done or not, the lists are the server's word; a failure is said without waiting for them.
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ACTIVITIES_KEY }),
  });
  const reading = useIsFetching({ queryKey: ACTIVITIES_KEY }) > 0;
  const busy = step.isPending || (step.isError && reading);

  /** The button pressed goes with the change: the focus goes to what replaced it. */
  function edit(to: boolean) {
    flushSync(() => setEditing(to));
    top.current?.focus();
  }
  function ask(asked: Step, button: HTMLElement) {
    step.reset();
    opener.current = button;
    setAsking(asked);
  }
  const button = (
    kind: "open" | "close" | "cancel",
    variant: "default" | "secondary" | "destructive",
  ) => (
    <Button variant={variant} onClick={(event) => ask({ kind }, event.currentTarget)}>
      {CONFIRM[kind]}
    </Button>
  );

  return (
    <>
      <PageHead
        title={<span className="wrap-anywhere">{activity.title}</span>}
        lead={`${ACTIVITY_STATES[status]} · ${audienceOf(activity)}`}
        art="today"
      >
        {canManage && status !== "cancelled" && !editing && (
          <div className="mt-3 flex flex-wrap gap-3">
            {status === "draft" && button("open", "default")}
            {status === "open" && button("close", "secondary")}
            <Button variant="secondary" onClick={() => edit(true)}>
              Sửa
            </Button>
            {button("cancel", "destructive")}
          </div>
        )}
      </PageHead>
      <div ref={top} tabIndex={-1} className="grid gap-6 outline-none">
        {editing ? (
          <ActivityForm
            me={me}
            activity={activity}
            onSaved={() => edit(false)}
            onCancel={() => edit(false)}
          />
        ) : (
          <>
            <About activity={activity} />
            {status !== "draft" && (
              <Participants
                activity={activity}
                onRemove={(row, from) => ask({ kind: "remove", row }, from)}
              />
            )}
          </>
        )}
      </div>
      {asking && (
        <StepDialog
          asked={asking}
          activity={activity}
          busy={busy}
          error={step.error}
          onSend={(reason) => step.mutate({ asked: asking, reason })}
          onClose={() => setAsking(undefined)}
          // The button may be gone after the step.
          onClosed={() => (opener.current?.isConnected ? opener.current : top.current)?.focus()}
        />
      )}
    </>
  );
}

/** Whether the session's day has come, by the School's day. */
const hasCome = (session: { on: string }) => session.on <= schoolClock(new Date()).day;

function About({ activity }: { activity: Activity }) {
  // Whoever sees every participant is whoever takes attendance: the API has no field of its own.
  const takes = !activity.own_class_only && activity.status !== "draft";
  const { points, sessions_needed: needed } = activity;
  const facts: [string, React.ReactNode][] = [
    ["Địa điểm", activity.place],
    ["Đăng ký đến hết ngày", viDate(activity.registers_until)],
    ["Số chỗ", activity.capacity ?? "Không giới hạn"],
    ["Người phụ trách", activity.lead_name],
    ["Ra ngoài khuôn viên trường", activity.off_grounds ? "Có" : "Không"],
    ["Phụ huynh đồng ý", activity.needs_consent ? "Cần" : "Không cần"],
    [
      "Điểm hoạt động",
      points
        ? `${points} điểm, khi có mặt ${needed ? `ít nhất ${needed} buổi` : "đủ các buổi"}`
        : "Không có",
    ],
  ];
  return (
    <div className="grid max-w-3xl gap-4">
      {activity.status === "cancelled" && (
        <p className="font-semibold wrap-anywhere">Lý do hủy: {activity.cancel_reason}</p>
      )}
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <dt className="text-sm text-ink-3">Các buổi</dt>
          <dd className="tabular-nums">
            {activity.sessions?.length ? (
              <ul>
                {activity.sessions.map((session) => (
                  <li key={session.id} className="flex flex-wrap gap-x-4 py-1">
                    {sessionText(session)}
                    {takes && hasCome(session) && (
                      <Link
                        to="/activities/$activityId/sessions/$sessionId"
                        params={{
                          activityId: String(activity.id),
                          sessionId: String(session.id),
                        }}
                        aria-label={`Điểm danh, ${sessionText(session)}`}
                        className="underline underline-offset-4"
                      >
                        Điểm danh
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              "Chưa có buổi nào"
            )}
          </dd>
        </div>
        {facts.map(
          ([name, value]) =>
            value && (
              <div key={name}>
                <dt className="text-sm text-ink-3">{name}</dt>
                <dd className="wrap-anywhere tabular-nums">{value}</dd>
              </div>
            ),
        )}
        {activity.description && (
          <div className="sm:col-span-2">
            <dt className="text-sm text-ink-3">Mô tả</dt>
            <dd className="whitespace-pre-wrap wrap-anywhere">{activity.description}</dd>
          </div>
        )}
        {activity.needs_consent && (
          <div className="sm:col-span-2">
            <dt className="text-sm text-ink-3">Nội dung phụ huynh đồng ý</dt>
            <dd className="whitespace-pre-wrap wrap-anywhere">
              {activity.consent_text || "Chưa có nội dung"}
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
}

const here = (status: Registration["status"]) => (r: Registration) =>
  r.status === status && !r.left;
const GROUPS: [name: string, has: (r: Registration) => boolean][] = [
  ["Tham gia", here("accepted")],
  ["Đang chờ", here("waiting")],
  ["Chờ phụ huynh đồng ý", here("awaiting_consent")],
  // The queue withdraws who left: that is not the family's doing.
  ["Đã rời lớp", (r) => r.left && r.status !== "removed"],
  ["Đã rút đăng ký", (r) => r.status === "withdrawn" && !r.left],
  ["Nhà trường đã rút tên", (r) => r.status === "removed"],
];

function Participants({
  activity,
  onRemove,
}: {
  activity: Activity;
  onRemove: (row: Registration, button: HTMLElement) => void;
}) {
  const rows = useQuery(registrationsQuery(activity.id));
  const removes = activity.can_manage && activity.status !== "cancelled";
  // Points come with a session attended; a cancelled activity keeps those it gave.
  const adjusts = activity.can_manage && !!activity.sessions?.some(hasCome);
  const [adjusting, setAdjusting] = useState<Registration>();
  const [saved, setSaved] = useState<string>();
  const adjuster = useRef<HTMLElement>(null);
  return (
    <section aria-labelledby="participants" className="grid max-w-3xl gap-3">
      <h2 id="participants" className="font-serif text-2xl font-bold">
        Học sinh đăng ký
      </h2>
      <p className="tabular-nums">{countsOf(activity)}</p>
      <p role="status" className="empty:sr-only">
        {saved}
      </p>
      {rows.isPending && <p className="italic text-ink-3">Đang tải…</p>}
      {rows.isError && (
        <p role="alert" className="text-destructive">
          Không tải được danh sách. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {rows.data && activity.own_class_only && (
        <p className="text-sm text-ink-3">
          Bạn chỉ xem được học sinh lớp mình chủ nhiệm; số ở trên là của cả hoạt động.
        </p>
      )}
      {rows.data?.length === 0 && <p className="italic text-ink-3">Chưa có học sinh nào.</p>}
      {GROUPS.map(([name, has], i) => {
        const found = rows.data?.filter(has) ?? [];
        if (found.length === 0) return null;
        return (
          <div key={name}>
            <h3 id={`group-${i}`} className="font-semibold">
              {name} ({found.length})
            </h3>
            <ul aria-labelledby={`group-${i}`} className="divide-y divide-border">
              {found.map((row) => (
                <li
                  key={row.id}
                  className="flex min-h-11 items-center justify-between gap-x-4 py-1"
                >
                  <span className="min-w-0 wrap-anywhere">
                    {row.student_name}
                    {row.class_name && <span className="text-ink-3"> · {row.class_name}</span>}
                    {row.consent === "withdrawn" && isLive(row) && (
                      <span className="block text-sm">Phụ huynh đã rút lại đồng ý</span>
                    )}
                  </span>
                  <span className="flex shrink-0 gap-x-3 empty:hidden">
                    {adjusts && row.status === "accepted" && !row.left && (
                      <Button
                        variant="quiet"
                        aria-haspopup="dialog"
                        aria-label={`Sửa điểm ${row.student_name}`}
                        onClick={(event) => {
                          adjuster.current = event.currentTarget;
                          setSaved(undefined);
                          setAdjusting(row);
                        }}
                      >
                        Sửa điểm
                      </Button>
                    )}
                    {removes && isLive(row) && !row.left && (
                      <Button
                        variant="quiet"
                        aria-label={`Rút tên ${row.student_name}`}
                        onClick={(event) => onRemove(row, event.currentTarget)}
                      >
                        Rút tên
                      </Button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {adjusting && (
        <AdjustPointsDialog
          activity={activity}
          row={adjusting}
          onSaved={(points) => {
            setSaved(`Đã lưu: ${adjusting.student_name} có ${points} điểm của hoạt động này.`);
            setAdjusting(undefined);
          }}
          onClose={() => setAdjusting(undefined)}
          onClosed={() => adjuster.current?.focus()}
        />
      )}
    </section>
  );
}

const FAMILIES_READ = "Học sinh và phụ huynh đọc được lý do.";

function about(
  asked: Step,
  { status, title, capacity, sessions }: Activity,
): [title: string, description: string] {
  switch (asked.kind) {
    case "open":
      return [
        `Mở đăng ký “${title}”?`,
        "Học sinh và phụ huynh sẽ thấy và đăng ký được. Mở rồi thì không đổi được hoạt động dành cho ai, điểm hoạt động và nội dung phụ huynh đồng ý.",
      ];
    case "close":
      return [
        `Đóng đăng ký “${title}”?`,
        "Không ai đăng ký thêm được nữa và không mở lại được. Học sinh đã có chỗ vẫn giữ chỗ.",
      ];
    case "cancel":
      return [
        `Hủy “${title}”?`,
        status === "draft"
          ? "Bản nháp này sẽ không mở đăng ký được nữa."
          : `Hoạt động sẽ không diễn ra và không mở lại được. ${FAMILIES_READ}`,
      ];
    case "remove": {
      const placed = asked.row.status === "accepted";
      return [
        `Rút tên ${asked.row.student_name}?`,
        [
          placed &&
            sessions?.some(hasCome) &&
            "Điểm danh và điểm hoạt động của học sinh ở hoạt động này sẽ không còn được tính.",
          placed && capacity != null && "Chỗ này dành cho học sinh tiếp theo trong hàng chờ.",
          "Học sinh không tự đăng ký lại được.",
          FAMILIES_READ,
        ]
          .filter(Boolean)
          .join(" "),
      ];
    }
  }
}

function StepDialog({
  asked,
  activity,
  busy,
  error,
  onSend,
  onClose,
  onClosed,
}: {
  asked: Step;
  activity: Activity;
  busy: boolean;
  error: Error | null;
  onSend: (reason: string) => void;
  onClose: () => void;
  onClosed: () => void;
}) {
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const needsReason = asked.kind === "cancel" || asked.kind === "remove";
  const refused = missing ? "Cần ghi lý do." : fieldError(error, "reason");
  const [title, description] = about(asked, activity);

  function send() {
    if (needsReason && !reason.trim()) {
      setMissing(true);
      field.current?.focus();
    } else onSend(reason.trim());
  }

  return (
    // A request in flight cannot be called back, so nothing offers to.
    <Dialog open onOpenChange={(to) => !to && !busy && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={!busy}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {needsReason && (
          <Field id="reason" label="Lý do" error={refused}>
            <Textarea
              id="reason"
              ref={field}
              maxLength={500}
              rows={3}
              value={reason}
              readOnly={busy} // keeps the focus, unlike disabled
              onChange={(event) => {
                setReason(event.target.value);
                setMissing(false);
              }}
              {...(refused ? { "aria-invalid": true, "aria-describedby": "reason-error" } : {})}
            />
          </Field>
        )}
        <FormError message={formMessage(error)} />
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Quay lại
          </Button>
          <Button variant={needsReason ? "destructive" : "default"} disabled={busy} onClick={send}>
            {CONFIRM[asked.kind]}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
