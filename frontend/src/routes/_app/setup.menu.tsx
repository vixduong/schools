import {
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { menuQuery, type MenuMeal, readMenu, type StaffMenuWeek } from "@/api/preschool";
import { meQuery } from "@/api/queries";
import { Field, FormError, formMessage } from "@/components/auth-page";
import { ConflictChoice } from "@/components/draft-controls";
import { MenuDays, MenuUnread, NotChecked } from "@/components/menu-week";
import { PageHead } from "@/components/page-head";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { mondayOf, shiftDay } from "@/lib/attendance";
import { readsMenu } from "@/lib/capabilities";
import { useUnkeptText } from "@/lib/drafts";
import { byRule } from "@/lib/medicine";
import { daysOf, MEALS, menuDay, weekText } from "@/lib/menu";
import { FormFailure } from "@/lib/messages";
import { schoolClock } from "@/lib/timetable";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

/** The day an address names, if it is one. */
const dayIn = (value: unknown) => {
  const day = String(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)) ? day : undefined;
};

export const Route = createFileRoute("/_app/setup/menu")({
  validateSearch: (search: Record<string, unknown>): { week?: string } => ({
    week: dayIn(search.week),
  }),
  component: Screen,
});

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const reads = readsMenu(me);
  return (
    <section className="grid gap-6">
      <PageHead
        title="Thực đơn"
        lead={reads ? "Món ăn của trẻ mầm non, theo tuần." : "Bạn không có quyền xem thực đơn."}
        art="subjects"
      />
      {reads && <Week />}
    </section>
  );
}

function Week() {
  const { week } = Route.useSearch();
  const today = schoolClock(useNow()).day;
  const [opened] = useState(today); // past Sunday midnight the page stays on the week typed in
  const monday = mondayOf(week ?? opened);
  const menu = useQuery(menuQuery(monday));
  return (
    <>
      <div className="grid gap-3">
        <h2 className="font-serif text-2xl font-bold tabular-nums">{weekText(monday, today)}</h2>
        <nav aria-label="Tuần" className="flex max-w-4xl justify-between gap-4">
          <Button asChild variant="secondary" className="max-sm:h-11">
            <Link to="/setup/menu" search={{ week: shiftDay(monday, -7) }}>
              Tuần trước
            </Link>
          </Button>
          <Button asChild variant="secondary" className="max-sm:h-11">
            <Link to="/setup/menu" search={{ week: shiftDay(monday, 7) }}>
              Tuần sau
            </Link>
          </Button>
        </nav>
        <NotChecked />
        <MenuUnread menu={menu} />
      </div>
      {menu.data?.can_write ? (
        <MenuForm key={monday} menu={menu.data} monday={monday} today={today} />
      ) : (
        <MenuDays menu={menu} monday={monday} today={today} />
      )}
    </>
  );
}

type Slot = Pick<MenuMeal, "on" | "meal">;
/** What is typed for a meal, and what the menu said when it was. */
type Edits = Record<string, { text: string; seen: string }>;
const keyOf = ({ on, meal }: Slot) => `${on}-${meal}`;
const textIn = (menu: StaffMenuWeek, { on, meal }: Slot) =>
  menu.meals.find((one) => one.on === on && one.meal === meal)?.text ?? "";

