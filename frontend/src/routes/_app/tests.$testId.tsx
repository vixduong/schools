import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
import { api } from "@/api/client";
import { type OnlineTestDetail, testQuery, useTeaching } from "@/api/online-tests";
import { meQuery } from "@/api/queries";
import { fieldError } from "@/components/auth-page";
import { ContentEditor } from "@/components/content/content-editor";
import { ContentView } from "@/components/content/content-view";
import { Downloads } from "@/components/downloads";
import { DraftBanner } from "@/components/draft-controls";
import { TestActions } from "@/components/online-test-actions";
import { TestAttempts } from "@/components/online-test-attempts";
import { EditClasses, TestClasses } from "@/components/online-test-classes";
import { TestFields } from "@/components/online-test-fields";
import { PartForm, type TestPart, useTestPart } from "@/components/online-test-part";
import { EditQuestions, TestQuestions } from "@/components/online-test-questions";
import { PageHead } from "@/components/page-head";
import { Button } from "@/components/ui/button";
import { gradeInText } from "@/lib/age-groups";
import { isEmpty } from "@/lib/content";
import { testDraftKey, useDraftedEdits } from "@/lib/drafts";
import {
  sayTime,
  sentPoints,
  sentTime,
  STATUSES,
  TEST_KINDS,
  testBody,
  type TypedFields,
  typedClasses,
  typedInstructions,
  typedItems,
  typedTest,
} from "@/lib/online-tests";

export const Route = createFileRoute("/_app/tests/$testId")({ component: Screen });

const LEAVE =
  "Bài kiểm tra chưa lưu. Những gì đã nhập còn trong bản nháp trên máy này, nhưng chưa được lưu. Rời trang?";
const APPROVAL_LOST = "Bài đã được duyệt. Lưu thay đổi ở đây sẽ bỏ phê duyệt, phải nộp duyệt lại.";

function Screen() {
  const { testId } = Route.useParams();
  const { data: test, isPending, isError, isFetching } = useQuery(testQuery(Number(testId)));
  return (
    <section className="grid gap-6">
      <p>
        <Link to="/tests" className="text-sm underline underline-offset-4">
          Danh sách bài
        </Link>
      </p>
      {!test && <PageHead title="Bài kiểm tra" art="gradebook" />}
      {isPending && <p className="italic text-ink-3">Đang tải bài kiểm tra…</p>}
      {isError && !test && (
        <p role="alert" className="text-destructive">
          Không mở được bài kiểm tra. Bài có thể không tồn tại, hoặc bạn không có quyền xem; kiểm
          tra mạng rồi tải lại trang.
        </p>
      )}
      {test && <Test key={test.id} test={test} isFetching={isFetching} />}
    </section>
  );
}

