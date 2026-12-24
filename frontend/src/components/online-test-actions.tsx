import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { api } from "@/api/client";
import { type OnlineTestDetail, TESTS_KEY, testQuery } from "@/api/online-tests";
import { Field, FormError, formMessage } from "@/components/auth-page";
import { ContentView } from "@/components/content/content-view";
import { QuestionText } from "@/components/question-detail";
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
import { isEmpty } from "@/lib/content";
import {
  pointsText,
  sentPoints,
  testFailure,
  type TypedFields,
  type TypedItem,
} from "@/lib/online-tests";

type Step =
  | { step: "submit" | "take-back" | "copy" }
  | { step: "approve" | "publish"; expected: number }
  | { step: "return" | "withdraw"; words: string }
  | { step: "close"; expected: number; school_class: number };

function send(id: number, asked: Step) {
  const params = { path: { id } };
  switch (asked.step) {
    case "submit":
      return api.POST("/api/online-tests/tests/{id}/submit/", { params });
    case "take-back":
      return api.POST("/api/online-tests/tests/{id}/take-back/", { params });
    case "copy":
      return api.POST("/api/online-tests/tests/{id}/copy/", { params });
    case "approve":
    case "publish": {
      const body = { expected: asked.expected };
      return asked.step === "approve"
        ? api.POST("/api/online-tests/tests/{id}/approve/", { params, body })
        : api.POST("/api/online-tests/tests/{id}/publish/", { params, body });
    }
    case "return":
      return api.POST("/api/online-tests/tests/{id}/return/", {
        params,
        body: { comment: asked.words },
      });
    case "withdraw":
      return api.POST("/api/online-tests/tests/{id}/withdraw/", {
        params,
        body: { reason: asked.words },
      });
    case "close":
      return api.POST("/api/online-tests/tests/{id}/close/", {
        params,
        body: { expected: asked.expected, school_class: asked.school_class },
      });
  }
}

const ASK = {
  approve: {
    title: "Duyệt bài này?",
    said: () =>
      "Duyệt xong, người soạn phát hành được bài. Sửa thông tin hoặc câu hỏi thì phải duyệt lại; lớp và giờ thì không.",
    confirm: "Duyệt bài",
  },
  publish: {
    title: "Phát hành bài?",
    said: (test: OnlineTestDetail) =>
      `Học sinh ${test.classes.length ? `của lớp ${test.classes.map((c) => c.school_class_name).join(", ")}` : "các lớp được giao"} sẽ thấy bài và làm trong giờ mở của lớp mình. Sau đó không sửa được câu hỏi, điểm hay thời gian làm bài; chỉ lùi được giờ đóng.`,
    confirm: "Phát hành ngay",
  },
  return: {
    title: "Trả lại bài",
    said: () => "Bài về lại cho người soạn sửa.",
    confirm: "Gửi trả lại",
    words: "Cần sửa gì",
    missing: "Cần ghi điều phải sửa.",
  },
  withdraw: {
    title: "Rút bài đã phát hành",
    said: () => "Học sinh không còn thấy bài. Rút rồi thì không phát hành lại được.",
    confirm: "Rút bài kiểm tra",
    words: "Lý do rút bài",
    missing: "Cần ghi lý do rút bài.",
  },
  close: {
    title: "Đóng bài sớm?",
    said: (_: OnlineTestDetail, schoolClass?: TestClass) =>
      `Lớp ${schoolClass?.school_class_name} hết giờ ngay. Bài đang làm được thu với những gì đã trả lời; học sinh chưa làm thì không bắt đầu được nữa.`,
    confirm: "Đóng bài",
  },
};
type TestClass = OnlineTestDetail["classes"][number];
type Asking = { step: keyof typeof ASK; version: number; schoolClass?: TestClass };

