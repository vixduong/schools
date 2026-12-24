import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { api } from "@/api/client";
import { meQuery } from "@/api/queries";
import { type Question, QUESTIONS_KEY, questionQuery, useAuthoredSubjects } from "@/api/questions";
import { Field, FormError, formMessage } from "@/components/auth-page";
import { PageHead } from "@/components/page-head";
import { aboutQuestion, QuestionDetail } from "@/components/question-detail";
import { QuestionForm } from "@/components/question-form";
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
import { questionFailure } from "@/lib/content-failures";
import { GRADES } from "@/lib/questions";

export const Route = createFileRoute("/_app/questions/$questionId")({ component: Screen });

function Screen() {
  const { questionId } = Route.useParams();
  const { data: question, isPending, isError } = useQuery(questionQuery(Number(questionId)));
  return (
    <section className="grid gap-6">
      <p>
        <Link to="/questions" className="text-sm underline underline-offset-4">
          Ngân hàng câu hỏi
        </Link>
      </p>
      <PageHead
        title="Câu hỏi"
        lead={question && `${aboutQuestion(question)} · ${question.author_name}`}
        art="subjects"
      >
        {question && <Actions key={question.id} question={question} />}
      </PageHead>
      {isPending && <p className="italic text-ink-3">Đang tải câu hỏi…</p>}
      {isError && !question && (
        <p role="alert" className="text-destructive">
          Không mở được câu hỏi. Câu hỏi có thể không tồn tại, hoặc bạn không có quyền xem; kiểm tra
          mạng rồi tải lại trang.
        </p>
      )}
      {question &&
        (question.can.edit ? (
          <QuestionForm key={question.id} question={question} />
        ) : (
          <QuestionDetail question={question} />
        ))}
    </section>
  );
}

/** Copying it, and for its author putting it away and taking it back. */
function Actions({ question }: { question: Question }) {
  const queryClient = useQueryClient();
  const [copying, setCopying] = useState(false);
  const { id, archived, can } = question;
  const putAway = useMutation({
    mutationFn: async () => {
      const params = { path: { id } };
      const { data, response, error } = archived
        ? await api.POST("/api/online-tests/questions/{id}/restore/", { params })
        : await api.POST("/api/online-tests/questions/{id}/archive/", { params });
      if (!data) throw questionFailure(response.status, error);
      return data as Question;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(questionQuery(id).queryKey, data);
      queryClient.invalidateQueries({ queryKey: QUESTIONS_KEY });
    },
  });
  return (
    <div className="mt-3 grid gap-2">
      {archived && (
        <p role="status" className="text-sm font-semibold">
          Câu hỏi đã cất: không còn trong danh sách chung.
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        {can.copy && (
          <Button variant="secondary" onClick={() => setCopying(true)}>
            Sao chép
          </Button>
        )}
        {can.edit && (
          <Button variant="quiet" disabled={putAway.isPending} onClick={() => putAway.mutate()}>
            {archived ? "Lấy lại" : "Cất đi"}
          </Button>
        )}
      </div>
      <FormError message={formMessage(putAway.error)} />
      {copying && <CopyDialog question={question} onClose={() => setCopying(false)} />}
    </div>
  );
}

function CopyDialog({ question, onClose }: { question: Question; onClose: () => void }) {
  const queryClient = useQueryClient();
  const navigate = Route.useNavigate();
  const { data: me } = useSuspenseQuery(meQuery);
  const { subjects } = useAuthoredSubjects(me);
  const [picked, setPicked] = useState(question.subject);
  const [grade, setGrade] = useState(question.grade_number);
  const subject = subjects.find((s) => s.id === picked)?.id ?? subjects[0]?.id;
  const copy = useMutation({
    mutationFn: async () => {
      const { data, response, error } = await api.POST("/api/online-tests/questions/{id}/copy/", {
        params: { path: { id: question.id } },
        body: { subject: subject ?? 0, grade_number: grade },
      });
      if (!data) throw questionFailure(response.status, error);
      return data as Question;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(questionQuery(data.id).queryKey, data);
      queryClient.invalidateQueries({ queryKey: QUESTIONS_KEY });
    },
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (copy.isPending) return;
            copy.mutate(undefined, {
              onSuccess: ({ id }) => {
                onClose();
                navigate({ to: "/questions/$questionId", params: { questionId: String(id) } });
              },
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>Sao chép câu hỏi</DialogTitle>
            <DialogDescription>
              Bản đã lưu thành một câu hỏi mới của bạn; câu hỏi gốc giữ nguyên.
            </DialogDescription>
          </DialogHeader>
          <Field id="copy-subject" label="Chép vào môn">
            <NativeSelect
              id="copy-subject"
              value={subject ?? ""}
              onChange={(event) => setPicked(Number(event.target.value))}
            >
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field id="copy-grade" label="Khối của bản chép">
            <NativeSelect
              id="copy-grade"
              value={grade}
              onChange={(event) => setGrade(Number(event.target.value))}
            >
              {GRADES.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <FormError message={formMessage(copy.error)} />
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Huỷ
            </Button>
            <Button type="submit" disabled={copy.isPending || !subject}>
              Sao chép
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
