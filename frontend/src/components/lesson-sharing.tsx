import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api } from "@/api/client";
import { type Lesson, LESSONS_KEY, lessonQuery } from "@/api/lessons";
import { FormError, formMessage } from "@/components/auth-page";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { isMine, sharingFailure } from "@/lib/lessons";

function sharedText({ archived, latest, shared_version: shared }: Lesson): string {
  if (shared === null) return "Chưa chia sẻ. Giáo viên khác trong tổ chưa thấy bài này.";
  if (archived) return `Bài đã cất nên tổ không thấy. Lấy lại bài thì tổ lại thấy bản ${shared}.`;
  return shared === latest
    ? `Tổ đang thấy bản ${shared}, bản mới nhất.`
    : `Tổ đang thấy bản ${shared}. Bản đang soạn là ${latest}.`;
}

/** What the subject group sees of the lesson, and for its author: sharing the version on the page
 * and ending that. */
export function LessonSharing({
  lesson,
  unsaved, // something typed, or a draft on offer: not in any version yet
  isFetching, // the lesson is being read
}: {
  lesson: Lesson;
  unsaved: boolean;
  isFetching: boolean;
}) {
  const queryClient = useQueryClient();
  // With the lesson as it was then: the version named is the one shared, whatever is saved
  // elsewhere meanwhile.
  const [asking, setAsking] = useState<{ step: "share" | "end"; lesson: Lesson } | null>(null);
  const step = useMutation({
    // `version`: the one to share, none to end it.
    mutationFn: async (version?: number) => {
      const params = { path: { id: lesson.id } };
      const { data, response, error } =
        version === undefined
          ? await api.POST("/api/lessons/{id}/unshare/", { params })
          : await api.POST("/api/lessons/{id}/share/", { params, body: { version } });
      if (!data) throw sharingFailure(response.status, error);
      return data;
    },
    onSuccess: ({ shared_version, copies }) => {
      // These alone: a version saved meanwhile may be newer than the one in this answer.
      queryClient.setQueryData(
        lessonQuery(lesson.id).queryKey,
        (now) => now && { ...now, shared_version, copies },
      );
      setAsking(null);
    },
    // Done or not, the lesson is the server's word. A failure is said without waiting for it.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: LESSONS_KEY });
    },
  });
  const heading = useRef<HTMLHeadingElement>(null);
  const { archived, can, copies, latest, shared_version: shared } = lesson;
  const mine = isMine(lesson);
  const held = step.isPending || (step.isError && isFetching);
  const ask = (name: "share" | "end") => () => {
    step.reset();
    setAsking({ step: name, lesson });
  };
  return (
    <section aria-labelledby="lesson-sharing" className="grid content-start gap-3">
      <h2
        id="lesson-sharing"
        ref={heading}
        tabIndex={-1}
        className="font-serif text-2xl font-bold outline-none"
      >
        Tổ chuyên môn
      </h2>
      <p>{sharedText(lesson)}</p>
      {!!copies && <p className="text-sm text-ink-3">Đồng nghiệp đã chép {copies} lần.</p>}
      {mine && (
        <div className="flex flex-wrap gap-3">
          {can.edit && !archived && shared !== latest && (
            <Button variant="secondary" disabled={held || unsaved} onClick={ask("share")}>
              {shared === null ? "Chia sẻ với tổ" : `Cho tổ thấy bản ${latest}`}
            </Button>
          )}
          {/* Also for one who no longer teaches the subject. */}
          {shared !== null && (
            <Button variant="secondary" disabled={held} onClick={ask("end")}>
              Ngừng chia sẻ
            </Button>
          )}
        </div>
      )}
      {can.edit && !archived && unsaved && (
        <p className="text-sm text-ink-3">
          Phần chưa lưu thì tổ chưa thấy. Lưu bài trước khi chia sẻ.
        </p>
      )}
      {asking && (
        <SharingDialog
          {...asking}
          shared={shared}
          held={held}
          pending={step.isPending}
          error={formMessage(step.error)}
          onConfirm={() => step.mutate(asking.step === "share" ? asking.lesson.latest : undefined)}
          onClose={() => {
            step.reset();
            setAsking(null);
          }}
          // Not to the button that opened it: after the step that one is gone.
          onClosed={() => heading.current?.focus()}
        />
      )}
    </section>
  );
}

function SharingDialog({
  step,
  lesson: { title, latest, copies },
  shared,
  held,
  pending,
  error,
  onConfirm,
  onClose,
  onClosed,
}: {
  step: "share" | "end";
  lesson: Lesson;
  shared: number | null; // the version the group sees now, not when this opened
  held: boolean;
  pending: boolean; // a request in flight cannot be called back, so nothing offers to
  error?: string;
  onConfirm: () => void;
  onClose: () => void;
  onClosed: () => void;
}) {
  const sharing = step === "share";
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
        <DialogHeader>
          <DialogTitle>{sharing ? "Chia sẻ với tổ" : "Ngừng chia sẻ"}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            {sharing
              ? `Giáo viên trong tổ sẽ đọc và chép được bản ${latest} của bài "${title}"${shared === null || shared === latest ? "" : `, thay cho bản ${shared}`}.`
              : `Giáo viên trong tổ không còn thấy bài "${title}".`}
          </DialogDescription>
        </DialogHeader>
        <p className="text-sm">
          {sharing
            ? "Bản lưu sau này tổ chưa thấy, cho đến khi bạn chia sẻ bản đó. Học sinh không thấy gì thêm."
            : `${copies ? `${copies} bài` : "Bài"} đồng nghiệp đã chép vẫn còn và không đổi. Các lớp đã giao vẫn đọc được.`}
        </p>
        {sharing && shared !== null && shared > latest && (
          <p role="alert" className="text-sm font-semibold">
            Tổ đang thấy bản {shared}, mới hơn. Chia sẻ thì tổ trở lại bản {latest}.
          </p>
        )}
        <FormError message={error} />
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={pending} onClick={onClose}>
            Huỷ
          </Button>
          <Button type="button" disabled={held} onClick={onConfirm}>
            {sharing ? `Chia sẻ bản ${latest}` : "Ngừng chia sẻ bài"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
