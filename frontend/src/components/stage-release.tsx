import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api } from "@/api/client";
import { readStage, type StageSheet, stageQuery, stagesQuery } from "@/api/observation";
import {
  Field,
  FormError,
  fieldError,
  formMessage,
  invalidProps,
  useFocusRefused,
} from "@/components/auth-page";
import { StageButtons, StageFrame } from "@/components/stage-dialogs";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { FormFailure } from "@/lib/messages";
import { gapsOf, isReleased, stageDays, stageFailure } from "@/lib/observation";
import { childrenOf } from "@/lib/preschool";

/** The stage is not what the dialog was opened on: it is closed, and looked at again. */
class ChangedMeanwhile extends FormFailure {}

/** What a release shows the family has changed since `seen`, in words; undefined when it has not. */
function changeSince(seen: StageSheet, now: StageSheet): string | undefined {
  if (seen.uses_marks !== now.uses_marks) return "trường vừa bật hoặc tắt đánh dấu";
  const rows = (sheet: StageSheet) =>
    new Map(sheet.children.map((c) => [c.id, JSON.stringify([c.in_class_at_end, c.assessments])]));
  const [before, after] = [rows(seen), rows(now)];
  const atEnd = (sheet: StageSheet) => sheet.children.filter((c) => c.in_class_at_end);
  const there = new Set(atEnd(seen).map(({ id }) => id));
  const came = new Set(atEnd(now).flatMap(({ id }) => (there.has(id) ? [] : id)));
  const ids = [...new Set([...before.keys(), ...after.keys()])];
  const changed = ids.filter((id) => !came.has(id) && before.get(id) !== after.get(id));
  const people = [...now.children, ...seen.children.filter((c) => !after.has(c.id))];
  const who = (some: Iterable<number>) =>
    childrenOf(
      [...some].map((student) => ({ student })),
      people,
    );
  const said = [
    came.size > 0 && `${who(came)} vừa vào lớp`,
    changed.length > 0 && `nhận xét của ${who(changed)} vừa thay đổi`,
  ].filter(Boolean);
  if (said.length) return said.join("; ");
  return seen.last_release?.id === now.last_release?.id &&
    stageDays(seen) === stageDays(now) &&
    seen.name === now.name
    ? undefined
    : "giai đoạn này vừa thay đổi";
}

/** Shows the stage to the Guardians, or takes it back. `seen` is the sheet as it was on the screen
 * when the button was pressed: only that is released. */