/** The week, to write. Only what was changed is sent: the other meals may be a colleague's. */
function MenuForm({ menu, monday, today }: { menu: StaffMenuWeek; monday: string; today: string }) {
  const queryClient = useQueryClient();
  const { queryKey } = menuQuery(monday);
  const form = useRef<HTMLFormElement>(null);
  const [edits, setEdits] = useState<Edits>({});
  const [savedAt, setSavedAt] = useState<string>();
  const slots = daysOf(monday).flatMap((on) => MEALS.map(({ value: meal }) => ({ on, meal })));
  const changedIn = (now: StaffMenuWeek, typed: Edits) =>
    slots.filter((slot) => {
      const edit = typed[keyOf(slot)];
      return edit && edit.text.trim() !== textIn(now, slot);
    });
  const conflictsIn = (now: StaffMenuWeek, typed: Edits) =>
    changedIn(now, typed).filter((slot) => typed[keyOf(slot)]?.seen !== textIn(now, slot));
  const changed = changedIn(menu, edits);
  const conflicts = conflictsIn(menu, edits);
  useUnkeptText(
    changed.length > 0,
    `Còn ${changed.length} bữa chưa lưu và sẽ mất. Vẫn rời tuần này?`,
  );

  const set = (slot: Slot, text: string, seen: string) =>
    setEdits((current) => ({ ...current, [keyOf(slot)]: { text, seen } }));
  const drop = (slot: Slot) => setEdits(({ [keyOf(slot)]: _dropped, ...others }) => others);

  const save = useMutation({
    mutationFn: async (typed: Edits) => {
      // The server keeps the last word of two: whether somebody wrote meanwhile is looked at first.
      // shortcut: a save in the moment between the two requests is not seen, send `expected` once
      // the API takes it.
      const now = await readMenu(monday);
      queryClient.setQueryData(queryKey, now);
      if (conflictsIn(now, typed).length)
        throw new FormFailure(
          "Chưa lưu: người khác vừa ghi thực đơn tuần này. Xem lại rồi lưu.",
          {},
        );
      const { data, response, error } = await api.PUT("/api/preschool/menu/", {
        params: { query: { week: monday } },
        body: {
          meals: changedIn(now, typed).map((slot) => ({
            ...slot,
            text: typed[keyOf(slot)]!.text.trim(),
          })),
        },
      });
      if (!data)
        throw byRule(
          response.status,
          error,
          {},
          "Bạn không còn quyền ghi thực đơn. Tải lại trang để xem.",
          "Chưa lưu được thực đơn. Xem lại rồi lưu lại.",
        );
      return data;
    },
    onSuccess: async (saved) => {
      await queryClient.cancelQueries({ queryKey }); // a read from before the save
      queryClient.setQueryData(queryKey, saved);
      setEdits({}); // the fields were held meanwhile
      setSavedAt(schoolClock(new Date()).time);
    },
    // Said at once, without waiting for the read.
    onError: () => void queryClient.invalidateQueries({ queryKey }),
  });
  // A save whose answer was lost may be on the server: the form waits until the week is read again.
  // A read paused offline does not hold it.
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const busy = save.isPending || (save.isError && reading);
  const showConflict = () =>
    form.current?.querySelector<HTMLElement>("[data-conflict] button")?.focus();
  const shown = useRef<Error>(null); // once per refusal: a later read must not move the focus
  useEffect(() => {
    if (busy || !conflicts.length || !save.error || shown.current === save.error) return;
    shown.current = save.error;
    showConflict();
  }, [busy, conflicts.length, save.error]);

  let status = savedAt ? `Đã lưu lúc ${savedAt}.` : "";
  if (save.isPending) status = "Đang lưu…";
  else if (conflicts.length) status = `${conflicts.length} bữa cần xem lại.`;
  else if (changed.length) status = `Chưa lưu ${changed.length} bữa.`;
  return (
    <form
      ref={form}
      noValidate
      autoComplete="off"
      className="grid max-w-4xl gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || !changed.length) return;
        if (conflicts.length) showConflict();
        else save.mutate(edits);
      }}
    >
      <p className="text-ink-3">Phụ huynh và giáo viên mầm non thấy ngay khi lưu.</p>
      <div
        // What takes the focus is not left under the bar below or the header.
        className="divide-y divide-border [&_button]:scroll-my-40 [&_textarea]:scroll-my-40"
      >
        {daysOf(monday).map((on) => (
          <fieldset
            key={on}
            disabled={busy}
            className={cn("min-w-0 px-2 py-4", on === today && "bg-[var(--color-select)]")}
          >
            <legend className="sr-only">{menuDay(on)}</legend>
            <p aria-hidden className="mb-2 font-semibold tabular-nums">
              {on === today && "Hôm nay, "}
              {menuDay(on)}
            </p>
            <div className="grid items-start gap-4 sm:grid-cols-3">
              {MEALS.map(({ value: meal, label }) => {
                const slot = { on, meal };
                const saved = textIn(menu, slot);
                const edit = edits[keyOf(slot)];
                const id = `menu-${keyOf(slot)}`;
                return (
                  <div key={meal} className="grid gap-1">
                    <Field id={id} label={label}>
                      <Textarea
                        id={id}
                        className="field-sizing-content min-h-20"
                        maxLength={500}
                        value={edit?.text ?? saved}
                        // A change keeps what it was first typed over: a refetch must not move it.
                        onChange={(event) => set(slot, event.target.value, edit?.seen ?? saved)}
                      />
                    </Field>
                    {conflicts.some((one) => keyOf(one) === keyOf(slot)) && (
                      <div data-conflict className="grid gap-2 text-sm">
                        <p className="text-destructive wrap-anywhere whitespace-pre-line">
                          {saved
                            ? `Người khác đã ghi: ${saved}`
                            : "Người khác đã bỏ món của bữa này."}
                        </p>
                        <ConflictChoice
                          name={`${label} ${menuDay(on)}`}
                          takeLabel="Dùng bản đang có"
                          disabled={busy}
                          // The buttons go once used: the focus stays on the meal.
                          onKeep={() => {
                            set(slot, edit!.text, saved);
                            document.getElementById(id)?.focus();
                          }}
                          onTake={() => {
                            drop(slot);
                            document.getElementById(id)?.focus();
                          }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </fieldset>
        ))}
      </div>
      {/* In reach of the thumb, and a failure in sight, wherever the week is scrolled to. */}
      <div className="sticky bottom-0 z-[var(--z-raised)] -mx-2 grid gap-2 border-t-[1.5px] border-foreground bg-background px-2 py-3">
        {/* Without an answer, the week read again says whether it was saved. */}
        <FormError message={changed.length > 0 ? formMessage(save.error) : undefined} />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button type="submit" className="max-sm:h-11" disabled={busy || !changed.length}>
            Lưu thực đơn
          </Button>
          <p
            role="status"
            className={cn("text-sm italic", conflicts.length ? "text-destructive" : "text-ink-3")}
          >
            {status}
          </p>
        </div>
      </div>
    </form>
  );
}