function Test({ test, isFetching }: { test: OnlineTestDetail; isFetching: boolean }) {
  const { data: me } = useSuspenseQuery(meQuery);
  const { can } = test;
  const draftId = testDraftKey(me.account.id, test.id);
  const openParts = () =>
    new Set([...(can.edit ? ["fields", "items"] : []), ...(can.edit_classes ? ["classes"] : [])]);
  const typed = useDraftedEdits({
    draftId,
    editable: can.edit || can.edit_classes,
    openParts,
    leaveMessage: () => LEAVE,
  });
  // A part that closed meanwhile has no form left: what was typed in it must not hold the page.
  const { edits, setEdits } = typed;
  useEffect(() => {
    const open = [
      ...(can.edit ? ["fields", "items"] : []),
      ...(can.edit_classes ? ["classes"] : []),
    ];
    if (Object.keys(edits).some((part) => !open.includes(part)))
      setEdits(Object.fromEntries(Object.entries(edits).filter(([part]) => open.includes(part))));
  }, [can.edit, can.edit_classes, edits, setEdits]);
  const drafted = { ...typed, test, draftId, isFetching };
  const params = { path: { id: test.id } };

  const savedFields = { ...typedTest(test), instructions: typedInstructions(test) };
  const fields = useTestPart(
    "fields",
    savedFields,
    drafted,
    ({ instructions, ...value }, expected) =>
      api.PATCH("/api/online-tests/tests/{id}/", {
        params,
        body: {
          ...testBody(value),
          // Untouched ones stay as they are stored; the server refuses an empty document.
          ...(JSON.stringify(instructions) !== JSON.stringify(savedFields.instructions) && {
            instructions: isEmpty(instructions) ? null : instructions,
          }),
          expected,
        },
      }),
  );
  const items = useTestPart("items", typedItems(test), drafted, (value, expected) =>
    api.PUT("/api/online-tests/tests/{id}/items/", {
      params,
      body: {
        expected,
        items: value.map((item) => ({
          question_version: item.question_version,
          points: sentPoints(item.points),
        })),
      },
    }),
  );
  const classes = useTestPart("classes", typedClasses(test), drafted, (value, expected) =>
    api.PUT("/api/online-tests/tests/{id}/classes/", {
      params,
      body: {
        expected,
        classes: value.map(({ school_class, opens_at, closes_at }) => {
          const was = test.classes.find((c) => c.school_class === school_class);
          return {
            school_class,
            opens_at: sentTime(opens_at, was?.opens_at),
            closes_at: sentTime(closes_at, was?.closes_at),
          };
        }),
      },
    }),
  );
  const unsaved = !!typed.pending || [...openParts()].some((part) => typed.edits[part]);
  const last = test.steps.at(-1);
  const warning = test.status === "approved" ? APPROVAL_LOST : undefined;

  return (
    <>
      <PageHead
        // A title runs to 150 characters: at the usual size it would fill a phone.
        title={
          <span className="block text-3xl [overflow-wrap:anywhere] sm:text-4xl">{test.title}</span>
        }
        lead={`${test.subject_name} · ${gradeInText(test.grade_number)} · ${TEST_KINDS[test.kind]} · ${test.term_name} · ${test.author_name}`}
        art="gradebook"
      >
        <p role="status" className="mt-1 text-sm font-semibold">
          Trạng thái: {STATUSES[test.status]}
        </p>
        <TestActions
          test={test}
          fields={fields.value}
          items={items.value}
          unsaved={unsaved}
          isFetching={isFetching}
        />
      </PageHead>
      {test.status === "draft" && last?.comment && (
        <p className="max-w-3xl">
          <span className="font-semibold">{last.by_name} trả lại:</span> {last.comment}
        </p>
      )}
      {typed.pending && (
        <DraftBanner
          label="Bản nháp bài kiểm tra chưa lưu"
          disabled={false}
          onRestore={() => {
            typed.setEdits(typed.pending ?? {});
            typed.setPending(null);
          }}
          onDrop={() => typed.setPending(null)}
        >
          Còn thay đổi chưa lưu từ lần trước. Khôi phục hoặc bỏ để sửa tiếp.
        </DraftBanner>
      )}

      <Part id="fields" title="Thông tin">
        {can.edit ? (
          <div className="max-w-3xl">
            <PartForm
              part={fields}
              conflict="thông tin"
              saveLabel="Lưu thông tin"
              warning={warning}
            >
              <Fields test={test} part={fields} restoring={!!typed.pending} />
            </PartForm>
          </div>
        ) : (
          <p>
            {test.minutes} phút · {test.attempts} lần làm ·{" "}
            {test.shuffle_questions ? "có" : "không"} xáo trộn câu hỏi ·{" "}
            {test.shuffle_options ? "có" : "không"} xáo trộn phương án
          </p>
        )}
        {!can.edit && test.instructions && (
          <div className="grid gap-1">
            <p className="text-sm font-semibold">Lời dặn học sinh</p>
            <ContentView document={test.instructions} />
          </div>
        )}
      </Part>

      <Part id="items" title="Câu hỏi">
        {can.edit ? (
          <EditQuestions test={test} part={items} warning={warning} />
        ) : (
          <div className="grid max-w-3xl gap-4">
            <TestQuestions test={test} />
          </div>
        )}
      </Part>

      <Part id="classes" title="Các lớp">
        <div className="max-w-3xl">
          {can.edit_classes ? (
            <EditClasses test={test} part={classes} />
          ) : (
            <TestClasses test={test} />
          )}
        </div>
      </Part>

      {/* The server gives the answers to those alone who may have a file, without them too. */}
      {test.items.some((item) => item.answer !== null) && (
        <Downloads
          kinds={["test", "test_with_answers"]}
          of={{ id: test.id, stamp: test.version, queryKey: testQuery(test.id).queryKey }}
          unsaved={unsaved}
        />
      )}

      {test.status === "published" && (
        <Part id="attempts" title="Học sinh làm bài">
          <Button asChild variant="secondary" className="justify-self-start">
            <Link to="/tests/$testId/results" params={{ testId: String(test.id) }}>
              Kết quả và chấm bài
            </Link>
          </Button>
          <div className="grid max-w-3xl gap-6">
            <TestAttempts test={test.id} />
          </div>
        </Part>
      )}

      {test.steps.length > 0 && (
        <Part id="steps" title="Lịch sử">
          <ol className="grid gap-1 text-sm">
            {test.steps.map((step) => (
              <li key={step.at}>
                <span className="font-semibold">{stepName(step)}</span> · {step.by_name} ·{" "}
                <span className="tabular-nums">{sayTime(step.at)}</span>
                {step.comment && <p>{step.comment}</p>}
              </li>
            ))}
          </ol>
        </Part>
      )}
    </>
  );
}

function stepName({ from_status, to_status, comment }: OnlineTestDetail["steps"][number]) {
  if (to_status === "submitted") return "Nộp duyệt";
  if (to_status === "approved") return "Duyệt";
  if (to_status === "published") return "Phát hành";
  if (to_status === "withdrawn") return "Rút bài";
  if (comment) return "Trả lại";
  return from_status === "approved" ? "Sửa lại, bỏ phê duyệt" : "Lấy lại để sửa";
}

function Part({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`part-${id}`} className="grid gap-4">
      <h2 id={`part-${id}`} className="font-serif text-2xl font-bold">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Fields({
  test,
  part,
  restoring,
}: {
  test: OnlineTestDetail;
  part: TestPart<TypedFields>;
  restoring: boolean; // a draft is on offer
}) {
  const { terms } = useTeaching(test.subject);
  // Last year's copy keeps its term until another is chosen.
  const all = terms.some(([term]) => term === test.term)
    ? terms
    : [[test.term, test.term_name] as const, ...terms];
  const set = (change: Partial<TypedFields>) =>
    part.change((current) => ({ ...current, ...change }));
  return (
    <>
      <TestFields typed={part.value} onChange={set} error={part.save.error} terms={all} />
      {/* A fieldset does not stop an editor. */}
      <div inert={part.held} className="grid gap-2">
        <p className="text-sm font-semibold">Lời dặn học sinh</p>
        <ContentEditor
          // It reads its text once: opened again for a restored draft and for another version.
          key={`${restoring} ${part.draft?.expected ?? test.version}`}
          id="test-instructions"
          label="Lời dặn học sinh"
          noImages
          initial={part.value.instructions}
          error={fieldError(part.save.error, "test-instructions")}
          onChange={(instructions) => set({ instructions })}
        />
      </div>
    </>
  );
}
