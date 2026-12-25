import {
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import {
  childNotesQuery,
  type Domain,
  type Observation,
  type StageChild,
  type StageMark,
  type StageSheet,
  stageQuery,
} from "@/api/observation";
import { meQuery } from "@/api/queries";
import { Field, FormError, formMessage, useFocusRefused } from "@/components/auth-page";
import { readersOf } from "@/components/day-observations";
import { ConflictChoice, DraftBanner, GoneNote } from "@/components/draft-controls";
import { type Edits, keyOf, studentsIn } from "@/components/rating-sheet";
import { RemoveStageDialog, StageDialog } from "@/components/stage-dialogs";
import { StageReleaseDialog } from "@/components/stage-release";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { viDate } from "@/lib/attendance";
import { writesClass } from "@/lib/capabilities";
import {
  confirmDraft,
  readDraft,
  stageDraftKey,
  useDraftedEdits,
  useGoneStudents,
} from "@/lib/drafts";
import { FormFailure } from "@/lib/messages";
import {
  assessmentFailure,
  isReleased,
  lastStepText,
  MARKS,
  markName,
  stageState,
} from "@/lib/observation";
import { schoolClock } from "@/lib/timetable";
import { useNow } from "@/lib/use-now";

const MAX = 1000; // characters the server takes
const STATE = "stage-state";
const STATE_LINE = "stage-state-line";

/** What is typed of a child in a domain, kept in a draft as text. `text` and `mark` only once they
 * were touched: a colleague's text, or a mark this page does not know of, must not be sent away.
 * `seen`: the `at` it was typed over. */
type Typed = { text?: string; mark?: StageMark | null; seen: string | null };
const typedIn = (edits: Edits, child: StageChild, domain: Domain) => {
  const edit = edits[keyOf(child.id, domain)];
  return edit && (JSON.parse(edit.text) as Typed);
};
const savedOf = (child: StageChild, domain: Domain) => {
  const found = child.assessments.find((one) => one.domain === domain);
  return {
    text: found?.text ?? "",
    mark: found?.mark ?? null,
    at: found?.at ?? null,
    by_name: found?.by_name,
  };
};

/** The text with a note put in below; undefined when the note is there already, or does not fit. */
function withNote(text: string, note: string): string | undefined {
  const next = text.trim() ? `${text.trimEnd()}\n${note}` : note;
  return text.includes(note) || next.length > MAX ? undefined : next;
}

const fieldOf = (child: StageChild, domain: Domain) => `${domain}-${child.id}`;
const focusOn = (child: StageChild, domain: Domain) =>
  document.getElementById(fieldOf(child, domain))?.focus();

/** One stage of a class: whether the family reads it, and what is written of each child. A child
 * is saved alone; what is typed is kept until the server confirms it. */
export function StageAssessments({
  sheet,
  unread,
}: {
  sheet: StageSheet;
  /** The last try to read it did not work. */
  unread: boolean;
}) {
  const { children, domains, uses_marks: usesMarks, can_write: editable } = sheet;
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQuery);
  const today = schoolClock(useNow()).day;
  const { queryKey } = stageQuery(sheet.id);
  const draftId = stageDraftKey(me.account.id, sheet.id);
  const list = useRef<HTMLOListElement>(null);
  const [saved, setSaved] = useState<{ child: number; at: string }>();
  const [asked, setAsked] = useState<{ act: "change" | "remove" | "step"; seen: StageSheet }>();
  const writes = writesClass(me, "observation.write", sheet.school_class);

  /** Whether the server already says what is typed: a lost answer may have been saved. */
  const isSettled = (typed: Typed, child: StageChild, domain: Domain) => {
    const { text, mark } = savedOf(child, domain);
    return (
      (typed.text ?? text) === text &&
      (!usesMarks || typed.mark === undefined || typed.mark === mark)
    );
  };
  const settledKeys = (edits: Edits) =>
    children.flatMap((child) =>
      domains.flatMap(({ code }) => {
        const typed = typedIn(edits, child, code);
        return typed && isSettled(typed, child, code) ? [keyOf(child.id, code)] : [];
      }),
    );
  const { edits, setEdits, pending, setPending } = useDraftedEdits({
    draftId,
    editable,
    openParts: () => {
      const done = new Set(settledKeys(readDraft(draftId) ?? {}));
      const keys = children.flatMap((child) => domains.map(({ code }) => keyOf(child.id, code)));
      return new Set(keys.filter((key) => !done.has(key)));
    },
    leaveMessage: (typed) =>
      `Còn nhận xét của ${studentsIn(typed).size} trẻ chưa lưu. Những gì đã nhập còn trong bản nháp trên máy này, nhưng chưa được lưu. Rời trang?`,
  });
  const [gone, setGone] = useGoneStudents({ students: children, edits, setEdits, editable });
  const drop = (keys: string[]) =>
    setEdits((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => !keys.includes(key))),
    );
  useEffect(() => {
    const done = settledKeys(edits);
    if (done.length) drop(done);
  });

  /** `current` with a change. It stays against what it was first typed over: a refetch must not
   * move it. */
  const typedOver = (
    current: Edits,
    child: StageChild,
    domain: Domain,
    change: Partial<Typed>,
  ): Edits => {
    const { [keyOf(child.id, domain)]: _before, ...rest } = current;
    const { text, at: seen } = savedOf(child, domain);
    const typed: Typed = { seen, ...typedIn(current, child, domain), ...change };
    if (typed.text === text) delete typed.text; // typed back
    if (isSettled(typed, child, domain)) return rest;
    return {
      ...rest,
      [keyOf(child.id, domain)]: { text: JSON.stringify(typed), expected: null },
    };
  };
  /** The domains typed over what somebody else has changed since. */
  const conflictsOf = (child: StageChild) =>
    domains
      .map(({ code }) => code)
      .filter((code) => {
        const typed = typedIn(edits, child, code);
        return typed && typed.seen !== savedOf(child, code).at && !isSettled(typed, child, code);
      });

  const save = useMutation({
    mutationFn: async ({ child, typed }: { child: StageChild; typed: Edits }) => {
      const { data, response, error } = await api.PUT("/api/preschool/stages/{id}/assessments/", {
        params: { path: { id: sheet.id } },
        body: {
          student: child.id,
          assessments: domains.flatMap(({ code: domain }) => {
            const one = typedIn(typed, child, domain);
            if (!one) return [];
            const { text, mark, seen: expected } = one;
            return [
              {
                domain,
                ...(text !== undefined && { text }),
                ...(usesMarks && mark !== undefined && { mark }),
                expected,
              },
            ];
          }),
        },
      });
      if (!data) throw assessmentFailure(response.status, error, child.name);
      return data;
    },
    onSuccess: async (read, { child, typed }) => {
      await queryClient.cancelQueries({ queryKey }); // a read from before the save
      queryClient.setQueryData(queryKey, read);
      confirmDraft(draftId, typed); // also when the page was left meanwhile
      setGone([]);
      setSaved({ child: child.id, at: schoolClock(new Date()).time });
    },
    // Said at once, without waiting for the read.
    onError: () => void queryClient.invalidateQueries({ queryKey }),
  });
  // A save whose answer was lost may be on the server: the form waits until the sheet is read
  // again. A read paused offline does not hold it.
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const busy = save.isPending || (save.isError && reading);

  function submit(child: StageChild) {
    if (busy || pending) return;
    if (conflictsOf(child).length)
      return document
        .querySelector<HTMLElement>(`#${rowOf(child)} [data-conflict] button`)
        ?.focus();
    // As the server keeps a text, or a lost answer would not be known again.
    const trimmed = domains.reduce((next, { code }) => {
      const text = typedIn(next, child, code)?.text;
      return text === undefined ? next : typedOver(next, child, code, { text: text.trim() });
    }, edits);
    setEdits(trimmed);
    const typed = Object.fromEntries(
      Object.entries(trimmed).filter(([key]) => studentsIn({ [key]: trimmed[key]! }).has(child.id)),
    );
    if (Object.keys(typed).length) save.mutate({ child, typed });
  }

  const unsaved = studentsIn(edits);
  // Released meanwhile, the draft alone still has what was typed.
  const kept = editable ? {} : (readDraft(draftId) ?? {});
  const settled = settledKeys(kept);
  const left = studentsIn(
    Object.fromEntries(Object.entries(kept).filter(([key]) => !settled.includes(key))),
  );
  let held = "";
  if (pending) held = "Chọn Khôi phục hoặc Bỏ bản nháp trước khi công bố.";
  else if (unsaved.size) held = `Còn ${unsaved.size} trẻ chưa lưu. Lưu trước khi công bố.`;
  const unused =
    editable && !sheet.last_release && children.every((child) => !child.assessments.length);
  const ended = sheet.to_on <= today;
  const ask = (act: "change" | "remove" | "step") => setAsked({ act, seen: sheet });
  const dialog = { rowId: STATE, onClose: () => setAsked(undefined) };
  return (
    <div className="grid max-w-5xl gap-6">
      <section id={STATE} aria-label="Phụ huynh xem được gì" className="grid gap-3">
        <div className="wrap-anywhere">
          <p
            id={STATE_LINE}
            role="status"
            tabIndex={-1}
            className="text-lg font-semibold outline-none"
          >
            {stageState(sheet)}.
          </p>
          <p className="text-sm text-ink-3">{lastStepText(sheet)}</p>
          {editable && !ended && <p>Công bố được từ ngày {viDate(sheet.to_on)}.</p>}
          {editable && ended && held && <p className="text-sm italic text-ink-3">{held}</p>}
        </div>
        {unread && (
          <p role="alert" className="text-destructive">
            Không đọc lại được giai đoạn này, nên những gì đang hiện có thể đã cũ. Kiểm tra mạng rồi
            tải lại trang.
          </p>
        )}
        <div className="flex flex-wrap gap-x-4 gap-y-2 empty:hidden">
          {editable && ended && children.length > 0 && (
            <Button className="max-sm:h-11" disabled={busy || !!held} onClick={() => ask("step")}>
              Công bố cho phụ huynh
            </Button>
          )}
          {writes && isReleased(sheet) && (
            <Button variant="secondary" className="max-sm:h-11" onClick={() => ask("step")}>
              Thu hồi
            </Button>
          )}
          {unused && (
            <>
              <Button
                variant="secondary"
                className="max-sm:h-11"
                disabled={busy || !!held}
                onClick={() => ask("change")}
              >
                Sửa tên và ngày
              </Button>
              <Button
                variant="quiet"
                className="max-sm:h-11"
                disabled={busy || !!held}
                onClick={() => ask("remove")}
              >
                Xóa giai đoạn
              </Button>
            </>
          )}
        </div>
      </section>
      {writes && left.size > 0 && (
        <p className="text-sm font-semibold">Những gì chưa lưu còn trong bản nháp trên máy này.</p>
      )}
      {editable && pending && (
        <DraftBanner
          label="Bản nháp nhận xét chưa lưu"
          disabled={busy}
          onRestore={() => {
            setEdits(pending);
            setPending(null);
            list.current?.focus();
          }}
          onDrop={() => {
            setPending(null);
            list.current?.focus();
          }}
        >
          Còn {studentsIn(pending).size} trẻ chưa lưu từ lần trước
        </DraftBanner>
      )}
      <GoneNote ref={null} names={gone} />
      {children.length === 0 && (
        <p className="italic text-ink-3">
          {sheet.from_on > today
            ? `Giai đoạn chưa bắt đầu. Ghi nhận xét được từ ngày ${viDate(sheet.from_on)}.`
            : "Lớp không có trẻ nào trong giai đoạn này."}
        </p>
      )}
      <ol
        ref={list}
        tabIndex={-1}
        aria-label="Nhận xét từng trẻ"
        className="divide-y divide-border outline-none"
      >
        {children.map((child) => {
          const mine = save.variables?.child.id === child.id;
          return (
            <Row
              key={child.id}
              child={child}
              sheet={sheet}
              edits={edits}
              conflicts={conflictsOf(child)}
              unsaved={unsaved.has(child.id)}
              // What is typed of another child meanwhile is not touched by the save. While a draft
              // is offered nothing is typed: it would take the draft's place.
              busy={(busy && mine) || !!pending}
              held={busy || !!pending}
              // Until the sheet is read again nobody knows whether a lost answer was a save.
              refused={
                mine &&
                !busy &&
                (save.error instanceof FormFailure || unsaved.has(child.id) || left.has(child.id))
                  ? save.error
                  : null
              }
              status={
                (pending && "Chọn Khôi phục hoặc Bỏ bản nháp trước khi lưu.") ||
                (mine && save.isPending && "Đang lưu…") ||
                (!unsaved.has(child.id) &&
                  saved?.child === child.id &&
                  `Đã lưu lúc ${saved.at}.`) ||
                ""
              }
              onChange={(domain, change) =>
                setEdits((current) => typedOver(current, child, domain, change))
              }
              onInsert={(domain, note) => {
                setEdits((current) => {
                  const now = typedIn(current, child, domain)?.text ?? savedOf(child, domain).text;
                  const text = withNote(now, note.text);
                  return text ? typedOver(current, child, domain, { text }) : current;
                });
                focusOn(child, domain);
              }}
              onChoose={(domain, side) => {
                if (mine && save.isError) save.reset(); // its refusal is answered
                if (side === "theirs") drop([keyOf(child.id, domain)]);
                else
                  setEdits((current) =>
                    typedOver(current, child, domain, { seen: savedOf(child, domain).at }),
                  );
                focusOn(child, domain); // the buttons go
              }}
              onSave={() => submit(child)}
            />
          );
        })}
      </ol>
      {asked?.act === "step" && (
        <StageReleaseDialog seen={asked.seen} stateId={STATE_LINE} {...dialog} />
      )}
      {asked?.act === "remove" && <RemoveStageDialog stage={asked.seen} {...dialog} />}
      {asked?.act === "change" && (
        <StageDialog
          classId={sheet.school_class}
          className={sheet.class_name}
          stage={asked.seen}
          {...dialog}
        />
      )}
    </div>
  );
}