/** What may be done with a test now, and the test as a student would see it. */
export function TestActions({
  test,
  fields,
  items,
  unsaved,
  isFetching,
}: {
  test: OnlineTestDetail;
  fields: TypedFields; // as on the screen, for the preview
  items: TypedItem[];
  unsaved: boolean;
  isFetching: boolean;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [asking, setAsking] = useState<Asking | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const { can } = test;
  const step = useMutation({
    mutationFn: async (asked: Step) => {
      const { data, response, error } = await send(test.id, asked);
      if (!data) throw testFailure(response.status, error);
      return data as OnlineTestDetail;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(testQuery(data.id).queryKey, data);
      setAsking(null);
    },
    // Done or not, the test is the server's word. A failure is said without waiting for it.
    onSettled: (_, error) => {
      const read = queryClient.invalidateQueries({ queryKey: TESTS_KEY });
      return error ? undefined : read;
    },
  });
  const held = step.isPending || (step.isError && isFetching);
  const now = (name: "submit" | "take-back") => () => step.mutate({ step: name });
  // The version on screen when it was asked, not what a later reading brings.
  const ask = (name: Asking["step"], schoolClass?: TestClass) => () => {
    step.reset();
    setAsking({ step: name, version: test.version, schoolClass });
  };

  return (
    <div className="mt-3 grid gap-2">
      <div className="flex flex-wrap gap-3">
        {can.submit && (
          <Button disabled={held || unsaved} onClick={now("submit")}>
            Nộp duyệt
          </Button>
        )}
        {can.publish && (
          <Button disabled={held || unsaved} onClick={ask("publish")}>
            Phát hành
          </Button>
        )}
        {can.review && (
          <>
            <Button disabled={held} onClick={ask("approve")}>
              Duyệt
            </Button>
            <Button variant="secondary" disabled={held} onClick={ask("return")}>
              Trả lại
            </Button>
          </>
        )}
        {can.take_back && (
          <Button variant="secondary" disabled={held} onClick={now("take-back")}>
            Lấy lại để sửa
          </Button>
        )}
        <Button variant="secondary" onClick={() => setPreviewing(true)}>
          Xem như học sinh
        </Button>
        {can.copy && (
          <Button
            variant="quiet"
            disabled={held}
            onClick={() =>
              step.mutate(
                { step: "copy" },
                {
                  onSuccess: ({ id }) =>
                    navigate({ to: "/tests/$testId", params: { testId: String(id) } }),
                },
              )
            }
          >
            Sao chép
          </Button>
        )}
        {can.withdraw && (
          <Button variant="destructive" disabled={held} onClick={ask("withdraw")}>
            Rút bài
          </Button>
        )}
        {/* Every class: which one is open now is the server's to say, not this device's clock's. */}
        {can.close &&
          test.classes.map((schoolClass) => (
            <Button
              key={schoolClass.school_class}
              variant="destructive"
              disabled={held || unsaved}
              onClick={ask("close", schoolClass)}
            >
              Đóng sớm lớp {schoolClass.school_class_name}
            </Button>
          ))}
      </div>
      {unsaved && (can.submit || can.publish) && (
        <p className="text-sm text-ink-3">Lưu các thay đổi trước khi nộp hoặc phát hành.</p>
      )}
      {unsaved && can.close && (
        <p className="text-sm text-ink-3">Lưu hoặc bỏ các thay đổi trước khi đóng sớm.</p>
      )}
      {!asking && <FormError message={formMessage(step.error)} />}
      {asking && (
        <StepDialog
          test={test}
          asking={asking}
          held={held}
          pending={step.isPending}
          error={formMessage(step.error)}
          onSend={(asked) => step.mutate(asked)}
          onClose={() => {
            step.reset();
            setAsking(null);
          }}
        />
      )}
      {previewing && <Preview fields={fields} items={items} onClose={() => setPreviewing(false)} />}
    </div>
  );
}

function StepDialog({
  test,
  asking: { step, version, schoolClass },
  held,
  pending,
  error,
  onSend,
  onClose,
}: {
  test: OnlineTestDetail;
  asking: Asking;
  held: boolean;
  pending: boolean; // a request in flight cannot be called back, so nothing offers to
  error?: string;
  onSend: (asked: Step) => void;
  onClose: () => void;
}) {
  const asked = ASK[step];
  const [words, setWords] = useState("");
  const [missing, setMissing] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent showCloseButton={!pending}>
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (held) return;
            if (step === "approve" || step === "publish")
              return onSend({ step, expected: version });
            if (step === "close")
              return (
                schoolClass &&
                onSend({ step, expected: version, school_class: schoolClass.school_class })
              );
            if (words.trim()) return onSend({ step, words: words.trim() });
            setMissing(true);
            field.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{asked.title}</DialogTitle>
            <DialogDescription>{asked.said(test, schoolClass)}</DialogDescription>
          </DialogHeader>
          {"words" in asked && (
            <Field id="step-words" label={asked.words} error={missing ? asked.missing : undefined}>
              <Input
                id="step-words"
                ref={field}
                maxLength={500}
                value={words}
                disabled={held}
                onChange={(event) => {
                  setWords(event.target.value);
                  setMissing(false);
                }}
                {...(missing && { "aria-invalid": true, "aria-describedby": "step-words-error" })}
              />
            </Field>
          )}
          <FormError message={error} />
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={pending} onClick={onClose}>
              Huỷ
            </Button>
            <Button type="submit" disabled={held}>
              {asked.confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** What a student is given: the questions and their points, never an answer. */
function Preview({
  fields,
  items,
  onClose,
}: {
  fields: TypedFields;
  items: TypedItem[];
  onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl [&>*]:min-w-0">
        <DialogHeader>
          <DialogTitle>{fields.title.trim() || "Chưa có tên"}</DialogTitle>
          <DialogDescription>
            Xem như học sinh{/^\d+$/.test(fields.minutes) && ` · ${fields.minutes} phút`} · học sinh
            không thấy đáp án.
          </DialogDescription>
        </DialogHeader>
        {!isEmpty(fields.instructions) && <ContentView document={fields.instructions} />}
        {items.length === 0 && <p className="italic text-ink-3">Bài chưa có câu hỏi nào.</p>}
        <ol className="divide-y divide-border">
          {items.map((item, i) => (
            <li key={item.question} className="grid gap-2 py-3">
              <p className="text-sm font-semibold">
                Câu {i + 1}
                {item.points.trim() &&
                  !Number.isNaN(Number(sentPoints(item.points))) &&
                  ` · ${pointsText(sentPoints(item.points))} điểm`}
              </p>
              <QuestionText question={item} />
            </li>
          ))}
        </ol>
      </DialogContent>
    </Dialog>
  );
}
