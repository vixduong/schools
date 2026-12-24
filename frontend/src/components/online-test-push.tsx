import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { api } from "@/api/client";
import { GRADEBOOK_KEY, gradebookQuery, myGradebooksQuery } from "@/api/grades";
import { type ClassAttempts, type PushLine, type PushPreview, pushQuery } from "@/api/grading";
import { type OnlineTestDetail, TESTS_KEY } from "@/api/online-tests";
import { Field, FormError, formMessage } from "@/components/auth-page";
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
import { NativeSelect } from "@/components/ui/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { columnLabel, formatAverage } from "@/lib/grades";
import { BOOK_CLOSED, PushFailure, pushFailure } from "@/lib/grading";

/** The figures of a line: a tick is put on these, and is void once they are others. */
const figures = (line: PushLine) => [line.student, line.entry, line.result, line.value].join(":");

/** Puts a class's released results into a column of its gradebook, after showing what that does to
 * each student's cell. */
export function PushDialog({
  test,
  schoolClass: { school_class: id, school_class_name: name, grading },
  onPushed,
  onClose,
}: {
  test: OnlineTestDetail;
  schoolClass: ClassAttempts;
  onPushed: (left: PushPreview) => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const pushes = grading?.pushes ?? [];
  const last = pushes.toSorted((a, b) => a.at.localeCompare(b.at)).at(-1);
  const mine = useQuery(myGradebooksQuery);
  const pair = mine.data?.find((p) => p.subject === test.subject && p.school_class === id);
  const bookId = pair?.terms.find((t) => t.term === test.term)?.gradebook;
  const book = useQuery({ ...gradebookQuery(bookId ?? 0), enabled: !!bookId });
  const columns = book.data?.columns.filter((c) => c.kind === test.kind) ?? [];
  const [picked, setPicked] = useState<number>();
  const column =
    columns.find((c) => c.id === (picked ?? last?.column)) ??
    (columns.length === 1 ? columns[0] : undefined);
  const preview = useQuery({ ...pushQuery(test.id, id, column?.id ?? 0), enabled: !!column });
  const [ticked, setTicked] = useState<string[]>([]);

  const push = useMutation({
    mutationFn: async ({ students, gradebook, column: into }: PushPreview) => {
      const { data, response, error } = await api.POST(
        "/api/online-tests/tests/{id}/classes/{school_class}/push/",
        {
          params: { path: { id: test.id, school_class: id } },
          body: {
            gradebook,
            column: into,
            expected: students.map(({ student, entry, result }) => ({ student, entry, result })),
            replace: students
              .filter((l) => l.outcome === "differs" && ticked.includes(figures(l)))
              .map((l) => l.student),
          },
        },
      );
      if (!data) throw pushFailure(response.status, error);
      return data;
    },
    onSettled: (_, error, sent) => {
      // Refused, or the answer is lost: the old figures go, and nothing is sent before the new
      // ones are here.
      if (error)
        void queryClient.resetQueries({ queryKey: pushQuery(test.id, id, sent.column).queryKey });
      const read = Promise.all(
        [TESTS_KEY, GRADEBOOK_KEY].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
      return error ? undefined : read;
    },
  });
  const { isPending } = push;
  const changed = push.error instanceof PushFailure ? push.error.students : [];
  const lines = preview.data?.students ?? [];
  const writes = lines.filter(
    (l) => l.outcome === "write" || (l.outcome === "differs" && ticked.includes(figures(l))),
  ).length;
  const kept = lines.filter((l) => l.outcome === "differs" && !ticked.includes(figures(l))).length;
  const pushable = writes > 0 || lines.some((l) => l.outcome === "same");
  const twice = column && pushes.filter((p) => p.column !== column.id);

  let why: ReactNode;
  if (mine.isError || book.isError)
    why = (
      <p role="alert" className="text-destructive">
        Không tải được sổ điểm. Kiểm tra mạng rồi mở lại.
      </p>
    );
  else if (mine.data && !bookId)
    why = (
      <p>
        Lớp chưa mở sổ điểm môn {test.subject_name} của {test.term_name}. Mở sổ ở{" "}
        <Link to="/gradebook" className="underline underline-offset-4">
          Sổ điểm
        </Link>{" "}
        rồi quay lại.
      </p>
    );
  else if (!book.data) why = <p className="italic text-ink-3">Đang tải sổ điểm…</p>;
  else if (book.data.assessment === "comment_only")
    why = <p>Môn này đánh giá bằng nhận xét nên sổ không có cột điểm.</p>;
  else if (book.data.status !== "draft" || book.data.semester_locked || !book.data.can_enter)
    why = <p>{BOOK_CLOSED}</p>;

  return (
    <Dialog open onOpenChange={(open) => !open && !isPending && onClose()}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl [&>*]:min-w-0"
        showCloseButton={!isPending}
      >
        <DialogHeader>
          <DialogTitle>Đưa vào sổ điểm lớp {name}</DialogTitle>
          <DialogDescription>
            Kết quả được ghi như điểm bạn tự nhập. Công bố cột vẫn làm ở Sổ điểm.
          </DialogDescription>
        </DialogHeader>
        {why ?? (
          <>
            <div className="max-w-48">
              <Field id="push-column" label="Cột điểm">
                <NativeSelect
                  id="push-column"
                  value={column?.id ?? ""}
                  disabled={isPending}
                  onChange={(event) => {
                    push.reset(); // what was refused is of the other column
                    setTicked([]);
                    setPicked(Number(event.target.value));
                  }}
                >
                  {!column && <option value="">Chọn cột</option>}
                  {columns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {columnLabel(c)}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            </div>
            {column && !!twice?.length && (
              <p role="alert" className="font-semibold">
                Bài này đã được đưa vào {twice.map(columnLabel).join(", ")}. Ghi thêm vào{" "}
                {columnLabel(column)} thì một bài được tính nhiều lần.
              </p>
            )}
            <FormError message={formMessage(push.error)} />
            {column && preview.isPending && (
              <p className="italic text-ink-3">Đang tải bảng xem trước…</p>
            )}
            {column && preview.isError && !preview.data && (
              <p role="alert" className="text-destructive">
                Không tải được bảng xem trước nên chưa ghi được. Kiểm tra mạng rồi mở lại.
              </p>
            )}
            {preview.data && (
              <>
                <Preview
                  lines={lines}
                  ticked={ticked}
                  changed={changed}
                  disabled={isPending}
                  onTick={(line, on) =>
                    setTicked((now) =>
                      on ? [...now, figures(line)] : now.filter((t) => t !== figures(line)),
                    )
                  }
                />
                <p className="tabular-nums">
                  Sẽ ghi {writes} điểm
                  {kept > 0 && `, giữ ${kept} điểm đang khác trong sổ`}.
                </p>
              </>
            )}
          </>
        )}
        <DialogFooter>
          <Button variant="secondary" disabled={isPending} onClick={onClose}>
            Huỷ
          </Button>
          <Button
            disabled={!!why || !pushable || isPending}
            onClick={() =>
              preview.data &&
              push.mutate(preview.data, {
                onSuccess: (left) => {
                  onPushed(left);
                  onClose();
                },
              })
            }
          >
            {column ? `Ghi vào ${columnLabel(column)}` : "Ghi vào sổ"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const OUTCOMES: Record<Exclude<PushLine["outcome"], "differs">, string> = {
  write: "Ghi mới",
  same: "Đã giống",
  no_result: "Chưa có kết quả, bỏ qua",
  not_in_class: "Không còn trong lớp, bỏ qua",
};

/** What the book holds for a student now. */
function inBook({ entry, value, carried }: PushLine) {
  if (value === null) return entry === null ? "–" : "Đã xóa trong sổ";
  return formatAverage(value) + (carried ? " (từ trường cũ)" : "");
}

function Preview({
  lines,
  ticked,
  changed,
  disabled,
  onTick,
}: {
  lines: PushLine[];
  ticked: string[];
  changed: number[]; // the students a push was just refused for
  disabled: boolean;
  onTick: (line: PushLine, on: boolean) => void;
}) {
  return (
    <Table aria-label="Xem trước">
      <TableHeader>
        <TableRow>
          <TableHead>Học sinh</TableHead>
          <TableHead>Kết quả</TableHead>
          <TableHead>Trong sổ</TableHead>
          <TableHead>Khi ghi</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {lines.map((line) => {
          const id = `replace-${line.student}`;
          return (
            <TableRow key={line.student}>
              <TableCell className="[overflow-wrap:anywhere] whitespace-normal">
                {line.student_name}
                {changed.includes(line.student) && (
                  <span className="block font-semibold text-destructive">Vừa đổi</span>
                )}
              </TableCell>
              <TableCell className="font-semibold tabular-nums">
                {formatAverage(line.result) || "–"}
              </TableCell>
              <TableCell className="whitespace-normal tabular-nums">{inBook(line)}</TableCell>
              <TableCell className="whitespace-normal">
                {line.outcome !== "differs" ? (
                  OUTCOMES[line.outcome]
                ) : (
                  <span className="flex items-start gap-2">
                    <Checkbox
                      id={id}
                      className="mt-0.5"
                      aria-label={`Thay điểm của ${line.student_name}: ${inBook(line)} thành ${formatAverage(line.result)}`}
                      checked={ticked.includes(figures(line))}
                      disabled={disabled}
                      onCheckedChange={(on) => onTick(line, on === true)}
                    />
                    <label htmlFor={id}>Thay bằng {formatAverage(line.result)}</label>
                  </span>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
