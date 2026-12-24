import {
  useInfiniteQuery,
  useIsFetching,
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { api } from "@/api/client";
import {
  type OnlineTest,
  type OnlineTestDetail,
  TESTS_KEY,
  testQuery,
  testsQuery,
  useTeaching,
} from "@/api/online-tests";
import { meQuery } from "@/api/queries";
import { useAuthoredSubjects } from "@/api/questions";
import rest from "@/art/rest.webp";
import {
  Field,
  FormError,
  fieldError,
  formMessage,
  invalidProps,
  useFocusRefused,
} from "@/components/auth-page";
import { TestFields } from "@/components/online-test-fields";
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
import { NativeSelect } from "@/components/ui/native-select";
import { gradeInText } from "@/lib/age-groups";
import { reach } from "@/lib/capabilities";
import { FormFailure } from "@/lib/messages";
import { blankTest, STATUSES, TEST_KINDS, testBody, testFailure } from "@/lib/online-tests";
import { GRADES, oneOf } from "@/lib/questions";

export const Route = createFileRoute("/_app/tests/")({
  validateSearch: (search: Record<string, unknown>) => search,
  component: Screen,
});

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const [creating, setCreating] = useState(false);
  const status = oneOf(STATUSES, Route.useSearch().status);
  const navigate = Route.useNavigate();
  // Asked whatever the role: who no longer teaches the subject still has their own tests.
  const tests = useInfiniteQuery(testsQuery(status));
  const found = tests.data?.pages.flatMap((page) => page.results) ?? [];
  return (
    <section className="grid gap-6">
      <PageHead
        title="Bài kiểm tra"
        lead="Bài làm trên máy, giao cho lớp theo giờ."
        art="gradebook"
      >
        {reach(me, "question.author") === "write" && (
          <Button className="mt-3" onClick={() => setCreating(true)}>
            Soạn bài mới
          </Button>
        )}
      </PageHead>
      <div className="max-w-48">
        <Field id="status" label="Trạng thái">
          <NativeSelect
            id="status"
            value={status ?? ""}
            onChange={(event) => navigate({ search: { status: event.target.value || undefined } })}
          >
            <option value="">Tất cả</option>
            {Object.entries(STATUSES).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </NativeSelect>
        </Field>
      </div>
      {tests.isPending && <p className="italic text-ink-3">Đang tải bài kiểm tra…</p>}
      {tests.isError && (
        <p role="alert" className="text-destructive">
          Không tải được bài kiểm tra. Kiểm tra mạng rồi tải lại trang; có thể bạn không có quyền
          xem.
        </p>
      )}
      {tests.data && found.length === 0 && (
        <div>
          <img src={rest} alt="" width={390} height={291} className="w-52" />
          <p className="italic text-ink-3">
            {status ? "Không có bài nào ở trạng thái này." : "Chưa có bài kiểm tra nào."}
          </p>
        </div>
      )}
      <ul className="max-w-3xl divide-y divide-border">
        {found.map((test) => (
          <Row key={test.id} test={test} />
        ))}
      </ul>
      {tests.hasNextPage && (
        <Button
          variant="secondary"
          className="justify-self-start"
          disabled={tests.isFetchingNextPage}
          onClick={() => tests.fetchNextPage()}
        >
          Xem thêm
        </Button>
      )}
      {creating && <NewTestDialog onClose={() => setCreating(false)} />}
    </section>
  );
}

function Row({ test }: { test: OnlineTest }) {
  return (
    <li className="grid gap-1 py-4 [overflow-wrap:anywhere]">
      <p className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4">
        <Link
          to="/tests/$testId"
          params={{ testId: String(test.id) }}
          className="justify-self-start font-semibold underline underline-offset-4"
        >
          {test.title}
        </Link>
        <span className="text-sm font-semibold">{STATUSES[test.status]}</span>
      </p>
      <p className="text-sm text-ink-3">
        {test.subject_name} · {gradeInText(test.grade_number)} · {TEST_KINDS[test.kind]} ·{" "}
        {test.term_name}
      </p>
      <p className="text-sm text-ink-3">
        {test.classes.map((c) => c.school_class_name).join(", ") || "Chưa có lớp"} ·{" "}
        {test.author_name}
      </p>
    </li>
  );
}

/** What a test cannot be made without; its questions and classes come on its own page. */
function NewTestDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const navigate = Route.useNavigate();
  const { subjects, isError: noSubjects } = useAuthoredSubjects();
  const [typed, setTyped] = useState(blankTest);
  const [picked, setPicked] = useState("");
  const [grade, setGrade] = useState("");
  const subject = picked || (subjects.length === 1 ? String(subjects[0]?.id) : "");
  const { terms, isError: noTerms } = useTeaching(Number(subject));
  const create = useMutation({
    mutationFn: async () => {
      const { data, response, error } = await api.POST("/api/online-tests/tests/", {
        body: { ...testBody(typed), subject: Number(subject), grade_number: Number(grade) },
      });
      if (!data) throw testFailure(response.status, error);
      return data as OnlineTestDetail;
    },
    onSuccess: (data) => queryClient.setQueryData(testQuery(data.id).queryKey, data),
    onSettled: (_, error) => {
      const read = queryClient.invalidateQueries({ queryKey: TESTS_KEY });
      return error ? undefined : read;
    },
  });
  const form = useRef<HTMLFormElement>(null);
  useFocusRefused(form, create.error);
  const reading = useIsFetching({ queryKey: TESTS_KEY }) > 0;
  // After a lost answer the list tells whether the test was made: nothing is sent again before.
  const busy = create.isPending || (create.isError && reading);
  const unknown = !!create.error && !(create.error instanceof FormFailure);
  const held = create.isPending || (unknown && reading);
  return (
    <Dialog open onOpenChange={(open) => !open && !create.isPending && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto" showCloseButton={!create.isPending}>
        <form
          ref={form}
          noValidate
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            create.mutate(undefined, {
              onSuccess: ({ id }) =>
                navigate({ to: "/tests/$testId", params: { testId: String(id) } }),
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>Bài kiểm tra mới</DialogTitle>
            <DialogDescription>
              Câu hỏi và lớp thêm ở trang của bài. Môn và khối không đổi được sau khi tạo.
            </DialogDescription>
          </DialogHeader>
          <fieldset disabled={held} className="contents">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                id="test-subject"
                label="Môn"
                error={
                  fieldError(create.error, "test-subject") ??
                  (noSubjects ? "Không tải được các môn bạn dạy. Tải lại trang." : undefined)
                }
              >
                <NativeSelect
                  id="test-subject"
                  value={subject}
                  onChange={(event) => setPicked(event.target.value)}
                  {...invalidProps(create.error, "test-subject")}
                >
                  <option value="">Chọn môn</option>
                  {subjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field
                id="test-grade_number"
                label="Khối"
                error={fieldError(create.error, "test-grade_number")}
              >
                <NativeSelect
                  id="test-grade_number"
                  value={grade}
                  onChange={(event) => setGrade(event.target.value)}
                  {...invalidProps(create.error, "test-grade_number")}
                >
                  <option value="">Chọn khối</option>
                  {GRADES.map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            </div>
            <TestFields
              typed={typed}
              onChange={(part) => setTyped((current) => ({ ...current, ...part }))}
              error={create.error}
              terms={terms}
              termsError={noTerms ? "Không tải được học kỳ. Tải lại trang." : undefined}
            />
          </fieldset>
          <FormError message={formMessage(create.error)} />
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={create.isPending} onClick={onClose}>
              Huỷ
            </Button>
            <Button type="submit" disabled={busy}>
              Tạo bài
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
