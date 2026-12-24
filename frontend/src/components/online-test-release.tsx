import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/api/client";
import type { ClassAttempts } from "@/api/grading";
import { TESTS_KEY } from "@/api/online-tests";
import { FormError, formMessage } from "@/components/auth-page";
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
import { releaseFailure } from "@/lib/grading";
import { sayTime } from "@/lib/online-tests";

/** Shows a class its results, with the answers or without; or hides them again. */
export function ReleaseDialog({
  test,
  schoolClass: { school_class, school_class_name: name, grading },
  open,
  withdraw,
  isFetching,
  onClose,
}: {
  test: number;
  schoolClass: ClassAttempts;
  open: ClassAttempts[]; // the other classes that may still have to sit the test
  withdraw: boolean;
  isFetching: boolean; // the classes are being read
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [answers, setAnswers] = useState(grading?.release?.show_answers ?? false);
  const send = useMutation({
    mutationFn: async () => {
      const params = { path: { id: test, school_class } };
      const { data, response, error } = withdraw
        ? await api.POST("/api/online-tests/tests/{id}/classes/{school_class}/withdraw-release/", {
            params,
          })
        : await api.POST("/api/online-tests/tests/{id}/classes/{school_class}/release/", {
            params,
            body: { show_answers: answers },
          });
      if (!data) throw releaseFailure(response.status, error);
    },
    // Done or not, the class is the server's word. A failure is said without waiting for it.
    onSettled: (_, error) => {
      const read = queryClient.invalidateQueries({ queryKey: TESTS_KEY });
      return error ? undefined : read;
    },
  });
  return (
    <Dialog open onOpenChange={(shown) => !shown && !send.isPending && onClose()}>
      <DialogContent showCloseButton={!send.isPending}>
        <DialogHeader>
          <DialogTitle>
            {withdraw ? "Thu hồi kết quả" : "Trả bài"} lớp {name}?
          </DialogTitle>
          <DialogDescription>
            {withdraw
              ? "Học sinh và phụ huynh không còn thấy kết quả. Điểm đã đưa vào sổ điểm vẫn giữ nguyên."
              : "Học sinh thấy kết quả, điểm từng câu và nhận xét. Phụ huynh chỉ thấy kết quả."}
          </DialogDescription>
        </DialogHeader>
        {!withdraw && (
          <div className="flex items-start gap-2">
            <Checkbox
              id="show-answers"
              className="mt-1"
              checked={answers}
              disabled={send.isPending}
              onCheckedChange={(checked) => setAnswers(checked === true)}
            />
            <label htmlFor="show-answers">Cho học sinh xem cả đề, đáp án và lời giải</label>
          </div>
        )}
        {!withdraw && answers && open.length > 0 && (
          <p role="alert" className="font-semibold">
            Lớp khác cùng làm bài này:{" "}
            {open
              .map(
                (c) =>
                  `${c.school_class_name} (đóng lúc ${sayTime(c.closes_at)}) ${
                    c.grading ? "chưa trả bài" : "chưa rõ đã trả bài chưa" // not told of it
                  }`,
              )
              .join(", ")}
            . Lớp nào còn học sinh chưa làm thì có thể biết trước đáp án từ lớp {name}.
          </p>
        )}
        <FormError message={formMessage(send.error)} />
        <DialogFooter>
          <Button variant="secondary" disabled={send.isPending} onClick={onClose}>
            Huỷ
          </Button>
          <Button
            // After a lost answer the class tells whether it went through: not sent again before.
            disabled={send.isPending || (send.isError && isFetching)}
            onClick={() => send.mutate(undefined, { onSuccess: onClose })}
          >
            {withdraw ? "Thu hồi" : "Trả bài"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
