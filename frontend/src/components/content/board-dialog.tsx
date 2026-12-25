import { useMutation } from "@tanstack/react-query";
import { ChevronDownIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { uploadFigure } from "@/api/content";
import {
  Field,
  FormError,
  fieldError,
  formMessage,
  invalidProps,
  useFocusRefused,
} from "@/components/auth-page";
import {
  AltField,
  NO_ALT,
  NOT_DRAWN,
  NumberField,
  SAVING,
} from "@/components/content/block-fields";
import { Frame, type NodeDialogProps } from "@/components/content/content-dialogs";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  type Board,
  type BoardColor,
  type BoardElement,
  boardFaults,
  type BoardKind,
  boardShape,
  MAX_ELEMENTS,
  PARENTS,
  slidersOf,
} from "@/lib/blocks";
import { MAX_EXPRESSION_LENGTH, RESERVED } from "@/lib/expressions";
import { FormFailure } from "@/lib/messages";

const BLANK: Board = { box: [-5, 5, 5, -5], axis: true, grid: false, elements: [] };
const KINDS: Record<BoardKind, { name: string; points?: number }> = {
  point: { name: "Điểm" },
  segment: { name: "Đoạn thẳng", points: 2 },
  line: { name: "Đường thẳng", points: 2 },
  vector: { name: "Vectơ", points: 2 },
  circle: { name: "Đường tròn", points: 2 },
  polygon: { name: "Đa giác", points: 3 },
  function: { name: "Đồ thị" },
  slider: { name: "Thanh trượt" },
  text: { name: "Chữ" },
};
const COLOR_NAMES: Record<BoardColor, string> = {
  ink: "Đen",
  muted: "Nâu",
  accent: "Tím",
  error: "Đỏ",
  success: "Xanh lá",
};
const PARENT_NAMES: Record<string, string> = {
  from: "Từ điểm",
  to: "Đến điểm",
  center: "Tâm",
  through: "Đi qua điểm",
};

/** The points and sliders an element is made of. */
const usedBy = (element: BoardElement): string[] =>
  element.kind === "polygon"
    ? element.points
    : element.kind === "function"
      ? (element.expression.match(/[A-Za-z][A-Za-z0-9]*/g) ?? [])
      : (PARENTS[element.kind] ?? []).map((key) => String(element[key as keyof BoardElement]));

const pointsOf = (board: Board) => board.elements.filter((e) => e.kind === "point");
const nameOf = ({ id, label }: BoardElement) => label.trim() || id;

/** "Đoạn thẳng AB", "Đồ thị (P)". */
function sayElement(element: BoardElement, board: Board): string {
  const named = (id: string) => {
    const point = board.elements.find((e) => e.id === id);
    return point ? nameOf(point) : "?";
  };
  const { name } = KINDS[element.kind];
  switch (element.kind) {
    case "point":
    case "slider":
      return `${name} ${nameOf(element)}`;
    case "text":
      return `${name} “${element.label}”`;
    case "function":
      return `${name} ${element.label.trim() || element.expression}`;
    case "circle":
      return `${name} tâm ${named(element.center)} qua ${named(element.through)}`;
    default:
      return `${name} ${usedBy(element).map(named).join("")}`;
  }
}

/** The first of the letters that is no element's yet, then with a number after it. */
function freshId(letters: string, board: Board): string {
  const used = new Set(board.elements.map((e) => e.id));
  for (let n = 0; ; n++)
    for (const letter of letters) {
      const id = `${letter}${n || ""}`;
      if (!used.has(id) && !RESERVED.has(id)) return id;
    }
}

function blankElement(kind: BoardKind, board: Board): BoardElement {
  const points = pointsOf(board).map((e) => e.id);
  const [last = "", before = ""] = points.toReversed();
  const [left, top, right, bottom] = board.box;
  const id = freshId(
    kind === "point" ? "ABCDEFGHIJKLMNOPQRSTUVWXYZ" : kind === "slider" ? "abcdkmnpqrst" : "h",
    board,
  );
  const common = { id, label: "", color: "ink" as const };
  switch (kind) {
    case "point":
      return { ...common, kind, label: id, x: points.length, y: points.length % 2 };
    case "text":
      return { ...common, kind, label: "Chữ", x: 0, y: 0 };
    case "circle":
      return { ...common, kind, center: before, through: last };
    case "polygon":
      return { ...common, kind, points: points.slice(-3) };
    case "function":
      return { ...common, kind, color: "accent", expression: "x" };
    case "slider": {
      const at = (from: number, to: number, part: number) =>
        Number((from + (to - from) * part).toPrecision(4));
      const y = at(top, bottom, 0.1 * (slidersOf(board).size + 1));
      const ends = { x1: at(left, right, 0.05), y1: y, x2: at(left, right, 0.3), y2: y };
      return { ...common, kind, label: id, color: "accent", ...ends, min: 0, start: 1, max: 5 };
    }
    default:
      return { ...common, kind, from: before, to: last };
  }
}

