import { type QueryKey, useIsFetching, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import type { Growth } from "@/api/preschool";
import {
  FormError,
  fieldError,
  formMessage,
  Field,
  invalidProps,
  useFocusRefused,
} from "@/components/auth-page";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { viDate } from "@/lib/attendance";
import { useUnkeptText } from "@/lib/drafts";
import {
  FIGURES,
  type Figures,
  farText,
  figuresOf,
  figuresText,
  figureText,
  growthFailure,
  isMeasured,
  lastBefore,
  problemsOf,
  typedOf,
} from "@/lib/growth";
import { FormFailure } from "@/lib/messages";
import { useFocusBack } from "@/lib/use-focus-back";

const HEADING = "growth-title";
const QUESTION = "growth-question";
const rowOf = (row: Growth) => `growth-${row.on}`;

/** A child's height and weight over time: two lines, and every figure of them in a table. The app
 * says nothing of what the figures mean. */
export function GrowthSection({
  growth,
  onCorrect,
}: {
  growth: Growth[];
  onCorrect?: (row: Growth) => void;
}) {
  const measured = growth.filter(isMeasured);
  return (
    <section aria-labelledby={HEADING} className="mt-8 grid max-w-3xl gap-3">
      <h2 id={HEADING} tabIndex={-1} className="font-serif text-2xl font-bold outline-none">
        Chiều cao và cân nặng
      </h2>
      {growth.length === 0 && <p className="italic text-ink-3">Chưa có lần đo nào.</p>}
      {measured.length > 1 && (
        <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
          {FIGURES.map(({ name, what, unit, span }) => (
            <Line
              key={name}
              what={what}
              unit={unit}
              span={span}
              points={measured.map((row) => ({ on: row.on, figure: row[name] ?? "" }))}
            />
          ))}
        </div>
      )}
      {growth.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Ngày đo</TableHead>
              {FIGURES.map(({ name, what, unit }) => (
                <TableHead key={name} className="text-right whitespace-normal">
                  {what} ({unit})
                </TableHead>
              ))}
              {onCorrect && (
                <TableHead>
                  <span className="sr-only">Sửa</span>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {[...growth].reverse().map((row) => (
              <TableRow key={row.id} id={rowOf(row)}>
                <TableCell className="whitespace-normal">
                  <span className="font-semibold tabular-nums">{viDate(row.on)}</span>
                  <br />
                  <span className="text-ink-3">
                    {row.by_name} ghi{row.corrected && " · Đã sửa lại"}
                  </span>
                </TableCell>
                {isMeasured(row) ? (
                  FIGURES.map(({ name }) => (
                    <TableCell key={name} className="text-right text-base tabular-nums">
                      {figureText(row[name])}
                    </TableCell>
                  ))
                ) : (
                  <TableCell colSpan={2} className="text-right whitespace-normal italic">
                    Đã bỏ số đo: ngày này không đo
                  </TableCell>
                )}
                {onCorrect && (
                  <TableCell className="text-right">
                    <Button
                      variant="quiet"
                      className="max-sm:h-11"
                      aria-label={`Sửa số đo ngày ${viDate(row.on)}`}
                      onClick={() => onCorrect(row)}
                    >
                      Sửa
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

const [WIDTH, HEIGHT, EDGE] = [320, 120, 24];

/** One figure over time. The days lie as far apart as they are; the scale runs over what was
 * measured, and over `span` at least: a change of 200 g is not drawn as a steep one. */
function Line({
  what,
  unit,
  span,
  points,
}: {
  what: string;
  unit: string;
  span: number;
  points: { on: string; figure: string }[];
}) {
  const days = points.map(({ on }) => Date.parse(on));
  const values = points.map(({ figure }) => Number(figure));
  const [from, to] = [Math.min(...days), Math.max(...days)];
  const [least, most] = [Math.min(...values), Math.max(...values)];
  const [middle, range] = [(least + most) / 2, Math.max(most - least, span)];
  const at = points.map((_, n) => ({
    x: EDGE + ((days[n]! - from) / (to - from)) * (WIDTH - 2 * EDGE),
    y: HEIGHT / 2 - ((values[n]! - middle) / range) * (HEIGHT - 2 * EDGE),
  }));
  const [first, last] = [points[0]!, points[points.length - 1]!];
  const said = ({ on, figure }: typeof first) => `${figureText(figure)} ${unit} (${viDate(on)})`;
  return (
    <figure className="grid gap-1 text-sm">
      <figcaption>
        <span className="font-semibold">{what}</span> ({unit}), trong khoảng{" "}
        {figureText(least.toFixed(1))} – {figureText(most.toFixed(1))}
      </figcaption>
      <svg
        role="img"
        aria-label={`${what} từ ${said(first)} đến ${said(last)}, ${points.length} lần đo`}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="w-full border-b border-border"
      >
        <polyline
          points={at.map(({ x, y }) => `${x},${y}`).join(" ")}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinejoin="round"
        />
        {at.map(({ x, y }) => (
          <circle key={x} cx={x} cy={y} r={3.5} fill="currentColor" />
        ))}
      </svg>
      <p aria-hidden="true" className="flex justify-between text-ink-3 tabular-nums">
        <span>{viDate(first.on)}</span>
        <span>{viDate(last.on)}</span>
      </p>
    </figure>
  );
}

/** A question that stands above the button, whose words then change: not an error. It is given the
 * focus as it is asked, by who asks it. */
export function Question({ id, children }: { id: string; children: string }) {
  return (
    <p
      id={id}
      role="alert"
      tabIndex={-1}
      className="border-l-2 border-foreground pl-3 text-sm font-semibold outline-none"
    >
      {children}
    </p>
  );
}

/** Puts the measurement of one day right, or takes it back. */
export function GrowthDialog({
  child,
  row,
  growth,
  queryKey,
  onClose,
}: {
  child: { id: number; name: string };
  row: Growth;
  /** All of the child's, as last read. */
  growth: Growth[];
  /** Of the query that holds them as `growth`. */
  queryKey: QueryKey;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const form = useRef<HTMLFormElement>(null);
  const start = typedOf(row);
  const [typed, setTyped] = useState(start);
  const [was, setWas] = useState(isMeasured(row)); // measured at all on that day
  const figures: Figures = was ? figuresOf(typed) : { height_cm: null, weight_kg: null };
  const same = (a: Figures, b: Figures) => figuresText(a) === figuresText(b);
  const mayGo = useUnkeptText(
    was !== isMeasured(row) || FIGURES.some(({ name }) => typed[name] !== start[name]),
    "Những gì đã nhập chưa được lưu. Bỏ đi?",
  );
  const [asked, setAsked] = useState<{ about: string }>(); // a new one each time it is asked
  const before = lastBefore(growth, row.on);
  const far = was && before && farText(before, figures, row.on);
  const question = asked?.about === figuresText(figures) ? far : undefined;
  useEffect(() => {
    // Not the button nor a field: there a second Enter would pass the question.
    if (asked) document.getElementById(QUESTION)?.focus();
  }, [asked]);

  const save = useMutation({
    mutationFn: async () => {
      const { data, response, error } = await api.POST("/api/preschool/students/{id}/growth/", {
        params: { path: { id: child.id } },
        body: { on: row.on, ...figures, corrects: row.id } as Growth & { corrects: number },
      });
      if (!data) throw growthFailure(response.status, error);
      return data;
    },
    onSuccess: (created) => {
      queryClient.setQueryData<{ growth: Growth[] }>(
        queryKey,
        (read) =>
          read && {
            ...read,
            growth: read.growth.map((one) => (one.id === row.id ? created : one)),
          },
        { updatedAt: queryClient.getQueryState(queryKey)?.dataUpdatedAt },
      );
      onClose();
    },
    onSettled: () => {
      queryClient.removeQueries({ queryKey: ["preschool", "growth"] }); // the class's
      void queryClient.invalidateQueries({ queryKey });
    },
  });
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const busy = save.isPending || (save.isError && reading);
  /** Another one than was on the screen: by this dialog, or by a colleague. */
  const other = growth.find((one) => one.on === row.on && one.id !== row.id);
  const saved =
    save.isError && !(save.error instanceof FormFailure) && !!other && same(other, figures);
  useEffect(() => {
    if (saved) onClose();
  }, [saved, onClose]);
  /** What is typed is no measurement: said here, without a request. */
  const [wrong, setWrong] = useState<FormFailure>();
  const refused = wrong ?? save.error;
  useFocusRefused(form, refused);

  function submit() {
    if (busy || other) return;
    const problems = was ? problemsOf(typed) : {};
    if (was && !figures.height_cm && !figures.weight_kg)
      problems.height_cm = "Nhập cả chiều cao và cân nặng.";
    if (Object.keys(problems).length) return setWrong(new FormFailure(undefined, problems));
    setWrong(undefined);
    if (far && !question) {
      save.reset();
      setAsked({ about: figuresText(figures) });
    } else save.mutate();
  }
  const warning =
    other && !saved && !save.isPending
      ? "Người khác đã sửa số đo này. Đóng lại để xem bản mới."
      : undefined;
  const focusBack = useFocusBack(rowOf(row), HEADING);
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
            submit();
          }}
        >
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">Sửa số đo của {child.name}</DialogTitle>
            <DialogDescription>
              Ngày {viDate(row.on)}, đang ghi: {isMeasured(row) ? figuresText(row) : "không đo"}.
              Phụ huynh thấy ngay khi lưu, kèm chữ đã sửa lại.
            </DialogDescription>
          </DialogHeader>
          <LevelRadios
            label="Có đo không"
            name="was-measured"
            options={[
              { value: "yes", label: "Có đo" },
              { value: "no", label: "Không đo, ghi nhầm" },
            ]}
            value={was ? "yes" : "no"}
            disabled={busy}
            onChange={(value) => setWas(value === "yes")}
          />
          {was && (
            <div className="grid grid-cols-2 items-start gap-4">
              {FIGURES.map(({ name, what, unit }) => (
                <Field
                  key={name}
                  id={name}
                  label={`${what} (${unit})`}
                  error={fieldError(refused, name)}
                >
                  <Input
                    id={name}
                    inputMode="decimal"
                    autoComplete="off"
                    className="tabular-nums max-sm:h-11"
                    value={typed[name]}
                    disabled={busy}
                    onChange={(event) => setTyped({ ...typed, [name]: event.target.value })}
                    {...invalidProps(refused, name)}
                  />
                </Field>
              ))}
            </div>
          )}
          {question && <Question id={QUESTION}>{question}</Question>}
          <FormError message={warning ?? (saved ? undefined : formMessage(refused))} />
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
              disabled={busy || !!other || (was === isMeasured(row) && same(figures, row))}
              // The second press of a double click is no answer to the question.
              onClick={(event) => event.detail > 1 && event.preventDefault()}
            >
              {question ? "Số đo đúng, lưu" : "Lưu, phụ huynh thấy ngay"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
