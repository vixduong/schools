import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { type SubmitEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { api } from "@/api/client";
import { meQuery } from "@/api/queries";
import { type RatingLevel, type RatingScheme, ratingSchemesQuery } from "@/api/results";
import {
  Field,
  FormError,
  fieldError,
  formMessage,
  invalidProps,
  useFocusRefused,
} from "@/components/auth-page";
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
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { reach } from "@/lib/capabilities";
import { CONDUCT_LEVELS, conductLabel } from "@/lib/conduct";
import { parseScore } from "@/lib/grades";
import { FormFailure, refusal } from "@/lib/messages";

export const Route = createFileRoute("/_app/setup/rating-schemes")({ component: Screen });

const TITLE = "Xếp loại nội bộ";
const PERIOD: Record<RatingScheme["period"], string> = { semester: "Học kỳ", year: "Cả năm" };
const MAX_LEVELS = 10;

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const access = reach(me, "school.configure");
  if (!access) {
    return (
      <section>
        <PageHead
          title={TITLE}
          lead="Bạn không có quyền xem các bộ xếp loại của trường."
          art="gradebook"
        />
      </section>
    );
  }
  return <Schemes canEdit={access === "write"} />;
}

function Schemes({ canEdit }: { canEdit: boolean }) {
  const schemes = useQuery(ratingSchemesQuery);
  // Those in use first; each group keeps the server's order, by name.
  const listed = [...(schemes.data ?? [])].sort(
    (a, b) => Number(b.is_active) - Number(a.is_active),
  );
  return (
    <section className="grid gap-8">
      <PageHead
        title={TITLE}
        lead="Bộ xếp loại riêng của trường (khen thưởng, học bổng), không ghi vào học bạ. Trang này chỉ hiện quy tắc; kết quả do ban giám hiệu và giáo viên chủ nhiệm xem ở kết quả lớp."
        art="gradebook"
      />
      {schemes.isError && (
        <p role="alert" className="text-destructive">
          Không tải được dữ liệu. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {schemes.isPending && <p className="italic text-ink-3">Đang tải…</p>}
      {schemes.data?.length === 0 && <p className="italic text-ink-3">Chưa có bộ xếp loại nào.</p>}
      {listed.length > 0 && (
        <ul className="grid max-w-2xl divide-y divide-border border-y border-border">
          {listed.map((scheme) => (
            <Scheme key={scheme.id} scheme={scheme} canEdit={canEdit} />
          ))}
        </ul>
      )}
      {canEdit && <NewScheme />}
    </section>
  );
}

/** A score as a condition reads it: 7,0. */
const score = (value: number) => value.toFixed(1).replace(".", ",");

/** A level's conditions in words; 0 is a condition, null is none. */
function conditions(level: RatingLevel): string {
  const { every_scored_at_least: every, scored_at_least: some, conduct_min: conduct } = level;
  const comments = level.comment_subjects_not_passed_max;
  const text = [
    every !== null && `mọi môn chấm điểm từ ${score(every)}`,
    some && `ít nhất ${some.subjects} môn chấm điểm từ ${score(some.score)}`,
    comments === 0 && "không môn nhận xét nào Chưa đạt",
    !!comments && `môn nhận xét Chưa đạt nhiều nhất ${comments}`,
    conduct && `rèn luyện từ ${conductLabel(conduct)}`,
  ]
    .filter(Boolean)
    .join("; ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function Scheme({ scheme, canEdit }: { scheme: RatingScheme; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const stop = useMutation({
    mutationFn: async () => {
      const { response } = await api.PATCH("/api/setup/rating-schemes/{id}/", {
        params: { path: { id: scheme.id } },
        body: { is_active: false },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ratingSchemesQuery.queryKey });
      setAsking(false);
    },
  });
  const close = () => {
    setAsking(false);
    stop.reset();
  };

  return (
    <li className="grid gap-2 py-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2
            ref={heading}
            tabIndex={-1}
            className="font-serif text-2xl leading-tight font-bold wrap-anywhere"
          >
            {scheme.name}
          </h2>
          <p className="text-sm text-ink-3">
            {PERIOD[scheme.period]} · {scheme.is_active ? "Đang dùng" : "Đã ngừng dùng"}
          </p>
        </div>
        {canEdit && scheme.is_active && (
          <Button
            ref={button}
            variant="secondary"
            aria-haspopup="dialog"
            aria-label={`Ngừng dùng ${scheme.name}`}
            onClick={() => setAsking(true)}
          >
            Ngừng dùng
          </Button>
        )}
      </div>
      <ol className="grid gap-1 text-sm">
        {scheme.levels.map((level) => (
          <li key={level.name} className="wrap-anywhere">
            <span className="font-semibold">{level.name}</span>: {conditions(level)}
          </li>
        ))}
      </ol>
      {/* A request in flight cannot be called back, so nothing offers to. */}
      <Dialog open={asking} onOpenChange={(to) => !to && !stop.isPending && close()}>
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
          showCloseButton={false}
          // No trigger element for Radix to return to; after the stop the button is gone.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (button.current ?? heading.current)?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">Ngừng dùng “{scheme.name}”?</DialogTitle>
            <DialogDescription>
              Kết quả theo bộ này sẽ không còn hiện ở các lớp. Muốn dùng lại thì thêm một bộ mới.
            </DialogDescription>
          </DialogHeader>
          <FormError
            message={stop.isError ? "Chưa ngừng được. Kiểm tra mạng rồi thử lại." : undefined}
          />
          <DialogFooter>
            <Button variant="secondary" disabled={stop.isPending} onClick={close}>
              Hủy
            </Button>
            <Button variant="destructive" disabled={stop.isPending} onClick={() => stop.mutate()}>
              Ngừng dùng
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </li>
  );
}

/** A level as typed: every condition a text, blank for none. */
const blankLevel = () => ({
  key: crypto.randomUUID(),
  name: "",
  every: "",
  subjects: "",
  score: "",
  comments: "",
  conduct: "",
});
type Draft = ReturnType<typeof blankLevel>;

/** Blank is no condition. What is not a number goes as typed, for the server to refuse at its
 * field: `NaN` would be sent as null, silently dropping the condition. */
function asNumber(text: string): number | null {
  const parsed = parseScore(text);
  if (parsed.kind === "clear") return null;
  return parsed.kind === "value" ? parsed.value : (text as unknown as number);
}

function toLevel(draft: Draft): RatingLevel {
  const subjects = asNumber(draft.subjects);
  const least = asNumber(draft.score);
  return {
    name: draft.name,
    every_scored_at_least: asNumber(draft.every),
    // Half a pair is sent too: the server names the empty half.
    scored_at_least:
      subjects === null && least === null
        ? null
        : ({ subjects, score: least } as RatingLevel["scored_at_least"]),
    comment_subjects_not_passed_max: asNumber(draft.comments),
    conduct_min: (draft.conduct || null) as RatingLevel["conduct_min"],
  };
}

const SCORE = "Nhập điểm từ 0 đến 10, tối đa một chữ số thập phân.";
const LEVEL_PROBLEM: Record<string, string> = {
  name: "Cần nhập tên mức, tối đa 100 ký tự.",
  every_scored_at_least: SCORE,
  subjects: "Nhập số môn từ 1 đến 30.",
  score: SCORE,
  comment_subjects_not_passed_max: "Nhập số từ 0 đến 30.",
  conduct_min: "Chọn lại mức rèn luyện.",
};

type Refused = {
  name?: string[];
  constraint?: string[];
  // By the level's position; `scored_at_least` nests its two fields.
  levels?: Record<string, Record<string, string[] | Record<string, string[]>>>;
};

/** A refused scheme in Vietnamese, each problem keyed by the id of its input. */
function schemeFailure(status: number, body: unknown): Error {
  const generic = "Không thêm được bộ này. Tải lại trang rồi thử lại.";
  if (status !== 400) return refusal(status, body, generic);
  const refused = body as Refused;
  const fields: Record<string, string> = {};
  if (refused.name) fields.name = "Cần nhập tên bộ, tối đa 100 ký tự.";
  if (refused.constraint?.includes("ratingscheme_active_name_key"))
    fields.name = "Đang có một bộ khác dùng tên này.";
  for (const [position, problems] of Object.entries(refused.levels ?? {})) {
    if (!/^\d+$/.test(position)) continue;
    const at = (field: string, message = LEVEL_PROBLEM[field]) => {
      if (message) fields[`level-${position}-${field}`] = message;
    };
    for (const [field, found] of Object.entries(problems)) {
      if (field === "non_field_errors")
        // No condition at all: said at the first one.
        at("every_scored_at_least", "Mức này cần ít nhất một điều kiện.");
      else if (field === "scored_at_least") Object.keys(found).forEach((half) => at(half));
      else if (field === "name" && (found as string[]).includes("duplicate"))
        at("name", "Đã có mức trùng tên ở trên.");
      else at(field);
    }
  }
  return new FormFailure(Object.keys(fields).length ? undefined : generic, fields);
}

function NewScheme() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [period, setPeriod] = useState<RatingScheme["period"]>("semester");
  const [levels, setLevels] = useState(() => [blankLevel()]);
  const form = useRef<HTMLFormElement>(null);
  const addLevel = useRef<HTMLButtonElement>(null);
  const save = useMutation({
    mutationFn: async () => {
      const { data, response, error } = await api.POST("/api/setup/rating-schemes/", {
        // `id` is read-only: the schema keeps it in the request type, the server ignores it.
        body: { name, period, levels: levels.map(toLevel) } as RatingScheme,
      });
      if (!data) throw schemeFailure(response.status, error);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ratingSchemesQuery.queryKey });
      setName("");
      setPeriod("semester");
      setLevels([blankLevel()]);
    },
  });
  useFocusRefused(form, save.error);

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    save.mutate();
  }
  function add() {
    flushSync(() => setLevels([...levels, blankLevel()]));
    form.current?.querySelector<HTMLElement>(`#level-${levels.length}-name`)?.focus();
  }
  function remove(key: string) {
    // Errors are keyed by position: they would move to another level.
    save.reset();
    flushSync(() => setLevels(levels.filter((l) => l.key !== key)));
    addLevel.current?.focus();
  }

  return (
    <form
      ref={form}
      onSubmit={submit}
      aria-labelledby="new-scheme"
      className="grid max-w-2xl gap-4"
    >
      <div>
        <h2 id="new-scheme" className="font-serif text-2xl font-bold">
          Thêm bộ mới
        </h2>
        <p className="text-sm text-ink-3">
          Bộ đã thêm không sửa được: muốn đổi thì ngừng dùng rồi thêm bộ mới. Ô để trống là không
          đặt điều kiện đó.
        </p>
      </div>
      {/* A level removed or a word typed during the save would not be in what was sent. */}
      <fieldset disabled={save.isPending} className="contents">
        <div className="grid items-start gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
          <Field id="name" label="Tên bộ" error={fieldError(save.error, "name")}>
            <Input
              id="name"
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
              {...invalidProps(save.error, "name")}
            />
          </Field>
          <Field id="period" label="Xếp theo">
            <NativeSelect
              id="period"
              value={period}
              onChange={(e) => setPeriod(e.target.value as RatingScheme["period"])}
            >
              {Object.entries(PERIOD).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </NativeSelect>
          </Field>
        </div>
        <p className="text-sm text-ink-3">
          Từ 1 đến {MAX_LEVELS} mức, mức cao nhất đứng trước. Học sinh được xếp vào mức đầu tiên đạt
          đủ điều kiện.
        </p>
        {levels.map((level, i) => (
          <LevelFields
            key={level.key}
            position={i}
            level={level}
            error={save.error}
            onChange={(changed) =>
              setLevels(levels.map((l) => (l.key === level.key ? { ...l, ...changed } : l)))
            }
            onRemove={levels.length > 1 ? () => remove(level.key) : undefined}
          />
        ))}
        <Button
          ref={addLevel}
          type="button"
          variant="secondary"
          className="justify-self-start"
          disabled={levels.length >= MAX_LEVELS}
          onClick={add}
        >
          Thêm mức
        </Button>
      </fieldset>
      <FormError message={formMessage(save.error)} />
      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <Button type="submit" disabled={save.isPending}>
          Thêm bộ xếp loại
        </Button>
        {save.isSuccess && name === "" && (
          <p role="status" className="text-sm italic text-ink-3">
            Đã thêm bộ xếp loại.
          </p>
        )}
      </div>
    </form>
  );
}