const rowOf = (child: StageChild) => `stage-child-${child.id}`;

function Row({
  child,
  sheet,
  edits,
  conflicts,
  unsaved,
  busy,
  held,
  refused,
  status,
  onChange,
  onInsert,
  onChoose,
  onSave,
}: {
  child: StageChild;
  sheet: StageSheet;
  edits: Edits;
  conflicts: Domain[];
  unsaved: boolean;
  busy: boolean;
  /** Nothing is saved now, of any child. */
  held: boolean;
  /** Why the last save of the child did not work. */
  refused: Error | null;
  status: string;
  onChange: (domain: Domain, change: Partial<Typed>) => void;
  onInsert: (domain: Domain, note: Observation) => void;
  onChoose: (domain: Domain, side: "mine" | "theirs") => void;
  onSave: () => void;
}) {
  const { name } = child;
  const { domains, uses_marks: usesMarks, can_write: editable } = sheet;
  const [open, setOpen] = useState(false);
  const item = useRef<HTMLLIElement>(null);
  // Once the sheet read again shows which domain it was.
  useFocusRefused(item, conflicts.length ? refused : null);
  const shown = domains.map((domain) => {
    const saved = savedOf(child, domain.code);
    const typed = typedIn(edits, child, domain.code);
    // What is typed here is not the words of who wrote the saved one.
    return { domain, saved, ...saved, ...typed, by_name: typed ? undefined : saved.by_name };
  });
  const isEmpty = ({ text, mark }: (typeof shown)[number]) => !text && !(usesMarks && mark);
  const missing = shown.filter(({ text }) => !text).map(({ domain }) => domain.name);
  let label = missing.length === domains.length ? "Ghi" : "Sửa";
  if (open) label = "Thu gọn";
  return (
    <li ref={item} id={rowOf(child)} aria-label={name} className="grid gap-2 py-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <h2 className="min-w-0 font-sans text-base font-semibold wrap-anywhere">
          {name}
          {unsaved && <span className="ml-2 text-sm font-normal italic">Chưa lưu</span>}
        </h2>
        {editable && (
          <Button
            variant="quiet"
            className="max-sm:h-11"
            aria-expanded={open}
            aria-label={`${label} nhận xét, ${name}`}
            onClick={() => setOpen(!open)}
          >
            {label}
          </Button>
        )}
      </div>
      {!child.in_class_at_end && (
        <p className="text-sm text-ink-3">Không ở lớp vào ngày cuối giai đoạn.</p>
      )}
      {!(open && editable) && (
        <>
          <dl className="grid gap-2 text-sm empty:hidden">
            {shown
              .filter((one) => !isEmpty(one))
              .map(({ domain, text, mark, by_name }) => (
                <div
                  key={domain.code}
                  className="sm:grid sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4"
                >
                  <dt className="font-semibold">{domain.name}</dt>
                  <dd className="wrap-anywhere whitespace-pre-line">
                    {usesMarks && mark && <span className="font-semibold">{markName(mark)}. </span>}
                    {text}
                    {by_name && <span className="block text-ink-3">{by_name} ghi</span>}
                  </dd>
                </div>
              ))}
          </dl>
          {missing.length > 0 && (
            <p className="text-sm italic text-ink-3">
              {missing.length === domains.length
                ? "Chưa ghi gì"
                : `Chưa ghi: ${missing.join(", ")}`}
            </p>
          )}
        </>
      )}
      {open && editable && (
        <form
          noValidate
          autoComplete="off"
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            onSave();
          }}
        >
          <Notes child={child} sheet={sheet}>
            {(notesOf) =>
              shown.map(({ domain: { code, name: domain }, text, mark, saved }) => {
                const id = fieldOf(child, code);
                const conflict = conflicts.includes(code);
                return (
                  <div
                    key={code}
                    className="grid gap-x-6 gap-y-3 border-t border-border pt-4 lg:grid-cols-2"
                  >
                    <div className="grid content-start gap-3">
                      <Field id={id} label={domain}>
                        <Textarea
                          id={id}
                          autoComplete="off"
                          maxLength={MAX}
                          className="field-sizing-content min-h-24 disabled:opacity-50"
                          value={text}
                          disabled={busy}
                          onChange={(event) => onChange(code, { text: event.target.value })}
                          {...(conflict && {
                            "aria-invalid": true,
                            "aria-describedby": `${id}-problem`,
                          })}
                        />
                      </Field>
                      {usesMarks && (
                        <label className="flex items-center gap-3 text-sm">
                          <span className="shrink-0">Đánh dấu</span>
                          <NativeSelect
                            aria-label={`Đánh dấu, ${domain}`}
                            className="max-w-56 max-sm:h-11"
                            value={mark ?? ""}
                            disabled={busy}
                            onChange={(event) =>
                              onChange(code, { mark: (event.target.value as StageMark) || null })
                            }
                          >
                            <option value="">Chưa đánh dấu</option>
                            {MARKS.map((one) => (
                              <option key={one.value} value={one.value}>
                                {one.label}
                              </option>
                            ))}
                          </NativeSelect>
                        </label>
                      )}
                      {conflict && (
                        <div data-conflict className="text-sm">
                          <p
                            id={`${id}-problem`}
                            className="wrap-anywhere whitespace-pre-line text-destructive"
                          >
                            Người khác đã ghi: {saved.text || "(để trống)"}
                            {usesMarks && saved.mark && ` (${markName(saved.mark)})`}
                            {saved.by_name && ` · ${saved.by_name}`}
                          </p>
                          <ConflictChoice
                            name={`${domain}, ${name}`}
                            takeLabel="Dùng bản đang có"
                            disabled={busy}
                            onKeep={() => onChoose(code, "mine")}
                            onTake={() => onChoose(code, "theirs")}
                          />
                        </div>
                      )}
                    </div>
                    {notesOf && (
                      <DomainNotes
                        notes={notesOf(code)}
                        domain={domain}
                        text={text}
                        disabled={busy}
                        onInsert={(note) => onInsert(code, note)}
                      />
                    )}
                  </div>
                );
              })
            }
          </Notes>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button
              type="submit"
              className="h-auto min-h-9 py-1.5 whitespace-normal max-sm:min-h-11"
              disabled={held || !unsaved}
            >
              Lưu nhận xét của {name}
            </Button>
            <p role="status" className="text-sm italic text-ink-3">
              {status}
            </p>
          </div>
        </form>
      )}
      <FormError message={formMessage(refused)} />
    </li>
  );
}

