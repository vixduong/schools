import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment, type ReactNode, useState } from "react";
import { api } from "@/api/client";
import { leaveChildrenQuery } from "@/api/leave";
import { receivedNoticesQuery } from "@/api/notices";
import {
  type Child,
  type ChildAverage,
  type ChildReportCard,
  type ChildResults,
  type ChildTrait,
  type PrimaryChildResults,
  childDayQuery,
  childTodayQuery,
  childReportCardsQuery,
  childResultsQuery,
  childrenQuery,
  childScoresQuery,
  childTestResultsQuery,
  handOversQuery,
} from "@/api/portal";
import { meQuery } from "@/api/queries";
import { ActivitiesBlock } from "@/components/activities-block";
import { Field } from "@/components/auth-page";
import { ChildDaysBlock } from "@/components/child-days";
import { ChildHealthBlock } from "@/components/child-health";
import { ChildMedicineBlock } from "@/components/child-medicine";
import { ChildMenuBlock } from "@/components/child-menu";
import { ChildObservationsBlock } from "@/components/child-observations";
import { ChannelConsents } from "@/components/channel-consents";
import { ChildPickupBlock } from "@/components/child-pickup";
import { ChildSigns } from "@/components/child-signs";
import { LeaveBlock } from "@/components/leave-block";
import { MyTestTickets } from "@/components/my-test-tickets";
import { PageHead } from "@/components/page-head";
import { Download } from "@/components/report-card-files";
import { Group, Value } from "@/components/result-parts";
import { TransferBlock } from "@/components/transfer-block";
import { NativeSelect } from "@/components/ui/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { STATUSES, viDate } from "@/lib/attendance";
import { conductLabel, labelOf } from "@/lib/conduct";
import { reach, reachesStudent } from "@/lib/capabilities";
import { type Next, useUnkeptText } from "@/lib/drafts";
import { columnLabel, formatAverage, formatScore, LEVELS, resultLabel } from "@/lib/grades";
import { sentDay } from "@/lib/notices";
import { familyDay } from "@/lib/pickup";
import { CHILD_PARTS, type ChildPart, markText, partSearch } from "@/lib/preschool";
import { ANNUAL_RATING, AWARD, PRIMARY_AWARD, PROMOTION, TRAIT_LEVEL } from "@/lib/results";
import { hhmm, schoolClock } from "@/lib/timetable";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/guardian")({
  // The part is looked up in the screen: what is imported for it here would load with the first page.
  validateSearch: (search: Record<string, unknown>): { child?: number; part?: string } => ({
    child: Number(search.child) || undefined,
    part: typeof search.part === "string" ? search.part : undefined,
  }),
  component: Screen,
});

const LOADING = <p className="italic text-ink-3">Đang tải…</p>;

function Failed({ what }: { what: string }) {
  return (
    <p role="alert" className="text-destructive">
      Không tải được {what}. Kiểm tra mạng rồi tải lại trang.
    </p>
  );
}

