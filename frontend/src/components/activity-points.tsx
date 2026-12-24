import {
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import {
  type Activity,
  type ActivityPoints,
  participantPointsQuery,
  type Registration,
} from "@/api/activities";
import { api } from "@/api/client";
import { meQuery } from "@/api/queries";
import { Field, FormError, formMessage } from "@/components/auth-page";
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
import { Textarea } from "@/components/ui/textarea";
import { PointsChanged, pointsFailure } from "@/lib/activities";
import { reach } from "@/lib/capabilities";

/** "Hoạt động: 3, 12 điểm" of one student in a term, which opens to the list. For reading alone. */
export function StudentActivities({
  name,
  points,
  activities,
}: {
  name: string;
  points: number;
  activities: ActivityPoints[];
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (activities.length === 0) return <p className="text-ink-3">Hoạt động: chưa có</p>;
  return (
    <div>
      <Button
        type="button" // in the form of the sheet
        variant="quiet"
        className="-ml-1 font-normal tabular-nums"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        Hoạt động: {activities.length}, {points} điểm
      </Button>
      {open && (
        <ul id={id} aria-label={`Hoạt động của ${name}`} className="grid gap-1 py-1">
          {activities.map((a) => (
            <li key={a.id} className="wrap-anywhere tabular-nums">
              {a.title}: có mặt {a.sessions_present} buổi, {a.points} điểm
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const MOST = 10; // points at a time, as the API allows
const upTo = (most: number) => Array.from({ length: Math.min(most, MOST) }, (_, i) => i + 1);

/** Adds to a participant's points of an activity, or takes from them. What is sent is over the
 * points the dialog opened with (`had`), so an answer that was lost, or a colleague's change, is
 * never followed by the same change again: the server refuses it. */
export function AdjustPointsDialog({
  activity,
  row,
  onSaved,
  onClose,
  onClosed,
}: {
  activity: Activity;
  row: Registration;
  onSaved: (points: number) => void;
  onClose: () => void;
  onClosed: () => void;
}) {
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQuery);
  const query = participantPointsQuery(activity, row, !!reach(me, "school.configure"));
  const { data: now, isError } = useQuery(query);
  const [had, setHad] = useState<ActivityPoints | null>();
  if (had === undefined && now !== undefined) setHad(now);
  const [points, setPoints] = useState("");
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState<"points" | "reason">();
  const pointsField = useRef<HTMLSelectElement>(null);
  const reasonField = useRef<HTMLTextAreaElement>(null);

  const save = useMutation({
    mutationFn: async (body: { points: number; reason: string; expected: number }) => {
      const { data, response, error } = await api.POST("/api/setup/activities/{id}/adjustments/", {
        params: { path: { id: activity.id } },
        body: { student: row.student, ...body },
      });
      if (!data) throw pointsFailure(response.status, error);
      return data;
    },
    onSuccess: (data) => onSaved(data.points),
    // Said at once, without waiting for the read.
    onError: () => void queryClient.invalidateQueries({ queryKey: query.queryKey }),
  });
  // Until the points are read again nobody knows what a failed save did. A paused read (offline)
  // does not hold.
  const reading = useIsFetching({ queryKey: query.queryKey, exact: true }) > 0;
  const busy = save.isPending || (save.isError && reading);
  const changed =
    save.error instanceof PointsChanged ||
    (!!had && now !== undefined && now?.points !== had.points);

  function send() {
    // `isMutating`: two presses may come before the first is drawn.
    if (!had || busy || queryClient.isMutating()) return;
    if (!points || !reason.trim()) {
      setMissing(points ? "reason" : "points");
      (points ? reasonField : pointsField).current?.focus();
      return;
    }
    save.mutate({ points: Number(points), reason: reason.trim(), expected: had.points });
  }

  const invalid = (name: "points" | "reason") =>
    missing === name ? { "aria-invalid": true, "aria-describedby": `${name}-error` } : {};
  let failure = formMessage(save.error);
  if (changed && !save.isPending)
    failure = `Điểm vừa thay đổi${now && now.points !== had?.points ? `: hiện có ${now.points} điểm` : ""}. Có thể do người khác, hoặc do lần lưu vừa rồi của bạn. Đóng lại, xem điểm mới rồi sửa tiếp nếu cần.`;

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
          <DialogTitle className="wrap-anywhere">Sửa điểm của {row.student_name}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            Điểm của hoạt động “{activity.title}”. Lý do được lưu lại.
          </DialogDescription>
        </DialogHeader>
        {isError && had === undefined && (
          <p role="alert" className="text-destructive">
            Không đọc được điểm đang có nên chưa sửa được. Kiểm tra mạng rồi mở lại. Với lớp tiểu
            học hoặc mầm non, nhờ ban giám hiệu sửa.
          </p>
        )}
        {!isError && had === undefined && <p className="italic text-ink-3">Đang tải điểm…</p>}
        {had === null && (
          <p>
            Chưa có điểm để sửa: học sinh chưa có mặt ở buổi nào, hoặc buổi cuối của hoạt động không
            nằm trong học kỳ nào của lớp.
          </p>
        )}
        {had && (
          <>
            <p className="font-semibold tabular-nums">
              Đang có {had.points} điểm, có mặt {had.sessions_present} buổi.
            </p>
            <Field
              id="points"
              label="Cộng hoặc trừ"
              error={missing === "points" ? "Cần chọn số điểm." : undefined}
            >
              <NativeSelect
                id="points"
                ref={pointsField}
                value={points}
                disabled={busy}
                onChange={(event) => {
                  setPoints(event.target.value);
                  setMissing(undefined);
                }}
                {...invalid("points")}
              >
                <option value="">Chọn số điểm</option>
                {upTo(MOST).map((n) => (
                  <option key={n} value={n}>
                    Cộng {n} điểm
                  </option>
                ))}
                {upTo(had.points).map((n) => (
                  <option key={-n} value={-n}>
                    Trừ {n} điểm
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field
              id="reason"
              label="Lý do"
              error={missing === "reason" ? "Cần ghi lý do." : undefined}
            >
              <Textarea
                id="reason"
                ref={reasonField}
                maxLength={500}
                rows={3}
                value={reason}
                readOnly={busy} // keeps the focus, unlike disabled
                onChange={(event) => {
                  setReason(event.target.value);
                  setMissing(undefined);
                }}
                {...invalid("reason")}
              />
            </Field>
          </>
        )}
        <FormError message={failure} />
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Đóng
          </Button>
          {had && (
            <Button disabled={busy || changed} onClick={send}>
              Lưu điểm
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