/** Points and sliders come first: what is made of them has to come after. */
const inOrder = (elements: BoardElement[]) => {
  const free = (e: BoardElement) => e.kind === "point" || e.kind === "slider";
  return [...elements.filter(free), ...elements.filter((e) => !free(e))];
};

/** A board: its elements, each with a form of its own, beside the picture of them as it will be. */
export function BoardDialog({ node, onDone, onClose, onClosed }: NodeDialogProps) {
  const [board, setBoard] = useState(node ? (node.attrs?.spec as Board) : BLANK);
  const [alt, setAlt] = useState(String(node?.attrs?.alt ?? ""));
  const [kind, setKind] = useState<BoardKind>("point");
  const [opened, setOpened] = useState<string | null>(null);
  const [kept, setKept] = useState<string>(); // why an element was not removed
  const [refused, setRefused] = useState<FormFailure | null>(null);
  const fields = useRef<HTMLDivElement>(null);

  const wrong = () => {
    const faults: Record<string, string> = {};
    for (const [place, words] of Object.entries(boardFaults(board)))
      faults[`board-${place}`] = words;
    if (board.elements.length === 0 && !board.axis && !board.grid)
      faults["board-kind"] = "Bảng chưa có gì. Thêm hình, trục hoặc lưới.";
    if (!alt.trim()) faults["board-alt"] = NO_ALT;
    return new FormFailure(undefined, faults);
  };
  const save = useMutation({
    mutationFn: async (spec: Board) => {
      let figure: string;
      try {
        figure = (await import("@/components/content/board-drawing")).boardFigure(spec);
      } catch {
        throw new FormFailure(NOT_DRAWN, {});
      }
      return uploadFigure(figure);
    },
  });
  useFocusRefused(fields, refused);
  // Once refused, a fault goes as soon as it is put right.
  const error = refused && wrong();

  const put = (elements: BoardElement[]) => setBoard({ ...board, elements });
  function add() {
    const made = blankElement(kind, board);
    put(inOrder([...board.elements, made]));
    setOpened(made.id);
  }
  function remove(element: BoardElement) {
    const user = board.elements.find((other) => usedBy(other).includes(element.id));
    if (user)
      return setKept(
        `${sayElement(element, board)} đang dùng trong ${sayElement(user, board)}. Xóa hình đó trước.`,
      );
    setKept(undefined);
    put(board.elements.filter((other) => other !== element));
  }

  return (
    <Frame
      title="Hình học và đồ thị"
      description="Thêm từng hình rồi điền số. Người không nhìn được hình sẽ nghe phần mô tả."
      submit={save.isPending ? SAVING : node ? "Sửa" : "Chèn"}
      pending={save.isPending}
      wide
      onSubmit={() => {
        const found = wrong();
        const places = Object.keys(found.fields);
        if (places.length) {
          const faulty = board.elements.find(({ id }) =>
            places.some((place) => place.startsWith(`board-${id}-`)),
          );
          if (faulty) setOpened(faulty.id);
          return setRefused(found);
        }
        setRefused(null);
        const attrs = { v: 1, spec: board, alt: alt.trim() };
        // Passed here: closed meanwhile, the picture goes nowhere.
        save.mutate(board, {
          onSuccess: (snapshot) => onDone({ type: "board", attrs: { ...attrs, snapshot } }),
        });
      }}
      onClose={onClose}
      onClosed={onClosed}
    >
      <fieldset disabled={save.isPending} className="grid min-w-0 gap-4">
        <div ref={fields} className="grid min-w-0 gap-6 md:grid-cols-2 md:items-start">
          <Picture board={board} />
          <div className="grid min-w-0 gap-4">
            <ul className="grid min-w-0 divide-y divide-border border-y border-border empty:hidden">
              {board.elements.map((element) => {
                const said = sayElement(element, board);
                const open = opened === element.id;
                const at = `board-${element.id}`;
                const faulty =
                  !!error && Object.keys(error.fields).some((place) => place.startsWith(`${at}-`));
                return (
                  <li key={element.id} className="grid min-w-0 gap-3 py-1">
                    <div className="flex min-w-0 items-center justify-between gap-3">
                      <button
                        type="button"
                        aria-expanded={open}
                        className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md text-left text-sm font-semibold hover:bg-secondary"
                        onClick={() => setOpened(open ? null : element.id)}
                      >
                        <ChevronDownIcon
                          aria-hidden="true"
                          className={open ? "size-4 shrink-0 rotate-180" : "size-4 shrink-0"}
                        />
                        <span className="min-w-0 [overflow-wrap:anywhere]">{said}</span>
                        {faulty && !open && (
                          <span className="shrink-0 font-normal text-destructive">cần sửa</span>
                        )}
                      </button>
                      <Button
                        type="button"
                        variant="quiet"
                        aria-label={`Xóa ${said}`}
                        onClick={() => remove(element)}
                      >
                        Xóa
                      </Button>
                    </div>
                    {open && (
                      <ElementFields
                        at={at}
                        element={element}
                        board={board}
                        error={error}
                        onChange={(next) =>
                          put(board.elements.map((other) => (other === element ? next : other)))
                        }
                      />
                    )}
                  </li>
                );
              })}
            </ul>
            <FormError message={kept} />
            <Field id="board-kind" label="Loại hình" error={fieldError(error, "board-kind")}>
              <div className="flex gap-2">
                <NativeSelect
                  id="board-kind"
                  value={kind}
                  onChange={(event) => setKind(event.target.value as BoardKind)}
                  {...invalidProps(error, "board-kind")}
                >
                  {Object.entries(KINDS).map(([value, { name, points = 0 }]) => {
                    const lacking = pointsOf(board).length < points;
                    return (
                      <option key={value} value={value} disabled={lacking}>
                        {lacking ? `${name} (cần ${points} điểm)` : name}
                      </option>
                    );
                  })}
                </NativeSelect>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={
                    board.elements.length >= MAX_ELEMENTS ||
                    pointsOf(board).length < (KINDS[kind].points ?? 0)
                  }
                  onClick={add}
                >
                  Thêm
                </Button>
              </div>
            </Field>
            <Box board={board} error={error} onChange={(box) => setBoard({ ...board, box })} />
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              {(
                [
                  ["axis", "Trục tọa độ"],
                  ["grid", "Lưới"],
                ] as const
              ).map(([key, name]) => (
                <label
                  key={key}
                  htmlFor={`board-${key}`}
                  className="flex items-center gap-2 text-sm"
                >
                  <Checkbox
                    id={`board-${key}`}
                    checked={board[key]}
                    onCheckedChange={(checked) => setBoard({ ...board, [key]: checked === true })}
                  />
                  {name}
                </label>
              ))}
            </div>
            <AltField id="board-alt" value={alt} error={error} onChange={setAlt} />
          </div>
        </div>
        <FormError message={formMessage(save.error)} />
      </fieldset>
    </Frame>
  );
}