function Block({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-8 grid gap-3">
      <h2 id={id} className="font-serif text-2xl font-bold">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** The child the address names, else the first. */
const childOf = (children: Child[] | undefined, id?: number) =>
  children?.find((child) => child.id === id) ?? children?.[0];

/** Whether an address shows the child, whose typed text then stays. */
const showing =
  (child: Child, children: Child[]) =>
  ({ pathname, search }: Next) =>
    pathname === "/guardian" &&
    childOf(children, (search as { child?: number }).child)?.id === child.id;

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const children = useQuery(childrenQuery);
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const child = childOf(children.data, search.child);
  // Read before, the list stays when it cannot be read again: what is typed is under it.
  if (!children.data) return children.isError ? <Failed what="danh sách học sinh" /> : LOADING;
  return (
    <section>
      {!child ? (
        <>
          <PageHead
            title="Học tập"
            lead="Chưa có học sinh nào gắn với tài khoản này."
            art="guardian"
          />
          <ChannelConsents />
        </>
      ) : (
        <>
          {children.data.length > 1 && (
            <fieldset className="mb-6 flex flex-wrap items-center gap-2">
              <legend className="sr-only">Chọn học sinh</legend>
              {children.data.map((c) => (
                <label
                  key={c.id}
                  className={cn(
                    "cursor-pointer rounded-full border-[1.5px] border-foreground px-4 py-1.5 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                    c.id === child.id ? "bg-primary text-primary-foreground" : "hover:bg-secondary",
                  )}
                >
                  <input
                    type="radio"
                    className="sr-only"
                    name="child"
                    value={c.id}
                    checked={c.id === child.id}
                    onChange={() => navigate({ search: { child: c.id, part: search.part } })}
                  />
                  {c.name}
                </label>
              ))}
            </fieldset>
          )}
          <PageHead
            title={child.name}
            lead={child.left ? "Đã rời trường" : child.class_name ? `Lớp ${child.class_name}` : ""}
            art="guardian"
          />
          {reach(me, "tests.take") && <MyTestTickets account={me.account.id} />}
          {child.form === "preschool" ? (
            <PreschoolChild
              key={child.id}
              child={child}
              family={children.data}
              part={search.part}
            />
          ) : (
            <div className={COLUMNS}>
              <div>
                <Today child={child} />
                <Scores child={child} />
                {/* Keyed: a chosen term or a failed download is of one child. */}
                <Results key={`results-${child.id}`} child={child} />
                {!child.left && (
                  <ChildObservationsBlock key={`preschool-${child.id}`} child={child} movedUp />
                )}
              </div>
              <div>
                <ActivitiesBlock key={`activities-${child.id}`} child={child} />
                <ReportCards key={`cards-${child.id}`} child={child} />
                <Leave child={child} family={children.data} />
                <Notices />
                <ChannelConsents />
                {/* Last: a family needs it once, if ever. */}
                <TransferBlock key={`transfer-${child.id}`} child={child} />
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

const COLUMNS = "grid gap-x-16 lg:grid-cols-2 [&_section]:mt-0 [&_section]:pt-8";

/** The page of a Preschool child in parts, keyed by child: the first screen has today, the others are
 * read when they are opened. */
function PreschoolChild({ child, family, part }: { child: Child; family: Child[]; part?: string }) {
  const { data: me } = useSuspenseQuery(meQuery);
  const navigate = Route.useNavigate();
  const [asking, setAsking] = useState(false); // a request for medicine is typed
  useUnkeptText(asking, "Yêu cầu cho thuốc chưa gửi. Bỏ những gì đã nhập?", showing(child, family));
  const parts = (Object.keys(CHILD_PARTS) as ChildPart[]).filter(
    (one) => one !== "pickup" || reachesStudent(me, "pickup.manage", child.id),
  );
  const open = parts.find((one) => one === part) ?? "today";
  const [leaveOpened, setLeaveOpened] = useState(false);
  if (open === "leave" && !leaveOpened) setLeaveOpened(true);
  // Health, medicine, pick-up and the rest end with the leaving.
  if (child.left)
    return (
      <div className={COLUMNS}>
        <ChildObservationsBlock child={child} />
        <div>
          <Notices />
          <ChannelConsents />
        </div>
      </div>
    );
  return (
    <>
      <ChildSigns child={child} open={open} />
      <Tabs
        value={open}
        // A tab is opened by a press, not by the focus: that would be a second step in the history.
        activationMode="manual"
        onValueChange={(to) =>
          navigate({ search: partSearch(child.id, to as ChildPart), resetScroll: false })
        }
        id="child-parts"
        tabIndex={-1}
        className="mt-6 scroll-mt-4 outline-none sm:scroll-mt-32 [&_section]:mt-0 [&_section]:pt-6"
      >
        <TabsList
          variant="line"
          aria-label={`Các phần về ${child.name}`}
          className="max-md:grid max-md:h-auto! max-md:w-full max-md:grid-cols-4 max-md:gap-y-2"
        >
          {parts.map((one) => (
            <TabsTrigger key={one} value={one} className="max-md:h-11 max-md:px-0">
              {CHILD_PARTS[one]}
            </TabsTrigger>
          ))}
        </TabsList>
        {/* These two stay mounted, with what is typed. */}
        <TabsContent value="today" forceMount hidden={open !== "today"}>
          <div className="grid gap-x-16 lg:grid-cols-2">
            <div>
              <PreschoolToday child={child} />
              <ChildDaysBlock child={child} />
            </div>
            <ChildMedicineBlock child={child} shown={open === "today"} onTyped={setAsking} />
          </div>
        </TabsContent>
        <TabsContent value="leave" forceMount={leaveOpened || undefined} hidden={open !== "leave"}>
          <Leave
            child={child}
            family={family}
            otherwise={
              <p className="pt-6 italic text-ink-3">
                Hiện chưa gửi được đơn xin nghỉ cho {child.name}.
              </p>
            }
          />
        </TabsContent>
        <TabsContent value="observations" className="max-w-xl">
          <ChildObservationsBlock child={child} />
        </TabsContent>
        <TabsContent value="health">
          <ChildHealthBlock child={child} />
        </TabsContent>
        <TabsContent value="pickup">
          <ChildPickupBlock child={child} />
        </TabsContent>
        <TabsContent value="menu">
          <ChildMenuBlock child={child} />
        </TabsContent>
        <TabsContent value="notices">
          <Notices unreadFirst />
          <ChannelConsents />
        </TabsContent>
        <TabsContent value="activities">
          <ActivitiesBlock child={child} />
        </TabsContent>
      </Tabs>
    </>
  );
}

/** The mark of the day and who collected the child. */
function PreschoolToday({ child }: { child: Child }) {
  const { data: me } = useSuspenseQuery(meQuery);
  const today = schoolClock(useNow()).day;
  const day = useQuery(childTodayQuery(child.id, today));
  const dayUnread = day.isError || day.isPaused; // offline a read waits, and says nothing
  const picksUp = reachesStudent(me, "pickup.manage", child.id);
  const handOvers = useQuery({ ...handOversQuery(child.id), enabled: picksUp });
  const mark = day.data?.day_attendance;
  const handed =
    handOvers.data &&
    familyDay(
      handOvers.data.filter((row) => row.on === today),
      true,
    );
  return (
    <Block id="today" title="Hôm nay">
      {!day.data && !dayUnread && LOADING}
      {dayUnread && <Failed what="điểm danh hôm nay" />}
      {mark && <p className={cn(!mark.status && "italic text-ink-3")}>{markText(mark)}</p>}
      {day.data && !mark && <p className="italic text-ink-3">Hôm nay trẻ không học ở lớp nào.</p>}
      {handOvers.data === null && <p>Việc đón trẻ: hãy hỏi nhà trường.</p>}
      {handed && (
        <div className="wrap-anywhere tabular-nums">
          <p>{handed.now}</p>
          {handed.mistakes.map((mistake) => (
            <p key={mistake} className="text-sm">
              {mistake}
            </p>
          ))}
        </div>
      )}
      {handOvers.isError && <Failed what="việc đón trẻ" />}
    </Block>
  );
}

function Today({ child }: { child: Child }) {
  const day = useQuery(childDayQuery(child.id));
  const clock = schoolClock(useNow());
  return (
    <Block id="today" title="Hôm nay">
      {day.isPending && LOADING}
      {day.isError && <Failed what="các tiết hôm nay" />}
      {day.data?.periods.length === 0 && (
        <p className="italic text-ink-3">Hôm nay không có tiết học nào.</p>
      )}
      {!!day.data?.periods.length && (
        <ol aria-label="Các tiết hôm nay" className="divide-y divide-border">
          {day.data.periods.map((period) => {
            // The School's clock, not the browser's: `on` and the times come from the server.
            const current =
              day.data.on === clock.day &&
              hhmm(period.starts_at) <= clock.time &&
              clock.time < hhmm(period.ends_at);
            const mark = STATUSES.find((s) => s.value === period.status);
            return (
              <li
                key={`${period.session}-${period.number}`}
                aria-current={current ? "time" : undefined}
                className={cn(
                  "grid grid-cols-[6.5rem_1fr] items-baseline gap-x-3 px-2 py-3",
                  current && "bg-[var(--color-select)]",
                )}
              >
                <span className="whitespace-nowrap tabular-nums">
                  {hhmm(period.starts_at)}–{hhmm(period.ends_at)}
                </span>
                <span>
                  <span className="font-semibold">{period.subject_name}</span>
                  <span className="block text-sm text-ink-3">
                    {[period.teacher_name, period.room_name].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <span
                  className={cn(
                    "col-start-2 text-sm",
                    !mark && "italic text-ink-3",
                    mark?.value === "absent_unexcused" && "text-destructive",
                    mark && mark.value !== "present" && "font-semibold",
                  )}
                >
                  {mark?.label ?? "Chưa điểm danh"}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </Block>
  );
}

/** A Primary column in the report card's words: the gradebook's own "Mức" is short for teachers. */
const PRIMARY_COLUMN: Partial<Record<string, string>> = {
  mid_level: "Mức đạt được giữa kỳ",
  mid_test: "Điểm kiểm tra giữa kỳ",
  end_level: "Mức đạt được cuối kỳ",
  end_test: "Điểm kiểm tra cuối kỳ",
};

function Scores({ child }: { child: Child }) {
  const scores = useQuery(childScoresQuery(child.id));
  const tests = useQuery(childTestResultsQuery(child.id));
  // One that cannot be read again may be withdrawn: what was read before does not stay.
  const results = tests.isError ? [] : (tests.data ?? []);
  const gradebooks = scores.data?.gradebooks.filter((g) => g.columns.length > 0);
  // A class change mid-term gives one subject two gradebooks: only then name the class.
  const repeated = (subject: string) =>
    gradebooks?.filter((g) => g.subject_name === subject).length !== 1;
  return (
    <Block id="scores" title="Điểm mới">
      {scores.data?.term_name && <p className="-mt-2 italic text-ink-3">{scores.data.term_name}</p>}
      {scores.isPending && LOADING}
      {scores.isError && <Failed what="điểm" />}
      {gradebooks?.length === 0 && tests.isPending && LOADING}
      {gradebooks?.length === 0 && tests.isSuccess && results.length === 0 && (
        <p className="italic text-ink-3">Chưa có điểm nào được công bố.</p>
      )}
      {!!gradebooks?.length && (
        <ul className="divide-y divide-border">
          {gradebooks.map((gradebook) => (
            <li key={`${gradebook.subject_name}-${gradebook.class_name}`} className="py-3">
              <p className="font-semibold">
                {gradebook.subject_name}
                {repeated(gradebook.subject_name) && ` · ${gradebook.class_name}`}
              </p>
              <dl className="mt-1 flex flex-wrap gap-x-5 gap-y-1 tabular-nums">
                {gradebook.columns.map((cell) => (
                  <div key={`${cell.kind}-${cell.index}`} className="flex gap-1.5">
                    <dt className="text-ink-3">{PRIMARY_COLUMN[cell.kind] ?? columnLabel(cell)}</dt>
                    <dd>
                      {formatScore(cell.value) ||
                        LEVELS.find((l) => l.value === cell.result)?.name ||
                        resultLabel(cell.result) ||
                        "–"}
                      {cell.changed_after_release && (
                        <span className="ml-1 text-sm italic text-destructive">đã sửa</span>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      )}
      {tests.isError && <Failed what="kết quả bài kiểm tra" />}
      {results.length > 0 && (
        <div role="group" aria-labelledby="test-results">
          <p id="test-results" className="font-semibold text-ink-3">
            Bài kiểm tra trên máy
          </p>
          <ul className="divide-y divide-border">
            {results.map((test, i) => (
              // Two tests may have one title and one day.
              <li key={i} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 py-2 tabular-nums">
                <span className="wrap-anywhere">
                  {test.title}
                  <span className="block text-sm text-ink-3">{viDate(test.date)}</span>
                </span>
                <span className="font-semibold">{formatAverage(test.result)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Block>
  );
}

/** What the API sends as null, or as a rule that is not there: why is the School's own business. */
const COMPLETING = "Nhà trường đang hoàn tất kết quả";

const level = (value: string | null) =>
  value ? <span className="font-semibold">{conductLabel(value)}</span> : COMPLETING;

const verdict = (labels: Partial<Record<string, string>>, value: string | null) =>
  value && value !== "unavailable" ? (
    <span className="font-semibold">{labelOf(labels, value)}</span>
  ) : (
    COMPLETING
  );

function Results({ child }: { child: Child }) {
  const [chosen, setChosen] = useState<number>();
  const latest = useQuery(childResultsQuery(child.id)); // it names the terms to choose from
  const results = useQuery(childResultsQuery(child.id, chosen));
  const terms = results.data?.terms ?? latest.data?.terms ?? [];
  const { data } = results;
  return (
    <Block id="results" title="Kết quả học kỳ">
      {terms.length > 1 && (
        <div className="max-w-64">
          <Field id="results-term" label="Học kỳ">
            <NativeSelect
              id="results-term"
              value={chosen ?? latest.data?.term ?? undefined}
              onChange={(e) => setChosen(Number(e.target.value))}
            >
              {terms.map((term) => (
                <option key={term.id} value={term.id}>
                  {term.name}
                  {!term.locked && " (chưa khóa)"}
                </option>
              ))}
            </NativeSelect>
          </Field>
        </div>
      )}
      {results.isPending && LOADING}
      {results.isError && <Failed what="kết quả học kỳ" />}
      {data?.term === null && <p className="italic text-ink-3">Năm học này chưa có học kỳ nào.</p>}
      {data?.term_name && !data.locked && (
        <p className="italic text-ink-3">
          Kết quả {data.term_name.replace(/^Học kỳ/, "học kỳ")} sẽ hiện khi nhà trường khóa học kỳ.
        </p>
      )}
      {data?.locked &&
        (!data.semester ? (
          <p className="italic text-ink-3">
            {/* A Guardian always gets a locked Primary term: without it, the reader is the student,
                now in Lower Secondary. */}
            {"form" in data ? "Kết quả bậc Tiểu học được gửi cho phụ huynh" : COMPLETING}.
          </p>
        ) : "form" in data ? (
          <PrimaryResults key={data.term} results={data} last={data.term === terms.at(-1)?.id} />
        ) : (
          <SecondaryResults results={data} last={data.term === terms.at(-1)?.id} />
        ))}
    </Block>
  );
}

/** A locked term of a Lower or Upper Secondary class; `last`: the year's last term. */
function SecondaryResults({ results, last }: { results: ChildResults; last: boolean }) {
  const { term_name: name, semester, year } = results;
  if (!name || !semester) return null;
  return (
    <div className="grid gap-5">
      <Group id="semester" title={name}>
        <Value term="Học tập">{level(semester.learning)}</Value>
        <Value term="Rèn luyện">{level(semester.conduct)}</Value>
        {semester.conduct_comment && (
          <Value term="Nhận xét">
            <span className="wrap-anywhere">{semester.conduct_comment}</span>
          </Value>
        )}
      </Group>
      <Averages id="semester-averages" title={`Trung bình môn ${name}`} of={semester.averages} />
      {last && !year && (
        <Group id="year" title="Cả năm">
          <Value term="Kết quả">{COMPLETING}</Value>
        </Group>
      )}
      {last && year && (
        <>
          <Group id="year" title="Cả năm">
            <Value term="Học tập">{level(year.learning)}</Value>
            <Value term="Rèn luyện">{level(year.conduct)}</Value>
            <Value term="Số buổi nghỉ tại trường">{year.absent_sessions ?? "Chưa tính được"}</Value>
            <Value term="Kết quả">{verdict(PROMOTION, year.promotion)}</Value>
            {year.award && <Value term="Danh hiệu">{verdict(AWARD, year.award)}</Value>}
          </Group>
          <Averages id="year-averages" title="Trung bình môn cả năm" of={year.averages} />
        </>
      )}
    </div>
  );
}

const CHECKPOINTS = [
  ["mid_term", "giữa học kỳ"],
  ["end_term", "cuối học kỳ"],
] as const;

/** A locked term of a Primary class; `last`: the year's last term. */
function PrimaryResults({ results, last }: { results: PrimaryChildResults; last: boolean }) {
  const { term_name: name, semester, year } = results;
  if (!name || !semester) return null;
  return (
    <div className="grid gap-5">
      {semester.comments.length === 0 ? (
        <p className="italic text-ink-3">Chưa có nhận xét môn học nào.</p>
      ) : (
        <div role="group" aria-labelledby="comments">
          <p id="comments" className="font-semibold text-ink-3">
            Nhận xét các môn {name}
          </p>
          <ul className="divide-y divide-border">
            {semester.comments.map(({ subject_name, comment }) => (
              <li key={subject_name} className="py-2">
                <p className="font-semibold">{subject_name}</p>
                <p className="wrap-anywhere whitespace-pre-line">{comment}</p>
              </li>
            ))}
          </ul>
        </div>
      )}
      {CHECKPOINTS.map(([checkpoint, when]) => {
        const rated = semester.traits[checkpoint];
        if (!rated)
          return (
            <p key={checkpoint} className="italic text-ink-3">
              Chưa có đánh giá phẩm chất và năng lực {when}.
            </p>
          );
        return (
          <Fragment key={checkpoint}>
            <Traits
              id={`qualities-${checkpoint}`}
              title={`Phẩm chất ${when}`}
              of={rated.levels.filter((trait) => trait.group === "quality")}
              comment={rated.qualities_comment}
            />
            <Traits
              id={`competencies-${checkpoint}`}
              title={`Năng lực ${when}`}
              of={rated.levels.filter((trait) => trait.group !== "quality")}
              comment={rated.competencies_comment}
            />
          </Fragment>
        );
      })}
      {last && (
        <Group id="year" title="Cả năm">
          {year ? (
            <>
              <Value term="Đánh giá cả năm">{verdict(ANNUAL_RATING, year.rating)}</Value>
              <Value term="Số buổi nghỉ tại trường">{year.absent_sessions}</Value>
              <Value term="Kết quả">{verdict(PROMOTION, year.completion)}</Value>
              {/* None, or not decided yet: the answer does not tell which, so neither is said. */}
              {year.award && <Value term="Danh hiệu">{verdict(PRIMARY_AWARD, year.award)}</Value>}
            </>
          ) : (
            <Value term="Kết quả">{COMPLETING}</Value>
          )}
        </Group>
      )}
    </div>
  );
}

/** The traits of a group rated at a Checkpoint, and their comment. One not rated is not in the
 * answer, so it is not named; a group with none says so. */
function Traits({
  id,
  title,
  of,
  comment,
}: {
  id: string;
  title: string;
  of: ChildTrait[];
  comment: string;
}) {
  return (
    <div role="group" aria-labelledby={id} className="grid gap-1">
      <p id={id} className="font-semibold text-ink-3">
        {title}
      </p>
      {of.length === 0 ? (
        <p className="italic text-ink-3">Chưa có đánh giá {title.toLowerCase()}.</p>
      ) : (
        <dl className="grid max-w-sm grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1">
          {of.map((trait) => (
            <Value key={trait.code} term={trait.name}>
              <span className={cn(trait.level === "needs_effort" && "font-semibold")}>
                {labelOf(TRAIT_LEVEL, trait.level)}
              </span>
            </Value>
          ))}
        </dl>
      )}
      {comment && (
        <p className="wrap-anywhere whitespace-pre-line">
          <span className="text-ink-3">Nhận xét:</span> {comment}
        </p>
      )}
    </div>
  );
}

/** The final averages by subject. One the School is still completing is not in the answer. */
function Averages({ id, title, of }: { id: string; title: string; of: ChildAverage[] }) {
  if (of.length === 0) return null;
  return (
    <Group id={id} title={title} columns="grid-cols-[minmax(0,1fr)_auto] max-w-sm tabular-nums">
      {of.map((average) => (
        <Value key={average.subject_name} term={average.subject_name}>
          {formatAverage(average.value) || resultLabel(average.result)}
        </Value>
      ))}
    </Group>
  );
}

function ReportCards({ child }: { child: Child }) {
  const cards = useQuery(childReportCardsQuery(child.id));
  return (
    <Block id="report-cards" title="Học bạ">
      {cards.isPending && LOADING}
      {cards.isError && <Failed what="học bạ" />}
      {cards.data?.length === 0 && (
        <p className="italic text-ink-3">Chưa có học bạ nào được phát hành.</p>
      )}
      {!!cards.data?.length && (
        <ul className="divide-y divide-border">
          {cards.data.map((card) => (
            <ReportCard key={card.id} child={child} card={card} />
          ))}
        </ul>
      )}
    </Block>
  );
}

function ReportCard({ child, card }: { child: Child; card: ChildReportCard }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3">
      <div>
        <p className="font-semibold">Năm học {card.school_year}</p>
        <p className="text-sm text-ink-3 tabular-nums">
          Lớp {card.class_name} · Phát hành ngày {viDate(card.issued_on)}
        </p>
      </div>
      {card.has_file ? (
        <Download
          get={() =>
            api.GET("/api/portal/children/{id}/report-cards/{card}/pdf/", {
              params: { path: { id: child.id, card: card.id } },
              parseAs: "blob",
            })
          }
          // The child's name, less what a file system refuses.
          name={`report-card-${child.name.replace(/[\\/:*?"<>|]/g, "-")}-${card.school_year}.pdf`}
          missing="Không còn tải được học bạ này. Tải lại trang để xem."
          variant="secondary"
          aria-label={`Tải PDF học bạ năm học ${card.school_year}`}
        >
          Tải PDF
        </Download>
      ) : (
        <p className="text-sm text-ink-3">
          Chưa có tệp PDF. Nhà trường tạo tệp xong thì bạn tải được.
        </p>
      )}
    </li>
  );
}

/** Đơn xin nghỉ only for a child the member may send for: never a student's own view, nor a left
 * child. `otherwise` stands in its place, in a part of its own, which is then never blank. */
function Leave({
  child,
  family,
  otherwise,
}: {
  child: Child;
  family: Child[];
  otherwise?: ReactNode;
}) {
  const { data, isError, isPaused } = useQuery(leaveChildrenQuery);
  if (!data) {
    if (isError || (isPaused && otherwise)) return <Failed what="danh sách con" />;
    return otherwise && LOADING;
  }
  if (!data.some((c) => c.id === child.id)) return otherwise;
  return <LeaveBlock student={child} keeps={showing(child, family)} />;
}

/** `unreadFirst`: where a sign says how many are not read, they are those shown. */
function Notices({ unreadFirst }: { unreadFirst?: boolean }) {
  const notices = useQuery(receivedNoticesQuery);
  const shown = [...(notices.data ?? [])];
  if (unreadFirst) shown.sort((a, b) => Number(!!a.read_at) - Number(!!b.read_at));
  return (
    <Block id="notices" title="Thông báo">
      {notices.isPending && LOADING}
      {notices.isError && <Failed what="thông báo" />}
      {notices.data?.length === 0 && <p className="italic text-ink-3">Chưa có thông báo nào.</p>}
      {!!notices.data?.length && (
        <ul className="divide-y divide-border">
          {shown.slice(0, 3).map((notice) => (
            <li key={notice.id} className="py-3">
              <p className={cn(!notice.read_at && "font-semibold")}>
                {notice.title}
                {!notice.read_at && <span className="sr-only"> (chưa đọc)</span>}
              </p>
              <p className="text-sm text-ink-3 tabular-nums">
                {notice.sender_name} · {sentDay(notice.sent_at)}
              </p>
            </li>
          ))}
        </ul>
      )}
      <p>
        <Link to="/notices" className="underline underline-offset-4">
          Xem tất cả thông báo
        </Link>
      </p>
    </Block>
  );
}
