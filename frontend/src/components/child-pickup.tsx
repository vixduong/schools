import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { api } from "@/api/client";
import {
  type Child,
  childPickupKey,
  type Collector,
  collectorsQuery,
  type DayPermission,
  dayPermissionsQuery,
  handOversQuery,
} from "@/api/portal";
import type { HandOver } from "@/api/preschool";
import { meQuery } from "@/api/queries";
import type { components } from "@/api/schema";
import { CollectorDialog, PersonPhoto, PickupDialog, PickupInput } from "@/components/pickup-parts";
import { Button } from "@/components/ui/button";
import { shiftDay, viDate } from "@/lib/attendance";
import { reachesStudent } from "@/lib/capabilities";
import { momentOn } from "@/lib/medicine";
import { familyDay, OLD_AFTER_MS } from "@/lib/pickup";
import { schoolClock } from "@/lib/timetable";
import { useNow } from "@/lib/use-now";
import { useOnline } from "@/lib/use-online";

const HEADING = "child-pickup";
const BLOCK = "child-pickup-block";
const SHOWN = 3; // days before the older ones are asked for
const ASK = "Không đón được. Hãy hỏi nhà trường.";

/** "hôm nay, 25/12/2026" or "Thứ Bảy, 26/12/2026". */
function dayText(on: string, today: string): string {
  if (on === today) return `hôm nay, ${viDate(on)}`;
  const weekday = new Date(`${on}T00:00:00`).toLocaleDateString("vi-VN", { weekday: "long" });
  return `${weekday}, ${viDate(on)}`;
}

type Asked =
  | { act: "permit" | "list" }
  | { act: "withdraw"; permission: DayPermission }
  | { act: "end"; collector: Collector };

/** Who collected one Preschool child, who may on one day, and who may always. Keyed by child where
 * it is used. */