/** The board as it was when it was last right, drawn as it is saved. */
function Picture({ board }: { board: Board }) {
  const right = Object.keys(boardFaults(board)).length === 0;
  const [shown, setShown] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!right) return;
    let away = false;
    import("@/components/content/board-drawing")
      .then(({ boardFigure }) => {
        if (away) return;
        setShown(`data:image/svg+xml,${encodeURIComponent(boardFigure(board))}`);
        setFailed(false);
      })
      .catch(() => away || setFailed(true));
    return () => {
      away = true;
    };
  }, [board, right]);
  return (
    <div className="grid gap-2 md:sticky md:top-0">
      <div
        className="block-live w-full max-w-160"
        style={{ aspectRatio: right ? boardShape(board.box) : undefined }}
      >
        {shown && <img src={shown} alt="Hình đang vẽ" className="w-full" />}
      </div>
      {!right && <p className="text-sm text-ink-2">Hình chưa vẽ lại: có chỗ chưa điền đúng.</p>}
      {failed && <FormError message={NOT_DRAWN} />}
    </div>
  );
}

const Pair = ({ children }: { children: ReactNode }) => (
  <div className="grid min-w-0 grid-cols-2 items-start gap-3">{children}</div>
);

function Box({
  board: { box },
  error,
  onChange,
}: {
  board: Board;
  error: Error | null;
  onChange: (box: Board["box"]) => void;
}) {
  const wrong = fieldError(error, "board-box");
  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="mb-1 text-sm font-semibold">Vùng nhìn thấy</legend>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(
          [
            ["x từ", 0],
            ["x đến", 2],
            ["y từ", 3],
            ["y đến", 1],
          ] as const
        ).map(([name, side]) => (
          <NumberField
            key={name}
            id={`board-box-${side}`}
            label={name}
            value={box[side]}
            error={null}
            onChange={(value) => onChange(box.with(side, value) as Board["box"])}
          />
        ))}
      </div>
      <FormError message={wrong} />
    </fieldset>
  );
}