/** The child's notes of the days of the stage, given to `children` by domain; none while they are
 * not read, which is said. */
function Notes({
  child,
  sheet,
  children,
}: {
  child: StageChild;
  sheet: StageSheet;
  children: (notesOf?: (domain: Domain) => Observation[]) => React.ReactNode;
}) {
  const notes = useQuery(childNotesQuery(child.id, sheet.from_on, sheet.to_on));
  const unread = notes.isError || notes.isPaused;
  const { data } = notes;
  return (
    <>
      {notes.isPending && !unread && <p className="italic text-ink-3">Đang tải các quan sát…</p>}
      {unread && (
        <p role="alert" className="text-destructive">
          Không tải được các quan sát của {child.name} trong giai đoạn này. Kiểm tra mạng rồi tải
          lại trang; nếu trẻ đã chuyển lớp thì chỉ giáo viên lớp mới đọc được.
        </p>
      )}
      {data?.some((note) => !note.for_family) && (
        <p className="text-sm">
          Quan sát chỉ trong trường, nếu đưa vào nhận xét, thì phụ huynh đọc được khi công bố.
        </p>
      )}
      {children(data && ((domain) => data.filter((note) => note.domains.includes(domain))))}
    </>
  );
}

function DomainNotes({
  notes,
  domain,
  text,
  disabled,
  onInsert,
}: {
  notes: Observation[];
  domain: string;
  text: string;
  disabled: boolean;
  onInsert: (note: Observation) => void;
}) {
  if (notes.length === 0)
    return <p className="text-sm italic text-ink-3 lg:pt-7">Không có quan sát nào</p>;
  return (
    <ul
      aria-label={`Quan sát, ${domain}`}
      className="grid content-start gap-3 border-l-2 border-border pl-3 text-sm lg:mt-7"
    >
      {notes.map((note) => (
        <li key={note.id}>
          <p className="wrap-anywhere whitespace-pre-line">{note.text}</p>
          <p className="text-ink-3 tabular-nums">
            {viDate(note.on)} · {note.by_name} · {readersOf(note)}
          </p>
          {withNote(text, note.text) !== undefined ? (
            <Button
              type="button"
              variant="quiet"
              className="max-sm:h-11"
              disabled={disabled}
              aria-label={`Đưa vào ${domain}: ${note.text.slice(0, 40)}`}
              onClick={() => onInsert(note)}
            >
              Đưa vào nhận xét
            </Button>
          ) : (
            <p className="italic">
              {text.includes(note.text)
                ? "Đã có trong nhận xét"
                : "Quá 1.000 ký tự nếu đưa thêm vào nhận xét"}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}