function LevelFields({
  position,
  level,
  error,
  onChange,
  onRemove,
}: {
  position: number;
  level: Draft;
  error: Error | null;
  onChange: (changed: Partial<Draft>) => void;
  onRemove?: () => void;
}) {
  const nth = position + 1;
  /** A text input of the level: `field` as the server names it, `part` as typed here. */
  const text = (
    field: string,
    part: Exclude<keyof Draft, "key" | "conduct">,
    label: string,
    inputMode?: "decimal" | "numeric",
  ) => {
    const id = `level-${position}-${field}`;
    return (
      <Field id={id} label={label} error={fieldError(error, id)}>
        <Input
          id={id}
          inputMode={inputMode}
          maxLength={inputMode ? undefined : 100}
          value={level[part]}
          onChange={(e) => onChange({ [part]: e.target.value })}
          {...invalidProps(error, id)}
        />
      </Field>
    );
  };
  const conduct = `level-${position}-conduct_min`;
  return (
    <fieldset className="min-w-0 border-t border-border pt-3">
      <legend className="pr-2 font-semibold">Mức {nth}</legend>
      <div className="grid items-start gap-3 sm:grid-cols-2">
        {text("name", "name", "Tên mức")}
        {text("every_scored_at_least", "every", "Mọi môn chấm điểm từ", "decimal")}
        {text("subjects", "subjects", "Số môn chấm điểm ít nhất", "numeric")}
        {text("score", "score", "Các môn đó từ", "decimal")}
        {text(
          "comment_subjects_not_passed_max",
          "comments",
          "Môn nhận xét Chưa đạt nhiều nhất",
          "numeric",
        )}
        <Field id={conduct} label="Rèn luyện từ" error={fieldError(error, conduct)}>
          <NativeSelect
            id={conduct}
            value={level.conduct}
            onChange={(e) => onChange({ conduct: e.target.value })}
            {...invalidProps(error, conduct)}
          >
            <option value="">Không yêu cầu</option>
            {CONDUCT_LEVELS.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </NativeSelect>
        </Field>
      </div>
      {onRemove && (
        <Button type="button" variant="quiet" className="mt-1" onClick={onRemove}>
          Bỏ mức {nth}
        </Button>
      )}
    </fieldset>
  );
}