function ElementFields({
  at,
  element,
  board,
  error,
  onChange,
}: {
  at: string;
  element: BoardElement;
  board: Board;
  error: Error | null;
  onChange: (element: BoardElement) => void;
}) {
  const set = (key: string, value: unknown) =>
    onChange({ ...element, [key]: value } as BoardElement);
  const first = useRef<HTMLDivElement>(null);
  // Opened by a press, it is the next thing to fill in.
  useEffect(() => {
    const form = first.current;
    const next = form?.querySelector("[aria-invalid=true]") ?? form?.querySelector("input, select");
    (next as HTMLElement | null | undefined)?.focus();
  }, []);
  const values = element as unknown as Record<string, number | string>;
  const number = (key: string, label: string) => (
    <NumberField
      id={`${at}-${key}`}
      label={label}
      value={values[key] as number}
      error={error}
      onChange={(value) => set(key, value)}
    />
  );
  const points = pointsOf(board);
  return (
    <div
      ref={first}
      role="group"
      aria-label={sayElement(element, board)}
      className="grid gap-3 pb-3"
    >
      <Pair>
        <Field
          id={`${at}-label`}
          label={element.kind === "text" ? "Chữ" : "Tên trên hình"}
          error={fieldError(error, `${at}-label`)}
        >
          <Input
            id={`${at}-label`}
            autoComplete="off"
            value={element.label}
            onChange={(event) => set("label", event.target.value)}
            {...invalidProps(error, `${at}-label`)}
          />
        </Field>
        <Field id={`${at}-color`} label="Màu">
          <NativeSelect
            id={`${at}-color`}
            value={element.color}
            onChange={(event) => set("color", event.target.value)}
          >
            {Object.entries(COLOR_NAMES).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </NativeSelect>
        </Field>
      </Pair>
      {(element.kind === "point" || element.kind === "text") && (
        <Pair>
          {number("x", "x")}
          {number("y", "y")}
        </Pair>
      )}
      {PARENTS[element.kind] && (
        <Pair>
          {PARENTS[element.kind]?.map((key) => (
            <Field
              key={key}
              id={`${at}-${key}`}
              label={PARENT_NAMES[key] ?? ""}
              error={fieldError(error, `${at}-${key}`)}
            >
              <NativeSelect
                id={`${at}-${key}`}
                value={String(values[key])}
                onChange={(event) => set(key, event.target.value)}
                {...invalidProps(error, `${at}-${key}`)}
              >
                {points.map((point) => (
                  <option key={point.id} value={point.id}>
                    {nameOf(point)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          ))}
        </Pair>
      )}
      {element.kind === "polygon" && (
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-semibold">Các đỉnh, theo thứ tự chọn</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {points.map((point) => {
              const place = element.points.indexOf(point.id);
              return (
                <label
                  key={point.id}
                  htmlFor={`${at}-points-${point.id}`}
                  className="flex items-center gap-2 text-sm"
                >
                  <Checkbox
                    id={`${at}-points-${point.id}`}
                    checked={place >= 0}
                    onCheckedChange={(checked) =>
                      set(
                        "points",
                        checked === true
                          ? [...element.points, point.id]
                          : element.points.filter((id) => id !== point.id),
                      )
                    }
                    {...invalidProps(error, `${at}-points`)}
                  />
                  {nameOf(point)}
                  {place >= 0 && <span className="text-ink-3">({place + 1})</span>}
                </label>
              );
            })}
          </div>
          {fieldError(error, `${at}-points`) && (
            <p id={`${at}-points-error`} className="text-sm text-destructive">
              {fieldError(error, `${at}-points`)}
            </p>
          )}
        </fieldset>
      )}
      {element.kind === "function" && (
        <>
          <Field
            id={`${at}-expression`}
            label="Công thức hàm số: y ="
            error={fieldError(error, `${at}-expression`)}
          >
            <Input
              id={`${at}-expression`}
              className="font-mono"
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              maxLength={MAX_EXPRESSION_LENGTH}
              value={element.expression}
              onChange={(event) => set("expression", event.target.value)}
              {...invalidProps(error, `${at}-expression`)}
            />
          </Field>
          <p className="text-sm text-ink-3">
            Viết x, số (0.5), + - * / ^ và ngoặc: 2*x^2 - 1. Hàm có sẵn: sin, cos, tan, sqrt, abs,
            ln, log, exp.
            {slidersOf(board).size > 0 &&
              ` Thanh trượt dùng được: ${[...slidersOf(board)].join(", ")}.`}
          </p>
        </>
      )}
      {element.kind === "slider" && (
        <>
          <div className="grid grid-cols-3 items-start gap-3">
            {number("min", "Nhỏ nhất")}
            {number("start", "Lúc đầu")}
            {number("max", "Lớn nhất")}
          </div>
          <Pair>
            {number("x1", "Đầu trái: x")}
            {number("y1", "Đầu trái: y")}
            {number("x2", "Đầu phải: x")}
            {number("y2", "Đầu phải: y")}
          </Pair>
          <p className="text-sm text-ink-3">
            Trong công thức hàm số, viết <span className="font-mono">{element.id}</span>.
          </p>
        </>
      )}
    </div>
  );
}
