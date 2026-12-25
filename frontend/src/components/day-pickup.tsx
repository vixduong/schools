import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { api } from "@/api/client";
import {
  asForm,
  type HandOver,
  type PickupBar,
  type PickupChild,
  type PickupSheet,
  pickupQuery,
} from "@/api/preschool";
import { meQuery } from "@/api/queries";
import type { components } from "@/api/schema";
import { Field, FormError, fieldError, formMessage } from "@/components/auth-page";
import { HealthMarks } from "@/components/health-marks";
import { CollectorDialog, PersonPhoto, PickupDialog, PickupInput } from "@/components/pickup-parts";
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
import { shiftDay, viDate } from "@/lib/attendance";
import { reach } from "@/lib/capabilities";
import { MAX_DOCUMENT_MB } from "@/lib/grades";
import { momentOn } from "@/lib/medicine";
import { FormFailure } from "@/lib/messages";
import {
  barText,
  handOverFailure,
  handOverText,
  lastOf,
  mayNotText,
  OLD_AFTER_MS,
  type Person,
  peopleOf,
  personText,
  pickupFailure,
  warningsOf,
} from "@/lib/pickup";
import { markText } from "@/lib/preschool";
import { hhmm } from "@/lib/timetable";
import { useFocusBack } from "@/lib/use-focus-back";
import { useNow } from "@/lib/use-now";
import { useOnline } from "@/lib/use-online";
import { cn } from "@/lib/utils";

const rowOf = (child: { id: number }) => `pickup-${child.id}`;
const HEADING = "pickup";

/** Who is left first; then who has no mark yet and may be here too; who has gone; who is away. */
const rankOf = ({ status, hand_over }: PickupChild) => {
  if (hand_over) return 2;
  if (status === "present") return 0;
  return status ? 3 : 1;
};

/** What a press asked for. The child and the person are as they were on the screen: the list may
 * be read again in another order, or say something else. */
type Asked = { child: PickupChild } & (
  | { act: "hand over"; person?: Person } // without a person: nobody has collected the child
  | { act: "end"; person: Person }
  | { act: "end bar"; bar: PickupBar }
  | { act: "list" | "bar" }
);

/** The children of the class going home on `on`: who is left, who collected the others and, today,
 * who may collect each. */