export function ChildPickupBlock({ child }: { child: Child }) {
  const { data: me } = useSuspenseQuery(meQuery);
  const queryClient = useQueryClient();
  const now = useNow();
  const today = schoolClock(now).day;
  const online = useOnline();
  const collectors = useQuery(collectorsQuery(child.id));
  const permissions = useQuery(dayPermissionsQuery(child.id));
  const handOvers = useQuery(handOversQuery(child.id));
  const [asked, setAsked] = useState<Asked>();
  const [said, setSaid] = useState("");
  const [all, setAll] = useState(false);
  const queries = [collectors, permissions, handOvers];
  const unread = !online || queries.some((query) => query.isError || query.isPaused);
  const readAt = Math.min(...queries.map((query) => query.dataUpdatedAt)); // 0: not all are read
  const queryKey = childPickupKey(child.id);
  if (!reachesStudent(me, "pickup.manage", child.id)) return null;

  const ask = (what: Asked) => {
    setSaid("");
    // The child may have been collected since the lists were read.
    void queryClient.invalidateQueries({ queryKey });
    setAsked(what);
  };
  const finish = (words: string) => {
    setSaid(words);
    setAsked(undefined);
  };
  const rowsOf = (on: string) => (handOvers.data ?? []).filter((row) => row.on === on);
  const before = [...new Set(handOvers.data?.map((row) => row.on))].filter((on) => on < today);
  const dialog = {
    queryKey,
    rowId: BLOCK,
    otherwiseId: HEADING,
    onClose: () => setAsked(undefined),
  };

  if (queries.some((query) => query.data === null))
    return (
      <Block>
        <p>Việc đón {child.name} cần làm trực tiếp với nhà trường. Hãy hỏi nhà trường.</p>
      </Block>
    );
  return (
    <Block>
      <p role="status" className="font-semibold wrap-anywhere empty:hidden">
        {said}
      </p>
      {unread && (
        <p role="alert" className="text-destructive">
          {online ? "Không tải được hết phần đón trẻ." : "Không có mạng."}{" "}
          {queries.some((query) => query.data) && "Dưới đây là bản đọc trước đó, có thể đã cũ. "}
          Kiểm tra mạng rồi đọc lại.
        </p>
      )}
      {(readAt > 0 || unread) && (
        <div className="flex flex-wrap items-center gap-x-3 text-sm">
          {readAt > 0 && (
            <p className="text-ink-3 tabular-nums">
              Đọc lúc {momentOn(readAt, today)}.
              {!unread && now.getTime() - readAt > OLD_AFTER_MS && (
                <span className="font-semibold text-foreground"> Có thể đã cũ.</span>
              )}
            </p>
          )}
          <Button
            variant="quiet"
            className="max-sm:h-11"
            disabled={queries.some((query) => query.isFetching)}
            onClick={() => void queryClient.invalidateQueries({ queryKey })}
          >
            Đọc lại
          </Button>
        </div>
      )}
      {!unread && queries.some((query) => query.isPending) && (
        <p className="italic text-ink-3">Đang tải…</p>
      )}
      {handOvers.data && (
        <ul aria-label="Ai đã đón" className="divide-y divide-border">
          <Day on={today} rows={rowsOf(today)} today={today} />
          {before.slice(0, all ? undefined : SHOWN).map((on) => (
            <Day key={on} on={on} rows={rowsOf(on)} today={today} />
          ))}
        </ul>
      )}
      {!all && before.length > SHOWN && (
        <Button
          variant="quiet"
          className="justify-self-start max-sm:h-11"
          onClick={() => setAll(true)}
        >
          Xem thêm {before.length - SHOWN} ngày
        </Button>
      )}

      <h3 className="mt-2 text-lg font-semibold">Người khác đón một ngày</h3>
      {permissions.data?.length === 0 && <p className="italic text-ink-3">Chưa cho phép ai.</p>}
      {!!permissions.data?.length && (
        <ul aria-label="Đã cho phép đón" className="divide-y divide-border">
          {permissions.data.map((permission) => (
            <li
              key={permission.id}
              id={`permission-${permission.id}`}
              className="grid gap-0.5 py-3 wrap-anywhere"
            >
              <p className="font-semibold">{permission.name}</p>
              <p className="tabular-nums">{permission.phone}</p>
              <p className="tabular-nums first-letter:uppercase">{dayText(permission.on, today)}</p>
              <p className="text-sm text-ink-3">{permission.given_by_name} cho phép</p>
              {permission.used && (
                <p className="font-semibold">Giấy phép đã được ghi một lần, không dùng lại được.</p>
              )}
              {!permission.used && permission.ask_the_school && (
                <p className="font-semibold">{ASK}</p>
              )}
              {!permission.used && (
                <Button
                  variant="quiet"
                  className="justify-self-start max-sm:h-11"
                  aria-label={`Rút giấy phép, ${permission.name}, ${dayText(permission.on, today)}`}
                  onClick={() => ask({ act: "withdraw", permission })}
                >
                  Rút giấy phép
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <Button
        variant="secondary"
        className="justify-self-start max-sm:h-11"
        onClick={() => ask({ act: "permit" })}
      >
        Cho người khác đón một ngày
      </Button>

      <h3 className="mt-2 text-lg font-semibold">Danh sách người đón</h3>
      {collectors.data?.length === 0 && (
        <p className="italic text-ink-3">Chưa có ai ngoài phụ huynh có tên ở trường.</p>
      )}
      {!!collectors.data?.length && (
        <ul aria-label="Danh sách người đón" className="divide-y divide-border">
          {collectors.data.map((collector) => (
            <Listed
              key={collector.id}
              child={child}
              collector={collector}
              today={today}
              readAt={collectors.dataUpdatedAt}
              onEnd={() => ask({ act: "end", collector })}
            />
          ))}
        </ul>
      )}
      <Button
        variant="secondary"
        className="justify-self-start max-sm:h-11"
        onClick={() => ask({ act: "list" })}
      >
        Thêm người đón
      </Button>

      {asked?.act === "permit" && (
        <PermitDialog
          {...dialog}
          child={child}
          today={today}
          onDone={(saved) =>
            finish(
              saved?.ask_the_school
                ? `Đã lưu, nhưng ${saved.name} chưa đón được ${child.name}. Hãy hỏi nhà trường.`
                : `Đã lưu: ${saved?.name} được đón ${child.name} ${dayText(saved?.on ?? today, today)}.`,
            )
          }
        />
      )}
      {asked?.act === "withdraw" && (
        <WithdrawDialog
          {...dialog}
          child={child}
          permission={asked.permission}
          now={permissions.data ?? undefined}
          today={today}
          onDone={() => {
            queryClient.setQueryData(dayPermissionsQuery(child.id).queryKey, (list) =>
              list?.filter(({ id }) => id !== asked.permission.id),
            );
            finish(
              `Đã rút giấy phép: ${asked.permission.name} đón ${child.name} ${dayText(asked.permission.on, today)}.`,
            );
          }}
        />
      )}
      {asked?.act === "list" && (
        <CollectorDialog
          {...dialog}
          child={child}
          firstDay={today}
          lead={`Người trong danh sách đón ${child.name} được mọi ngày, cho đến khi bạn bỏ họ khỏi danh sách. Giáo viên của lớp thấy ảnh và số điện thoại.`}
          send={(bodySerializer) =>
            api.POST("/api/portal/children/{id}/collectors/", {
              params: { path: { id: child.id } },
              body: {} as components["schemas"]["CollectorInput"], // the form is what is sent
              bodySerializer,
            })
          }
          onDone={(saved) =>
            finish(
              saved?.ask_the_school
                ? `Đã thêm, nhưng ${saved.name} chưa đón được ${child.name}. Hãy hỏi nhà trường.`
                : `Đã thêm ${saved?.name} vào danh sách đón ${child.name}.`,
            )
          }
        />
      )}
      {asked?.act === "end" && (
        <PickupDialog
          {...dialog}
          rowId={`collector-${asked.collector.id}`}
          title={`Bỏ ${asked.collector.name} khỏi danh sách đón ${child.name}?`}
          lead="Từ lúc này người này không còn trong danh sách đón. Giấy phép đón một ngày, nếu có, phải rút riêng."
          label="Bỏ khỏi danh sách"
          destructive
          done={!!collectors.data && !collectors.data.some(({ id }) => id === asked.collector.id)}
          send={() =>
            api.POST("/api/portal/children/{id}/collectors/{collector}/end/", {
              params: { path: { id: child.id, collector: asked.collector.id } },
            })
          }
          onDone={() => {
            queryClient.setQueryData(collectorsQuery(child.id).queryKey, (list) =>
              list?.filter(({ id }) => id !== asked.collector.id),
            );
            finish(`${asked.collector.name} không còn trong danh sách đón ${child.name}.`);
          }}
        >
          {() => (
            <p className="wrap-anywhere">
              {asked.collector.name} ({asked.collector.relation}), số điện thoại{" "}
              {asked.collector.phone}
            </p>
          )}
        </PickupDialog>
      )}
    </Block>
  );
}

function Block({ children }: { children: ReactNode }) {
  return (
    <section id={BLOCK} aria-labelledby={HEADING} className="mt-8 grid max-w-xl gap-3">
      <h2 id={HEADING} tabIndex={-1} className="font-serif text-2xl font-bold outline-none">
        Đón trẻ
      </h2>
      {children}
    </section>
  );
}

function Day({ on, rows, today }: { on: string; rows: HandOver[]; today: string }) {
  const { now, mistakes } = familyDay(rows, on === today);
  return (
    <li className="py-2 wrap-anywhere">
      <p className="tabular-nums">
        <span className="font-semibold">{on === today ? "Hôm nay" : viDate(on)}:</span> {now}
      </p>
      {mistakes.map((mistake) => (
        <p key={mistake} className="text-sm tabular-nums">
          {mistake}
        </p>
      ))}
    </li>
  );
}

function Listed({
  child,
  collector,
  today,
  readAt,
  onEnd,
}: {
  child: Child;
  collector: Collector;
  today: string;
  readAt: number;
  onEnd: () => void;
}) {
  const { id, name, relation, phone, from_on, added_by, added_by_name: adder } = collector;
  let by = `${adder} thêm`;
  if (added_by === "school") by = `Giáo viên ${adder} thêm theo lời phụ huynh`;
  else if (added_by === "former_guardian")
    by = `${adder} thêm, nay không còn là phụ huynh của trẻ ở trường.${
      collector.ask_the_school ? "" : " Người này vẫn đón được trẻ."
    }`;
  return (
    <li
      id={`collector-${id}`}
      className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 py-3"
    >
      <PersonPhoto
        name={name}
        readAt={readAt}
        src={
          collector.has_photo
            ? `/api/portal/children/${child.id}/collectors/${id}/photo/`
            : undefined
        }
      />
      <div className="grid gap-0.5 wrap-anywhere">
        <p className="font-semibold">{name}</p>
        <p>{relation}</p>
        <p className="tabular-nums">{phone}</p>
        <p className="text-sm text-ink-3">{by}</p>
        {collector.ask_the_school && <p className="font-semibold">{ASK}</p>}
        {!collector.ask_the_school && from_on > today && (
          <p className="font-semibold">Đón được từ {viDate(from_on)}</p>
        )}
        <Button
          variant="quiet"
          className="justify-self-start max-sm:h-11"
          aria-label={`Bỏ khỏi danh sách, ${name}`}
          onClick={onEnd}
        >
          Bỏ khỏi danh sách
        </Button>
      </div>
    </li>
  );
}

type OfPermission = Pick<
  React.ComponentProps<typeof PickupDialog<DayPermission>>,
  "queryKey" | "onDone" | "onClose" | "rowId" | "otherwiseId"
> & { child: Child; today: string };

/** Lets somebody collect the child on one day: who, whom and when are read back above the button. */
function PermitDialog({ child, today, ...dialog }: OfPermission) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [on, setOn] = useState(today);
  return (
    <PickupDialog<DayPermission>
      {...dialog}
      title={`Cho người khác đón ${child.name} một ngày`}
      lead="Người này đón được một lần, trong ngày đã chọn. Bạn rút lại được khi chưa có ai đón."
      label="Cho phép đón"
      describedBy="permit-said"
      typed={!!name || !!phone}
      send={() =>
        api.POST("/api/portal/children/{id}/day-permissions/", {
          params: { path: { id: child.id } },
          body: { on, name, phone } as DayPermission,
        })
      }
    >
      {(error, busy) => (
        <>
          <PickupInput
            id="name"
            label="Họ tên"
            required
            maxLength={150}
            value={name}
            disabled={busy}
            error={error}
            onChange={(event) => setName(event.target.value)}
          />
          <PickupInput
            id="phone"
            label="Số điện thoại"
            type="tel"
            required
            maxLength={20}
            value={phone}
            disabled={busy}
            error={error}
            onChange={(event) => setPhone(event.target.value)}
          />
          <PickupInput
            id="on"
            label="Ngày đón"
            type="date"
            lang="vi"
            required
            min={today}
            max={shiftDay(today, 14)}
            value={on}
            disabled={busy}
            error={error}
            onChange={(event) => setOn(event.target.value)}
          />
          <p
            id="permit-said"
            className="border-y border-border py-3 text-lg font-semibold wrap-anywhere"
          >
            {name.trim() || "…"} được đón {child.name} {on ? dayText(on, today) : "…"}.
          </p>
        </>
      )}
    </PickupDialog>
  );
}

function WithdrawDialog({
  child,
  permission,
  now,
  today,
  ...dialog
}: OfPermission & { permission: DayPermission; now?: DayPermission[] }) {
  const { id, name, phone, on } = permission;
  const live = now?.find((one) => one.id === id);
  return (
    <PickupDialog<DayPermission>
      {...dialog}
      rowId={`permission-${id}`}
      title={`Rút giấy phép đón ${child.name}?`}
      lead="Người này sẽ không đón được trẻ theo giấy phép này nữa. Nếu có tên trong danh sách người đón thì vẫn đón được."
      label="Rút giấy phép"
      destructive
      // The list has only today and later: one of a day that is over has not been withdrawn.
      done={!!now && !live && on >= today}
      blocked={
        live?.used
          ? "Không rút được: giấy phép này đã được ghi một lần. Đóng lại để xem ai đã đón."
          : undefined
      }
      send={() =>
        api.POST("/api/portal/children/{id}/day-permissions/{permission}/withdraw/", {
          params: { path: { id: child.id, permission: id } },
        })
      }
    >
      {() => (
        <p className="wrap-anywhere">
          {name}, số điện thoại {phone}, đón {child.name} {dayText(on, today)}.
        </p>
      )}
    </PickupDialog>
  );
}
