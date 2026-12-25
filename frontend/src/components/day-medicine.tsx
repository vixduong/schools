import { useIsFetching, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import {
  type DayMedicine,
  type DaySheet,
  dayMedicineQuery,
  dayQuery,
  type MedicineGiven,
} from "@/api/preschool";
import {
  Field,
  FormError,
  fieldError,
  formMessage,
  invalidProps,
  useFocusRefused,
} from "@/components/auth-page";
import { HealthMarks, HealthMarksReadAgain } from "@/components/health-marks";
import { LevelRadios } from "@/components/rating-sheet";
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
import { viDate } from "@/lib/attendance";
import { useUnkeptText } from "@/lib/drafts";
import { endedText, givenFailure, givenText, momentOn } from "@/lib/medicine";
import { FormFailure } from "@/lib/messages";
import { hhmm, schoolClock } from "@/lib/timetable";
import { useFocusBack } from "@/lib/use-focus-back";

/** What a giving replaces: `mending` is put right, or with `again` it said that nothing was given,
 * and now the medicine was. */
type Recording = { mending?: MedicineGiven; again?: boolean };

/** Recorded by mistake and put right, a medicine is still to be given. */
const isGiven = ({ given }: DayMedicine) => given.some((giving) => giving.was_given);

const rowOf = (asked: DayMedicine) => `medicine-${asked.id}`;

/** What Guardians ask to be given to the class's children on the day, and what was given.
 * `editable`: the member may record a giving, and the day is open. */
export function DayMedicineList({
  sheet,
  today,
  editable,
}: {
  sheet: DaySheet;
  today: string;
  editable: boolean;
}) {
  const { school_class: classId, on } = sheet;
  const queryClient = useQueryClient();
  const { queryKey } = dayMedicineQuery(classId, on);
  const medicine = useQuery(dayMedicineQuery(classId, on));
  const unread = medicine.isError || medicine.isPaused; // offline a read waits, and says nothing
  // As it was on the screen when it was pressed: the list may be read again in another order.
  const [recording, setRecording] = useState<Recording & { asked: DayMedicine }>();
  const attendanceOf = (child: number) =>
    sheet.students.find((s) => s.id === child)?.mark?.status ?? null;
  const left = medicine.data?.filter(
    (asked) =>
      asked.in_force && !isGiven(asked) && !attendanceOf(asked.student)?.startsWith("absent"),
  ).length;
  return (
    <section aria-labelledby="medicine" className="grid max-w-3xl gap-2">
      <h2 id="medicine" tabIndex={-1} className="font-serif text-2xl font-bold outline-none">
        {on === today ? "Thuốc hôm nay" : `Thuốc ngày ${viDate(on)}`}
      </h2>
      {medicine.isPending && !unread && (
        <p className="italic text-ink-3">Đang tải thuốc cần cho trẻ…</p>
      )}
      {unread && (
        <p role="alert" className="text-destructive">
          Không tải được thuốc cần cho trẻ.{" "}
          {medicine.data
            ? "Dưới đây là bản đọc trước đó, có thể đã cũ."
            : "Có thể có trẻ cần uống thuốc."}{" "}
          Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {medicine.data && (
        <p className="text-sm text-ink-3 tabular-nums">
          Đọc lúc {momentOn(medicine.dataUpdatedAt, today)}.
        </p>
      )}
      {medicine.data?.length === 0 && (
        <p className="italic text-ink-3">Không có thuốc nào phụ huynh nhờ cho.</p>
      )}
      {!!left && <p>Còn {left} lần chưa cho.</p>}
      {!!medicine.data?.length && (
        <ul className="divide-y divide-border">
          {medicine.data.map((asked) => (
            <Item
              key={asked.id}
              asked={asked}
              on={on}
              isToday={on === today}
              attendance={attendanceOf(asked.student)}
              onRecord={
                editable
                  ? (recorded) => {
                      // A colleague may have given it since the list was read.
                      void queryClient.invalidateQueries({ queryKey });
                      // Or an allergy may have been written.
                      void queryClient.invalidateQueries({
                        queryKey: dayQuery(classId, on).queryKey,
                      });
                      setRecording({ asked, ...recorded });
                    }
                  : undefined
              }
            />
          ))}
        </ul>
      )}
      {recording && (
        <GivingDialog
          {...recording}
          now={medicine.data?.find((asked) => asked.id === recording.asked.id)}
          unread={unread}
          classId={classId}
          className={sheet.class_name}
          on={on}
          onClose={() => setRecording(undefined)}
        />
      )}
    </section>
  );
}

function Item({
  asked,
  on,
  isToday,
  attendance,
  onRecord,
}: {
  asked: DayMedicine;
  on: string;
  isToday: boolean;
  attendance: string | null;
  onRecord?: (recording: Recording) => void;
}) {
  const { student_name: name, given, in_force, withdrawn_at } = asked;
  const what = `${name}, ${asked.medicine}, ${asked.when_to_give}`;
  const present = attendance === "present";
  const waiting = !isGiven(asked);
  const ended = endedText(asked);
  return (
    <li
      id={rowOf(asked)}
      className="grid gap-x-4 gap-y-1 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
    >
      <div className="grid gap-1 wrap-anywhere">
        <h3 className="font-semibold">{name}</h3>
        <HealthMarks child={asked.student} name={name} />
        <p>
          <span className="font-semibold">{asked.medicine}</span> · Liều: {asked.dose}
        </p>
        <p>{asked.when_to_give}</p>
        <p className="text-sm text-ink-3">{asked.guardian_name} gửi</p>
        {given.map((giving) => (
          <div key={giving.id} className="flex flex-wrap items-center gap-x-3 text-sm">
            <p className="font-semibold tabular-nums">{givenText(giving, on)}</p>
            {onRecord && (
              <Button
                variant="quiet"
                className="max-sm:h-11"
                aria-label={`Sửa lần cho thuốc, ${what}`}
                onClick={() => onRecord({ mending: giving })}
              >
                Sửa
              </Button>
            )}
            {giving.note && <p className="basis-full whitespace-pre-line">{giving.note}</p>}
          </div>
        ))}
        {waiting && in_force && <p className="text-sm font-semibold">Chưa cho</p>}
        {waiting && ended && (
          <p className="text-sm font-semibold">
            {ended}
            {withdrawn_at && " Không cho nữa."}
          </p>
        )}
        {waiting && in_force && !present && (
          <p className="text-sm">
            {attendance
              ? `Trẻ vắng ${isToday ? "hôm nay" : "ngày này"}.`
              : "Điểm danh trẻ trước khi ghi đã cho thuốc."}
          </p>
        )}
      </div>
      {onRecord && waiting && present && (in_force || withdrawn_at) && (
        <Button
          variant={in_force ? "secondary" : "quiet"}
          className="justify-self-start max-sm:h-11"
          aria-label={`${in_force ? "Ghi đã cho thuốc" : "Ghi lần đã cho trước khi rút"}, ${what}`}
          onClick={() => onRecord({ mending: given[0], again: waiting })}
        >
          {in_force ? "Ghi đã cho thuốc" : "Ghi lần đã cho trước khi rút"}
        </Button>
      )}
    </li>
  );
}

/** Records that the medicine of one request was given, or puts `mending` right: whose, what, how
 * much and when are read back above the button. */
function GivingDialog({
  asked,
  mending,
  again = false,
  now,
  unread,
  classId,
  className,
  on,
  onClose,
}: {
  asked: DayMedicine;
  /** The request as last read. */
  now?: DayMedicine;
  /** The last try to read it did not work. */
  unread: boolean;
  classId: number;
  className: string;
  on: string;
  onClose: () => void;
} & Recording) {
  const queryClient = useQueryClient();
  const { queryKey } = dayMedicineQuery(classId, on);
  const form = useRef<HTMLFormElement>(null);
  const shown = again ? undefined : mending; // what the fields start from
  const day = shown?.on ?? on;
  const [isToday] = useState(() => schoolClock(new Date()).day === day);
  const [opened] = useState(() => schoolClock(new Date()).time);
  const [typedTime, setTime] = useState<string>();
  // The hour of now is never one before the withdrawal: that one is asked for.
  const offered = isToday && !(now ?? asked).withdrawn_at ? opened : "";
  const time = typedTime ?? (shown ? hhmm(shown.time) : offered);
  const [wasGiven, setWasGiven] = useState(shown?.was_given ?? true);
  const hour = wasGiven || !shown ? time : hhmm(shown.time); // its field is only there if given
  // A note not touched is of what was recorded: it goes when that did not happen.
  const [typedNote, setNote] = useState<string>();
  const recorded = shown?.note ?? "";
  const note = typedNote ?? (shown?.was_given === wasGiven ? recorded : "");
  const unchanged =
    !!shown &&
    wasGiven === shown.was_given &&
    hour === hhmm(shown.time) &&
    note.trim() === recorded;
  const mayGo = useUnkeptText(
    typedNote !== undefined && typedNote !== recorded,
    "Lần cho thuốc này chưa được ghi. Bỏ những gì đã nhập?",
  );

  const save = useMutation({
    mutationFn: async () => {
      if (!hour) throw new FormFailure(undefined, { time: "Nhập giờ." });
      const { data, response, error } = await api.POST("/api/preschool/medicine/{id}/given/", {
        params: { path: { id: asked.id } },
        body: {
          on: day,
          time: hour,
          was_given: wasGiven,
          note: note.trim(),
          corrects: mending?.id ?? null,
        } as MedicineGiven,
      });
      if (!data) throw givenFailure(response.status, error);
      return data;
    },
    onSuccess: (created) => {
      queryClient.setQueryData(
        queryKey,
        (list) =>
          list?.map((one) =>
            one.id === asked.id
              ? { ...one, given: [...one.given.filter((g) => g.id !== created.corrects), created] }
              : one,
          ),
        // The rest of the list was not read again.
        { updatedAt: queryClient.getQueryState(queryKey)?.dataUpdatedAt },
      );
      onClose();
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey }),
  });
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const busy = save.isPending || (save.isError && reading);

  /** Another row than the one that was on the screen: recorded by this dialog, or by a colleague. */
  const other = now?.given.some((giving) => giving.id === mending?.id)
    ? undefined
    : (now?.given.find((giving) => mending && giving.corrects === mending.id) ?? now?.given[0]);
  const saved =
    save.isError &&
    !(save.error instanceof FormFailure) &&
    !!other &&
    other.was_given === wasGiven &&
    other.on === day &&
    hhmm(other.time) === hour &&
    other.note === note.trim();
  useEffect(() => {
    if (saved) onClose();
  }, [saved, onClose]);
  useFocusRefused(form, save.error);

  let warning: string | undefined;
  if (other && !saved && !save.isPending)
    warning = `Thuốc này đã có người ghi: ${givenText(other, on)}. Đóng lại để xem.`;
  else if (!shown && now?.withdrawn_at)
    warning = `${endedText(now)} Chỉ ghi nếu đã cho trước giờ đó.`;
  else if (unread && !reading && !save.isError)
    warning =
      "Không đọc lại được danh sách: có thể người khác vừa cho thuốc này. Hỏi lại trước khi cho.";

  const date = `ngày ${viDate(day)}`;
  const what = `${asked.medicine} (liều: ${asked.dose}; dặn: ${asked.when_to_give})`;
  const said = wasGiven
    ? `${asked.student_name} đã được cho ${what} lúc ${time || "…"} ${date}.`
    : `${asked.student_name} không được cho ${what} ${date}.`;
  const focusBack = useFocusBack(rowOf(asked), "medicine");
  const close = () => !busy && mayGo() && onClose();
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={false}
        onCloseAutoFocus={focusBack}
      >
        <form
          ref={form}
          noValidate
          autoComplete="off"
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            setTime(time); // as sent, whatever is read meanwhile
            save.mutate();
          }}
        >
          <DialogHeader>
            <DialogTitle>{shown ? "Sửa lần cho thuốc" : "Ghi đã cho thuốc"}</DialogTitle>
            <DialogDescription>
              {isToday ? `Hôm nay, ${date}` : `Ngày ${viDate(day)}, không phải hôm nay`}. Lớp{" "}
              {className}.
            </DialogDescription>
          </DialogHeader>
          <HealthMarksReadAgain child={asked.student} name={asked.student_name} />
          {shown && (
            <LevelRadios
              label="Có cho thuốc không"
              name="was-given"
              options={[
                { value: "yes", label: "Đã cho" },
                { value: "no", label: "Không cho, ghi nhầm" },
              ]}
              value={wasGiven ? "yes" : "no"}
              disabled={busy}
              onChange={(value) => setWasGiven(value === "yes")}
            />
          )}
          {wasGiven && (
            <Field id="time" label="Giờ cho" error={fieldError(save.error, "time")}>
              <Input
                id="time"
                type="time"
                autoComplete="off"
                className="w-32 tabular-nums max-sm:h-11"
                value={time}
                disabled={busy}
                onChange={(event) => setTime(event.target.value)}
                {...invalidProps(save.error, "time")}
              />
            </Field>
          )}
          <Field id="given-note" label="Ghi chú cho phụ huynh (không bắt buộc)">
            <Input
              id="given-note"
              autoComplete="off"
              maxLength={500}
              className="max-sm:h-11"
              value={note}
              disabled={busy}
              onChange={(event) => setNote(event.target.value)}
            />
          </Field>
          <p
            id="given-said"
            className="border-y border-border py-3 text-lg font-semibold wrap-anywhere"
          >
            {said}
          </p>
          <FormError message={warning ?? (saved ? undefined : formMessage(save.error))} />
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              className="max-sm:h-11"
              disabled={busy}
              onClick={close}
            >
              Đóng
            </Button>
            <Button
              type="submit"
              className="max-sm:h-11"
              disabled={busy || !!other || unchanged}
              aria-describedby="given-said"
            >
              {shown ? "Lưu, phụ huynh thấy ngay" : "Xác nhận đã cho"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