export function StageReleaseDialog({
  seen,
  rowId,
  stateId,
  onClose,
}: {
  seen: StageSheet;
  rowId: string;
  /** What says whether the family reads the stage: it has the focus once that changed. */
  stateId: string;
  onClose: () => void;
}) {
  const withdraws = isReleased(seen);
  const [verb, Verb] = withdraws ? ["thu hồi", "Thu hồi"] : ["công bố", "Công bố"];
  const queryClient = useQueryClient();
  const { queryKey } = stageQuery(seen.id);
  const form = useRef<HTMLFormElement>(null);
  const doneAt = useRef<string>(undefined);
  const [reason, setReason] = useState("");
  const [withGaps, setWithGaps] = useState(false);
  const gaps = withdraws ? [] : gapsOf(seen);

  const act = useMutation({
    mutationFn: async () => {
      if (withdraws && !reason.trim()) throw new FormFailure(undefined, { reason: "Nhập lý do." });
      const read = async () => {
        const now = await readStage(seen.id).catch((error: Error) => {
          // An answer all the same: it is gone, or no longer this teacher's.
          if (error.cause === 403 || error.cause === 404) throw stageFailure(404, undefined);
        });
        if (!now)
          throw new FormFailure(
            `Không kết nối được máy chủ nên chưa rõ giai đoạn này đã ${verb} hay chưa. Kiểm tra mạng rồi bấm lại.`,
            {},
          );
        await queryClient.cancelQueries({ queryKey }); // a read from before this one
        queryClient.setQueryData(queryKey, now);
        return now;
      };
      const isDone = (now: StageSheet) => isReleased(now) !== withdraws;
      const before = await read();
      if (isDone(before)) return; // by a colleague, or by this dialog, whose answer was lost
      const changeOf = (now: StageSheet) =>
        withdraws
          ? now.last_release?.id !== seen.last_release?.id && "giai đoạn vừa được công bố lại"
          : changeSince(seen, now);
      const changed = (what: string) =>
        new ChangedMeanwhile(`Chưa ${verb}: ${what}. Đóng lại để xem rồi bấm lần nữa.`, {});
      const change = changeOf(before);
      if (change) throw changed(change);
      const params = { path: { id: seen.id } };
      const answer = await (
        withdraws
          ? api.POST("/api/preschool/stages/{id}/withdraw/", {
              params,
              body: { reason: reason.trim(), last_release: seen.last_release?.id ?? null },
            })
          : api.POST("/api/preschool/stages/{id}/release/", {
              params,
              body: {
                with_gaps: withGaps,
                last_release: seen.last_release?.id ?? null,
                uses_marks: seen.uses_marks,
                texts: seen.texts,
                seen_gaps: gaps.map(({ child, domains }) => ({
                  student: child.id,
                  domains: domains.map(({ code }) => code),
                })),
              },
            })
      ).catch(() => undefined);
      if (answer?.data) {
        await queryClient.cancelQueries({ queryKey });
        queryClient.setQueryData(queryKey, answer.data);
        return;
      }
      // No answer, or `changed_meanwhile`: the stage itself tells whether it was done.
      const after = await read();
      if (isDone(after)) return;
      if (answer?.response.status === 400 && !(answer.error && "constraint" in answer.error))
        throw changed(changeOf(after) || "giai đoạn này vừa thay đổi");
      throw answer
        ? stageFailure(answer.response.status, answer.error)
        : new FormFailure(`Chưa ${verb} được. Kiểm tra mạng rồi bấm lại.`, {});
    },
    onSuccess: () => {
      doneAt.current = stateId;
      onClose();
    },
    onError: () => void queryClient.invalidateQueries({ queryKey }),
    // Read anew where it is shown next: an old list would say the opposite.
    onSettled: () =>
      queryClient.removeQueries({ queryKey: stagesQuery(seen.school_class).queryKey }),
  });
  useFocusRefused(form, act.error);
  const busy = act.isPending;
  return (
    <StageFrame
      title={`${Verb} “${seen.name}”, lớp ${seen.class_name}?`}
      lead={
        withdraws
          ? "Phụ huynh không xem được giai đoạn này nữa, dù có thể đã đọc. Thu hồi rồi thì sửa được và công bố lại."
          : "Phụ huynh của mỗi trẻ xem được nhận xét của con mình. Công bố rồi thì chỉ sửa được sau khi thu hồi."
      }
      rowId={rowId}
      doneAt={doneAt}
      busy={busy}
      onClose={onClose}
    >
      <form
        ref={form}
        noValidate
        autoComplete="off"
        className="grid min-w-0 gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) act.mutate();
        }}
      >
        {gaps.length > 0 && (
          <>
            <div className="grid gap-1">
              <p className="font-semibold">{gaps.length} trẻ còn thiếu nhận xét:</p>
              <ul aria-label="Trẻ còn thiếu nhận xét" className="list-disc pl-5 wrap-anywhere">
                {gaps.map(({ child, domains }) => (
                  <li key={child.id}>
                    {child.name}: {domains.map(({ name }) => name).join(", ")}
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex items-center gap-2 max-sm:min-h-11">
              <Checkbox
                id="with-gaps"
                checked={withGaps}
                disabled={busy}
                onCheckedChange={(checked) => setWithGaps(checked === true)}
              />
              <label htmlFor="with-gaps">Vẫn công bố khi còn thiếu</label>
            </div>
          </>
        )}
        {withdraws && (
          <Field id="reason" label="Lý do" error={fieldError(act.error, "reason")}>
            <Textarea
              id="reason"
              autoComplete="off"
              maxLength={500}
              className="min-h-20"
              value={reason}
              disabled={busy}
              onChange={(event) => setReason(event.target.value)}
              {...invalidProps(act.error, "reason")}
            />
            <p className="text-sm text-ink-3">Phụ huynh không đọc được lý do.</p>
          </Field>
        )}
        <FormError message={formMessage(act.error)} />
        <StageButtons busy={busy} onClose={onClose}>
          <Button
            type="submit"
            variant={withdraws ? "destructive" : "default"}
            className="max-sm:h-11"
            disabled={
              busy || (gaps.length > 0 && !withGaps) || act.error instanceof ChangedMeanwhile
            }
          >
            {Verb}
          </Button>
        </StageButtons>
      </form>
    </StageFrame>
  );
}