export function DayPickup({ classId, on, today }: { classId: number; on: string; today: string }) {
  const { data: me } = useSuspenseQuery(meQuery);
  const queryClient = useQueryClient();
  const { queryKey } = pickupQuery(classId, on);
  const pickup = useQuery(pickupQuery(classId, on));
  const online = useOnline();
  const now = useNow();
  const [opened, setOpened] = useState<number>();
  const [asked, setAsked] = useState<Asked>();
  const [said, setSaid] = useState("");
  const { data: sheet, dataUpdatedAt } = pickup;
  const unread = !online || pickup.isError || pickup.isPaused;
  const isToday = on === today;
  const records = isToday && !!sheet?.can_record;
  const bars = isToday && reach(me, "pickup.bar") === "write";
  const children = [...(sheet?.children ?? [])].sort((a, b) => rankOf(a) - rankOf(b));
  const count = (rank: number) => children.filter((child) => rankOf(child) === rank).length;
  const [left, unmarked] = [count(0), count(1)];
  const old = isToday && now.getTime() - dataUpdatedAt > OLD_AFTER_MS;

  /** The list as an answer left it: it was not read again, and is as old as it was. */
  const change = (id: number, next: (child: PickupChild) => PickupChild) =>
    queryClient.setQueryData(
      queryKey,
      (read) =>
        read && { ...read, children: read.children.map((c) => (c.id === id ? next(c) : c)) },
      { updatedAt: queryClient.getQueryState(queryKey)?.dataUpdatedAt },
    );
  const finish = (words: string) => {
    setSaid(words);
    setAsked(undefined);
  };
  // Once its day is over the server sends the lists empty, whatever this device's clock says.
  const live = sheet?.is_today ? children.find((child) => child.id === asked?.child.id) : undefined;
  const dialog = asked && {
    queryKey,
    rowId: rowOf(asked.child),
    otherwiseId: HEADING,
    onClose: () => setAsked(undefined),
  };

  if (on > today) return <p className="italic text-ink-3">Ngày này chưa đến.</p>;
  return (
    <section aria-labelledby={HEADING} className="grid max-w-3xl gap-3">
      <h2 id={HEADING} tabIndex={-1} className="font-serif text-2xl font-bold outline-none">
        {isToday ? "Đón trẻ hôm nay" : `Đón trẻ ngày ${viDate(on)}`}
      </h2>
      <p role="status" className="font-semibold empty:hidden">
        {said}
      </p>
      {pickup.isPending && !unread && (
        <p className="italic text-ink-3">Đang tải danh sách đón trẻ…</p>
      )}
      {unread && (
        <p role="alert" className="text-destructive">
          {online
            ? "Không tải được danh sách đón trẻ."
            : "Không có mạng: chưa ghi được ai đón trẻ."}{" "}
          {sheet && "Dưới đây là bản đọc trước đó, có thể đã cũ. "}
          {online && "Kiểm tra mạng rồi đọc lại."}
        </p>
      )}
      {(sheet || unread) && isToday && (
        <div className="flex flex-wrap items-center gap-x-3 text-sm">
          {sheet && (
            <p className="text-ink-3 tabular-nums">
              Đọc lúc {momentOn(dataUpdatedAt, today)}.
              {old && !unread && (
                <span className="font-semibold text-foreground"> Danh sách có thể đã cũ.</span>
              )}
            </p>
          )}
          <Button
            variant="quiet"
            className="max-sm:h-11"
            disabled={pickup.isFetching}
            onClick={() => void pickup.refetch()}
          >
            Đọc lại
          </Button>
        </div>
      )}
      {children.length === 0 && sheet && (
        <p className="italic text-ink-3">Lớp chưa có trẻ nào vào ngày này.</p>
      )}
      {isToday && children.length > 0 && (
        <p className="text-lg font-semibold">
          {left > 0 && `Còn ${left} trẻ chưa được đón.`}
          {left === 0 && count(2) > 0 && "Các trẻ có mặt đã được đón hết."}
          {unmarked > 0 && ` ${unmarked} trẻ chưa điểm danh, chưa tính vào đây.`}
        </p>
      )}
      <ul aria-label="Đón từng trẻ" className="divide-y divide-border">
        {children.map((child) => {
          const isOpen = isToday && opened === child.id;
          return (
            <li key={child.id} id={rowOf(child)} className="grid gap-3 py-3">
              <div>
                <h3 className={cn("font-semibold wrap-anywhere", !isToday && "px-1")}>
                  {isToday ? (
                    <Button
                      variant="quiet"
                      className="h-auto min-h-9 text-left text-base whitespace-normal max-sm:min-h-11"
                      aria-expanded={isOpen}
                      onClick={() => {
                        setOpened(isOpen ? undefined : child.id);
                        setSaid("");
                        // A permission may have been given or withdrawn since the list was read.
                        if (!isOpen) void queryClient.invalidateQueries({ queryKey });
                      }}
                    >
                      {child.name}
                    </Button>
                  ) : (
                    child.name
                  )}
                </h3>
                <p className="px-1 text-sm tabular-nums wrap-anywhere">
                  {stateText(child, isToday)}
                </p>
                <div className="px-1 pt-1 empty:hidden">
                  <HealthMarks child={child.id} name={child.name} />
                </div>
                {!isOpen && !child.hand_over && warningsOf(child, today).length > 0 && (
                  <p className="px-1 text-sm font-semibold text-destructive">
                    Có người không được đón
                  </p>
                )}
              </div>
              {isOpen && (
                <Card
                  child={child}
                  today={today}
                  old={unread || old}
                  readAt={dataUpdatedAt}
                  records={records}
                  bars={bars}
                  onAsk={(what) => {
                    setSaid("");
                    // Before the question opens: a reading already on its way is from before the press.
                    void queryClient.invalidateQueries({ queryKey });
                    setAsked({ child, ...what } as Asked);
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
      {isToday && sheet && asked?.act === "hand over" && (
        <HandOverDialog
          key={asked.child.id}
          child={asked.child}
          person={asked.person}
          sheet={sheet}
          today={today}
          onClose={() => setAsked(undefined)}
          onDone={(row) => {
            change(asked.child.id, (c) => ({
              ...c,
              hand_over: row.was_handed_over ? row : null,
              taken_back: row.was_handed_over ? null : row,
            }));
            setOpened(undefined);
            finish(
              row.was_handed_over
                ? `Đã ghi: ${row.name} đón ${asked.child.name}.`
                : `Đã sửa: ${asked.child.name} chưa được đón.`,
            );
          }}
        />
      )}
      {dialog && asked.act === "list" && (
        <CollectorDialog
          {...dialog}
          child={asked.child}
          firstDay={shiftDay(today, 1)}
          lead="Chỉ thêm khi phụ huynh của trẻ nhờ. Phụ huynh thấy ngay ai được thêm. Người được giáo viên thêm đón được từ ngày mai; cần đón hôm nay thì phụ huynh cho phép trên trang của mình."
          send={(bodySerializer) =>
            api.POST("/api/preschool/students/{id}/collectors/", {
              params: { path: { id: asked.child.id } },
              body: {} as components["schemas"]["CollectorInput"], // the form is what is sent
              bodySerializer,
            })
          }
          onDone={(saved) =>
            finish(
              `Đã thêm ${saved?.name} vào danh sách đón ${asked.child.name}.${
                saved?.ask_the_school ? " Nhưng người này không được đón. Hỏi ban giám hiệu." : ""
              }`,
            )
          }
        />
      )}
      {dialog && asked.act === "end" && (
        <PickupDialog
          {...dialog}
          title={`Bỏ ${asked.person.name} khỏi danh sách đón ${asked.child.name}?`}
          lead="Từ lúc này người này không còn trong danh sách đón. Giấy phép đón một ngày của phụ huynh, nếu có, vẫn còn."
          label="Bỏ khỏi danh sách"
          destructive
          done={!!live && !live.collectors.some(({ id }) => id === asked.person.id)}
          send={() =>
            api.POST("/api/preschool/collectors/{id}/end/", {
              params: { path: { id: asked.person.id } },
            })
          }
          onDone={() => {
            change(asked.child.id, (c) => ({
              ...c,
              collectors: c.collectors.filter(({ id }) => id !== asked.person.id),
            }));
            finish(`${asked.person.name} không còn trong danh sách đón ${asked.child.name}.`);
          }}
        >
          {() => <p className="wrap-anywhere">{personText(asked.person)}</p>}
        </PickupDialog>
      )}
      {dialog && asked.act === "bar" && (
        <BarDialog
          {...dialog}
          child={asked.child}
          now={live}
          today={today}
          onDone={() => finish(`Đã lưu người không được đón ${asked.child.name}.`)}
        />
      )}
      {dialog && asked.act === "end bar" && (
        <PickupDialog
          {...dialog}
          title={`Bỏ chặn người đón ${asked.child.name}?`}
          lead="Giáo viên không còn thấy cảnh báo này, và máy không còn chặn ai theo nó."
          label="Bỏ chặn"
          destructive
          done={!!live && !live.bars.some(({ id }) => id === asked.bar.id)}
          send={() =>
            api.POST("/api/preschool/pickup-bars/{id}/end/", {
              params: { path: { id: asked.bar.id } },
            })
          }
          onDone={() => {
            change(asked.child.id, (c) => ({
              ...c,
              bars: c.bars.filter(({ id }) => id !== asked.bar.id),
            }));
            finish(`Đã bỏ chặn người đón ${asked.child.name}.`);
          }}
        >
          {() => <p className="wrap-anywhere">{barText(asked.bar, asked.child, today)}</p>}
        </PickupDialog>
      )}
    </section>
  );
}

function stateText(child: PickupChild, isToday: boolean): string {
  const { hand_over, taken_back, status } = child;
  if (hand_over) return `Đã đón: ${handOverText(hand_over)}`;
  if (status !== "present") return markText({ status, arrived_at: null });
  if (!isToday) return "Không ghi ai đón.";
  if (!taken_back) return "Chưa được đón";
  return `Chưa được đón. ${taken_back.by_name} đã sửa lần ghi nhầm trước đó lúc ${hhmm(taken_back.time)}.`;
}

/** Whom the School does not let collect the child: red, and in words. */
function Warnings({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <div
      id={id}
      className="grid gap-2 rounded-md border-[1.5px] border-destructive bg-[var(--color-error-wash)] px-3 py-2 text-destructive"
    >
      {children}
    </div>
  );
}

/** `children`: what can be done about it. */
function Warning({ text, note, children }: { text: string; note?: string; children?: ReactNode }) {
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
      <TriangleAlert aria-hidden className="mt-0.5 size-5" />
      <div className="wrap-anywhere">
        <p className="font-semibold">{text}</p>
        {note && <p className="text-sm">{note}</p>}
        {children}
      </div>
    </div>
  );
}

/** Everyone who may collect the child, under those who may not. */
function Card({
  child,
  today,
  old,
  readAt,
  records,
  bars,
  onAsk,
}: {
  child: PickupChild;
  today: string;
  /** Said here as well: on a phone the line above the list is out of sight. */
  old: boolean;
  readAt: number;
  records: boolean;
  /** The member says who is barred. */
  bars: boolean;
  onAsk: (
    what:
      | { act: "hand over"; person?: Person }
      | { act: "end"; person: Person }
      | { act: "end bar"; bar: PickupBar }
      | { act: "list" | "bar" },
  ) => void;
}) {
  const { hand_over, status } = child;
  const people = peopleOf(child, today);
  const warnings = warningsOf(child, today);
  const label = hand_over ? "Sửa thành người này" : "Giao cho người này";
  return (
    <div className="grid gap-3 border-l-2 border-foreground pl-3">
      {old && <p className="font-semibold">Bản đọc trước đó, có thể đã cũ.</p>}
      {warnings.length > 0 && (
        <Warnings>
          {warnings.map(({ key, text, note, bar }) => (
            <Warning key={key} text={text} note={note}>
              {bar && (
                <p className="flex flex-wrap items-center gap-x-4 text-sm">
                  {bar.has_document && (
                    <a
                      className="py-2 font-semibold underline underline-offset-4"
                      href={`/api/preschool/pickup-bars/${bar.id}/document/`}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Xem giấy tờ, ${bar.who}`}
                    >
                      Xem giấy tờ
                    </a>
                  )}
                  {bars && (
                    <Button
                      variant="quiet"
                      className="max-sm:h-11"
                      aria-label={`Bỏ chặn, ${bar.who}`}
                      onClick={() => onAsk({ act: "end bar", bar })}
                    >
                      Bỏ chặn
                    </Button>
                  )}
                </p>
              )}
            </Warning>
          ))}
        </Warnings>
      )}
      {!hand_over && !status && <p>Điểm danh có mặt rồi mới ghi được người đón.</p>}
      {people.length === 0 ? (
        <p className="italic text-ink-3">Chưa có ai trong danh sách đón.</p>
      ) : (
        <ul aria-label={`Người đón ${child.name}`} className="divide-y divide-border">
          {people.map((person) => {
            const { kind, id, name } = person;
            const recorded = hand_over?.kind === kind && hand_over.name === name;
            return (
              <li
                key={`${kind}-${id}`}
                className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-2 py-3"
              >
                <PersonPhoto src={person.photo} name={name} readAt={readAt} />
                <div className="grid gap-0.5 wrap-anywhere">
                  <p className="font-semibold">{name}</p>
                  <p>{person.about}</p>
                  <p className="tabular-nums">{person.phone ?? "Không có số điện thoại"}</p>
                  {person.sameNameAsBarred && (
                    <p className="font-semibold text-destructive">
                      Trùng tên với người không được đón.
                    </p>
                  )}
                  {!person.mayCollect && (
                    <p className={cn("font-semibold", !person.from && "text-destructive")}>
                      {person.from
                        ? `Được đón từ ${viDate(person.from)}`
                        : `Không được đón lúc này.${records ? " Hỏi ban giám hiệu." : ""}`}
                    </p>
                  )}
                  {recorded && <p className="font-semibold">Đang được ghi là người đã đón.</p>}
                  {records && (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1">
                      {status === "present" && person.mayCollect && !recorded && (
                        <Button
                          variant="secondary"
                          className="max-sm:h-11"
                          aria-label={`${label}, ${child.name}, ${name}, ${person.about}`}
                          onClick={() => onAsk({ act: "hand over", person })}
                        >
                          {label}
                        </Button>
                      )}
                      {kind === "collector" && (
                        <Button
                          variant="quiet"
                          className="max-sm:h-11"
                          aria-label={`Bỏ khỏi danh sách, ${child.name}, ${name}`}
                          onClick={() => onAsk({ act: "end", person })}
                        >
                          Bỏ khỏi danh sách
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {records && hand_over && (
          <Button
            variant="destructive"
            className="max-sm:h-11"
            aria-label={`Ghi nhầm, ${child.name} chưa được đón`}
            onClick={() => onAsk({ act: "hand over" })}
          >
            Ghi nhầm, chưa được đón
          </Button>
        )}
        {records && (
          <Button
            variant="quiet"
            className="max-sm:h-11"
            aria-label={`Thêm người đón ${child.name}`}
            onClick={() => onAsk({ act: "list" })}
          >
            Thêm người đón
          </Button>
        )}
        {bars && (
          <Button
            variant="quiet"
            className="max-sm:h-11"
            aria-label={`Thêm người không được đón ${child.name}`}
            onClick={() => onAsk({ act: "bar" })}
          >
            Thêm người không được đón
          </Button>
        )}
      </div>
    </div>
  );
}

const samePerson = (a: Person, b?: Person) => a.kind === b?.kind && a.id === b.id;

/** What a hand-over rests on, as the screen showed it: what was recorded so far, and for a person
 * that they may collect the child, and who may not. */
const factsOf = (child: PickupChild | undefined, today: string, person?: Person) =>
  JSON.stringify([
    child && (lastOf(child)?.id ?? null),
    person && [
      child?.status,
      child && warningsOf(child, today),
      child && peopleOf(child, today).find((one) => samePerson(one, person)),
    ],
  ]);

/** Why what was pressed no longer holds. */
function changedText(child: PickupChild, now: PickupChild | undefined, person?: Person): string {
  if (!now) return "Trẻ không còn ở lớp này. Đóng lại để xem.";
  const last = lastOf(now);
  if (last && last.id !== lastOf(child)?.id)
    return last.was_handed_over
      ? `Đã có người ghi: ${handOverText(last)}. Đóng lại để xem.`
      : `${last.by_name} vừa sửa: ${child.name} chưa được đón. Đóng lại để xem.`;
  if (now.status !== "present") return "Trẻ không còn được điểm danh có mặt. Đóng lại để xem.";
  const still =
    person && peopleOf(now, "").some((one) => samePerson(one, person) && one.mayCollect);
  return person && !still
    ? `${mayNotText(person.name, child.name)} Đóng lại để xem danh sách mới.`
    : "Danh sách người đón vừa thay đổi. Đóng lại, xem kỹ rồi chọn lại người đón.";
}

/** Records that `person` has collected the child, or without one that nobody has: the last record
 * was a mistake. The child, the person and who may not collect are read back above the button,
 * which waits for a reading of the list made since it was pressed, and gives way to any change. */
function HandOverDialog({
  child,
  person,
  sheet: { school_class: classId, class_name, on },
  today,
  onClose,
  onDone,
}: {
  child: PickupChild;
  person?: Person;
  sheet: PickupSheet;
  today: string;
  onClose: () => void;
  onDone: (row: HandOver) => void;
}) {
  const queryClient = useQueryClient();
  const { queryKey } = pickupQuery(classId, on);
  // The press asked for a reading; another each minute: a permission is withdrawn in a moment.
  const pickup = useQuery({ ...pickupQuery(classId, on), refetchInterval: 60_000 });
  const online = useOnline();
  const unread = !online || pickup.isError || pickup.isPaused;
  const now = pickup.data?.children.find((c) => c.id === child.id);
  const replaced = lastOf(child);
  const corrects = replaced?.id ?? null;
  const sending = useRef(false); // set at the press: the screen knows of it only a moment later
  const finished = useRef(false); // set before `onDone`, which takes the dialog away

  const save = useMutation({
    mutationFn: async () => {
      const { data, response, error } = await api.POST(
        "/api/preschool/classes/{id}/days/{on}/pickup/",
        {
          params: { path: { id: classId, on } },
          body: {
            student: child.id,
            ...(person ? { [person.kind]: person.id } : { was_handed_over: false }),
            corrects,
          } as components["schemas"]["HandOverInput"],
        },
      );
      if (!data) throw handOverFailure(response.status, error, child.name, person?.name);
      return data;
    },
    onSuccess: async (row) => {
      await queryClient.cancelQueries({ queryKey }); // a read from before it was recorded
      finished.current = true;
      onDone(row);
    },
    onError: () => void queryClient.invalidateQueries({ queryKey }),
    onSettled: () => {
      sending.current = false;
    },
  });
  // No answer: it may have been recorded all the same.
  const lost = save.isError && !(save.error instanceof FormFailure);
  const last = lastOf(now);
  const saved =
    lost &&
    last &&
    last.id !== corrects &&
    last.corrects === corrects &&
    (person ? last.kind === person.kind && last.name === person.name : !last.was_handed_over)
      ? last
      : undefined;
  const latest = useRef(onDone);
  latest.current = onDone;
  useEffect(() => {
    if (!saved) return;
    finished.current = true;
    latest.current(saved);
  }, [saved]);

  const changed = factsOf(now, today, person) !== factsOf(child, today, person);
  let warning = formMessage(save.error);
  if (saved || save.isPending) warning = undefined;
  else if (lost && unread)
    warning =
      "Mất kết nối khi đang ghi. Chưa biết lần ghi vừa rồi đã được lưu hay chưa: có mạng lại thì danh sách sẽ cho biết.";
  else if (!online) warning = "Không có mạng: chưa ghi được gì.";
  else if (unread)
    warning = "Không đọc lại được danh sách nên chưa ghi được. Kiểm tra mạng rồi đợi một lát.";
  else if (changed) warning = changedText(child, now, person);
  const waits = !pickup.isFetchedAfterMount || pickup.isFetching;
  const held = waits || unread || changed || save.isPending || !!saved;

  const id = useId();
  const mistake = replaced?.was_handed_over ? replaced : undefined;
  let what: string;
  if (!person)
    what = `Chưa ai đón ${child.name}. Lần ghi ${mistake?.name} đón (${mistake?.by_name} ghi lúc ${hhmm(mistake?.time ?? "")}) là ghi nhầm.`;
  else if (mistake)
    what = `Người đã đón ${child.name} là ${personText(person)}, không phải ${mistake.name}.`;
  else what = `Đã giao ${child.name} cho ${personText(person)}.`;
  const warnings = person ? warningsOf(child, today) : [];
  const warns = warnings.length > 0 || !!person?.sameNameAsBarred;
  const focusBack = useFocusBack(rowOf(child), HEADING);
  const close = () => !save.isPending && onClose();
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          if (!finished.current) return focusBack(event);
          event.preventDefault();
          document.getElementById(HEADING)?.focus(); // the next child is on top again
        }}
      >
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            {mistake ? "Sửa lần đón của" : "Giao"} {child.name}
          </DialogTitle>
          <DialogDescription>
            Hôm nay, ngày {viDate(on)}. Lớp {class_name}. Phụ huynh thấy ngay khi lưu.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-start gap-4">
          {person && (
            <PersonPhoto
              src={person.photo}
              name={person.name}
              readAt={pickup.dataUpdatedAt}
              className="size-28"
            />
          )}
          <p id={`${id}-said`} className="text-lg font-semibold wrap-anywhere">
            {what}
          </p>
        </div>
        {/* Next to the button: whoever presses it has it in sight. */}
        {warns && (
          <Warnings id={`${id}-warnings`}>
            {warnings.map(({ key, text, note }) => (
              <Warning key={key} text={text} note={note} />
            ))}
            {person?.sameNameAsBarred && (
              <Warning
                text={`${person.name} trùng tên với người không được đón.`}
                note="Xem giấy tờ và hỏi phụ huynh trước khi giao trẻ."
              />
            )}
          </Warnings>
        )}
        <FormError message={warning} />
        {!warning && (
          <p role="status" className="min-h-5 text-sm italic text-ink-3">
            {save.isPending ? "Đang ghi…" : waits && "Đang đọc lại danh sách…"}
          </p>
        )}
        <DialogFooter>
          <Button
            variant="secondary"
            className="max-sm:h-11"
            disabled={save.isPending}
            onClick={close}
          >
            Đóng
          </Button>
          {/* aria-disabled, not disabled: a disabled button drops the keyboard focus. */}
          <Button
            variant={person ? "default" : "destructive"}
            className="aria-disabled:opacity-50 max-sm:h-11"
            aria-disabled={held || undefined}
            aria-describedby={`${id}-said${warns ? ` ${id}-warnings` : ""}`}
            onClick={() => {
              if (held || sending.current) return;
              sending.current = true;
              save.mutate();
            }}
          >
            {person && (mistake ? "Lưu, phụ huynh thấy ngay" : "Xác nhận đã giao trẻ")}
            {!person && "Ghi là chưa được đón"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The principal board writes down whom the School does not let collect the child. */
function BarDialog({
  child,
  now,
  today,
  ...dialog
}: { child: PickupChild; now?: PickupChild; today: string } & Pick<
  React.ComponentProps<typeof PickupDialog>,
  "queryKey" | "onDone" | "onClose" | "rowId" | "otherwiseId"
>) {
  const [who, setWho] = useState("");
  const [guardian, setGuardian] = useState("");
  const [fromOn, setFromOn] = useState(today);
  const [document, setDocument] = useState<File>();
  return (
    <PickupDialog
      {...dialog}
      title={`Người không được đón ${child.name}`}
      lead="Giáo viên của lớp thấy cảnh báo này mỗi khi giao trẻ. Phụ huynh không thấy."
      label="Lưu"
      typed={!!who || !!guardian || !!document}
      // Nothing else refuses the same bar a second time, and ending one leaves the other.
      done={now?.bars.some(
        (bar) =>
          !child.bars.some(({ id }) => id === bar.id) &&
          bar.who === who.trim() &&
          String(bar.guardian ?? "") === guardian &&
          bar.from_on === fromOn,
      )}
      send={() => {
        if (document && document.size > MAX_DOCUMENT_MB * 1024 * 1024)
          throw pickupFailure(400, { document: ["too_large"] });
        return api.POST("/api/preschool/students/{id}/pickup-bars/", {
          params: { path: { id: child.id } },
          body: {} as components["schemas"]["PickupBarInput"], // the form is what is sent
          bodySerializer: asForm({ who, guardian, from_on: fromOn, document }),
        });
      }}
    >
      {(error, busy) => (
        <>
          <PickupInput
            id="who"
            label="Ai không được đón"
            required
            maxLength={300}
            value={who}
            disabled={busy}
            error={error}
            onChange={(event) => setWho(event.target.value)}
          />
          <Field
            id="guardian"
            label="Là phụ huynh nào của trẻ"
            error={fieldError(error, "guardian")}
          >
            <NativeSelect
              id="guardian"
              className="max-sm:h-11"
              value={guardian}
              disabled={busy}
              aria-invalid={!!fieldError(error, "guardian") || undefined}
              aria-describedby="guardian-note"
              onChange={(event) => setGuardian(event.target.value)}
            >
              <option value="">Không phải phụ huynh có tên ở trường</option>
              {peopleOf(child, today)
                .filter(({ kind }) => kind === "guardian")
                .map((person) => (
                  <option key={person.id} value={person.id}>
                    {personText(person)}
                  </option>
                ))}
            </NativeSelect>
            <p id="guardian-note" className="text-sm text-ink-3">
              Chọn phụ huynh thì máy chặn: người đó, và những người họ đã thêm, không được ghi là
              người đón. Không chọn thì chỉ có cảnh báo, máy không tự chặn.
            </p>
          </Field>
          <PickupInput
            id="from_on"
            label="Từ ngày"
            type="date"
            lang="vi"
            required
            value={fromOn}
            disabled={busy}
            error={error}
            onChange={(event) => setFromOn(event.target.value)}
          />
          <PickupInput
            id="document"
            label={`Giấy tờ kèm theo (không bắt buộc; PDF, JPEG hoặc PNG, tối đa ${MAX_DOCUMENT_MB} MB)`}
            type="file"
            accept="application/pdf,image/jpeg,image/png"
            disabled={busy}
            error={error}
            onChange={(event) => setDocument(event.target.files?.[0])}
          />
        </>
      )}
    </PickupDialog>
  );
}
