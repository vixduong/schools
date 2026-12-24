import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { api } from "@/api/client";
import { meQuery } from "@/api/queries";
import {
  type CardDetail,
  reportCardQuery,
  type SignerCredential,
  type SigningStatus,
  signerCredentialQuery,
  signingRequestQuery,
  type ToSign,
  toSignQuery,
} from "@/api/report-cards";
import rest from "@/art/rest.webp";
import { Field, FormError, fieldError, formMessage } from "@/components/auth-page";
import { PageHead } from "@/components/page-head";
import {
  AverageCells,
  AverageHeads,
  Carried,
  Comment,
  PrimaryCells,
  PrimaryHeads,
  ReportCardContent,
} from "@/components/report-card-content";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { reach } from "@/lib/capabilities";
import { FormFailure } from "@/lib/messages";
import {
  cardFailure,
  NO_PROVIDER,
  NO_SCHOOL_CREDENTIAL,
  SIGNING_STATUS,
  STEP_NAME,
  STEPS,
  signsCards,
} from "@/lib/report-cards";

export const Route = createFileRoute("/_app/sign")({ component: Screen });

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const signs = signsCards(me);
  const toSign = useQuery({ ...toSignQuery, enabled: signs });
  return (
    <section className="grid gap-6">
      <PageHead
        title="Ký học bạ"
        lead={
          signs
            ? "Xem từng học bạ, chọn những học bạ đúng, rồi ký theo từng lớp."
            : "Bạn không có học bạ nào phải ký."
        }
        art="gradebook"
      />
      {toSign.isError && (
        <p role="alert" className="text-destructive">
          Không tải được các học bạ cần ký. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {signs && toSign.isPending && <p className="italic text-ink-3">Đang tải…</p>}
      {toSign.data === null && <p className="font-semibold">{NO_PROVIDER}</p>}
      {toSign.data && (
        <>
          <div className="grid max-w-5xl items-start gap-4 md:grid-cols-2">
            <Credential ofSchool={false} />
            {reach(me, "report_card.sign_principal") && <Credential ofSchool />}
          </div>
          <Groups groups={toSign.data} />
        </>
      )}
    </section>
  );
}

/** The account the signer, or the School, has at the signing provider; folded once it is there. */
function Credential({ ofSchool }: { ofSchool: boolean }) {
  const current = useQuery(signerCredentialQuery(ofSchool));
  if (current.isError)
    return (
      <p role="alert" className="text-destructive">
        Không tải được tài khoản ký số. Kiểm tra mạng rồi tải lại trang.
      </p>
    );
  return current.data ? <CredentialForm ofSchool={ofSchool} current={current.data} /> : null;
}

function CredentialForm({
  ofSchool,
  current,
}: {
  ofSchool: boolean;
  current: { provider: string; credential_id: string | null };
}) {
  const queryClient = useQueryClient();
  const [startsOpen] = useState(current.credential_id === null);
  const [account, setAccount] = useState(current.credential_id ?? "");
  const [missing, setMissing] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const id = useId();

  const save = useMutation({
    mutationFn: async () => {
      const body = { credential_id: account.trim() } as SignerCredential;
      const { data, response, error } = ofSchool
        ? await api.PUT("/api/setup/signer-credential/school/", { body })
        : await api.PUT("/api/setup/signer-credential/", { body });
      if (!data) throw cardFailure(response.status, error);
      return data;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(signerCredentialQuery(ofSchool).queryKey, data);
      setAccount(data.credential_id);
    },
    onError: () => field.current?.focus(),
  });

  const refused = missing ? "Cần ghi tên tài khoản." : fieldError(save.error, "credential_id");
  return (
    <details open={startsOpen} className="group">
      <summary className="flex w-fit max-w-full cursor-pointer items-center gap-2 rounded-md">
        <span className="font-semibold underline underline-offset-4">
          Tài khoản ký số của {ofSchool ? "trường" : "bạn"}
        </span>
        <span className="min-w-0 wrap-anywhere text-ink-3">
          {current.credential_id ?? "chưa có"}
        </span>
        <ChevronDownIcon aria-hidden="true" className="size-4 shrink-0 group-open:rotate-180" />
      </summary>
      <form
        noValidate
        className="grid gap-3 pt-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (account.trim()) return save.mutate();
          setMissing(true);
          field.current?.focus();
        }}
      >
        <Field id={id} label={`Tên tài khoản tại ${current.provider}`} error={refused}>
          <Input
            id={id}
            ref={field}
            maxLength={200}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={account}
            onChange={(event) => {
              setAccount(event.target.value);
              setMissing(false);
              save.reset();
            }}
            aria-invalid={refused ? true : undefined}
            aria-describedby={refused ? `${id}-error ${id}-note` : `${id}-note`}
          />
        </Field>
        <p id={`${id}-note`} className="text-sm text-ink-3">
          Chỉ ghi tên tài khoản, không ghi mật khẩu hay mã PIN.
        </p>
        <FormError message={formMessage(save.error)} />
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="secondary" disabled={save.isPending}>
            Lưu tài khoản
          </Button>
          <p role="status" className="text-sm italic text-ink-3">
            {save.isSuccess && "Đã lưu tài khoản."}
          </p>
        </div>
      </form>
    </details>
  );
}

const keyOf = (group: ToSign) => `${group.school_class}-${group.step}-${group.subject}`;

/** The classes to sign. A class whose cards are all signed, or gone with the refusal of a request,
 * is no longer in the server's list; it stays here until the page is left, to say what happened. */
function Groups({ groups }: { groups: ToSign[] }) {
  const [asked, setAsked] = useState<Record<string, { request: number | null; group: ToSign }>>({});
  // A request left waiting is taken up again. Ids only grow, so a newer one is never replaced by
  // what an older list still says.
  const found = groups.filter((g) => (g.waiting ?? 0) > (asked[keyOf(g)]?.request ?? 0));
  if (found.length)
    setAsked({
      ...asked,
      ...Object.fromEntries(
        found.map((g) => [keyOf(g), { request: g.waiting as number, group: g }]),
      ),
    });
  const here = new Set(groups.map(keyOf));
  const gone = Object.values(asked)
    .filter(({ group }) => !here.has(keyOf(group)))
    .map(({ group }) => ({ ...group, waiting: null, cards: [] }));
  const shown = [...groups, ...gone];
  const [alone] = useState(shown.length === 1);

  if (shown.length === 0)
    return (
      <div>
        <img src={rest} alt="" width={390} height={291} className="w-52" />
        <p className="mt-2 italic text-ink-3">Không có học bạ nào đang chờ bạn ký.</p>
      </div>
    );
  return (
    <div className="grid max-w-5xl divide-y divide-border border-y border-border">
      {shown.map((group) => (
        <Group
          key={keyOf(group)}
          group={group}
          request={asked[keyOf(group)]?.request ?? null}
          startsOpen={alone}
          onAsked={(request) =>
            setAsked((current) => ({ ...current, [keyOf(group)]: { request, group } }))
          }
          onRefused={() =>
            setAsked((current) => ({
              ...current,
              [keyOf(group)]: { request: current[keyOf(group)]?.request ?? null, group },
            }))
          }
        />
      ))}
    </div>
  );
}

/** One class and step: what the signature covers, the choice, and the request. */
function Group({
  group,
  request,
  startsOpen,
  onAsked,
  onRefused,
}: {
  group: ToSign;
  request: number | null;
  startsOpen: boolean;
  onAsked: (request: number) => void;
  onRefused: () => void;
}) {
  const queryClient = useQueryClient();
  const id = useId();
  const [open, setOpen] = useState(startsOpen);
  // By card, the hash of what was on the screen when it was chosen: another hash is another
  // content, which has to be chosen again.
  const [chosen, setChosen] = useState<Record<number, string>>({});
  const [read, setRead] = useState<ReadonlySet<number>>(new Set()); // the whole cards opened
  const status = useRef<HTMLParagraphElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const refusal = useRef<HTMLDivElement>(null);
  const [before, setBefore] = useState<SigningStatus>(); // of the request followed before this one

  const answer = useQuery({ ...signingRequestQuery(request ?? 0), enabled: request !== null });
  const state = request === null ? undefined : (answer.data?.status ?? "waiting");
  // The list names one request at a time: another still waiting is taken up once this one ended.
  const other = group.waiting;
  useEffect(() => {
    if (!state || state === "waiting" || !other || other === request) return;
    // One known to have ended is only what a list read before then still says.
    const known = queryClient.getQueryData(signingRequestQuery(other).queryKey)?.status;
    if (known && known !== "waiting") return;
    setBefore(state);
    onAsked(other);
  }, [state, other, request, onAsked, queryClient]);

  const { cards } = group;
  const whole = group.step !== "subject";
  const details = useQueries({
    queries: (whole ? cards : []).map((card) => ({
      ...reportCardQuery(card.id),
      enabled: read.has(card.id),
      // Each read is an entry of the card's log, and what the card says is frozen.
      refetchOnMount: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      gcTime: 15 * 60_000, // while a request waits its cards are not listed, and may come back
    })),
  });
  const canChoose = cards.filter(
    (card, i) => !whole || (read.has(card.id) && details[i]?.data !== undefined),
  );
  const picked = canChoose.filter((card) => chosen[card.id] === card.sha256);

  const sign = useMutation({
    mutationFn: async () => {
      const { data, response, error } = await api.POST("/api/setup/signing-requests/", {
        body: {
          school_class: group.school_class,
          step: group.step,
          subject: group.subject,
          cards: picked.map(({ id: card, sha256 }) => ({ id: card, sha256 })),
        },
      });
      if (data) return data;
      if (group.step === "school" && error?.status?.includes("no_credential"))
        throw new FormFailure(NO_SCHOOL_CREDENTIAL, {});
      throw cardFailure(response.status, error);
    },
    onSuccess: (data) => {
      queryClient.setQueryData(signingRequestQuery(data.id).queryKey, data);
      setBefore(undefined);
      onAsked(data.id);
      status.current?.focus(); // the button goes
    },
    onError: onRefused, // before the list is read again, which may no longer have this class
    // Not awaited: a failure is said at once.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: toSignQuery.queryKey });
    },
  });

  const { reset } = sign;
  useEffect(() => {
    if (!state || state === "waiting") return;
    reset(); // a refusal said while this request waited is old news now
    queryClient.invalidateQueries({ queryKey: ["report-cards"] });
    // A card read before has the new signature the next time it is opened; no read until then.
    if (state === "signed")
      queryClient.invalidateQueries({ queryKey: ["report-card"], refetchType: "none" });
  }, [state, request, reset, queryClient]);

  const openCards = (shown: ToSign["cards"]) => {
    const at = STEPS.find((s) => s.step === group.step)?.status;
    for (const card of shown) {
      // A copy kept from an earlier step is no longer the card: read it anew.
      const { queryKey } = reportCardQuery(card.id);
      const kept = queryClient.getQueryData(queryKey);
      if (!read.has(card.id) && kept && kept.status !== at) queryClient.removeQueries({ queryKey });
    }
    setRead(new Set([...read, ...shown.map((card) => card.id)]));
  };
  const choose = (list: ToSign["cards"], on: boolean) =>
    setChosen((current) => {
      const next = { ...current };
      for (const card of list)
        if (on) next[card.id] = card.sha256;
        else delete next[card.id];
      return next;
    });
  const waiting = state === "waiting";
  const listed = !waiting && cards.length > 0; // else there is nothing to open
  const lost = !listed && sign.isError; // the cards went with the refusal, and the button with them
  useEffect(() => {
    if (lost) refusal.current?.focus();
  }, [lost]);
  const title = `Lớp ${group.class_name} · ${group.subject_name ?? STEP_NAME[group.step]}`;
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  const box = (card: ToSign["cards"][number]) => (
    <Checkbox
      className="size-5"
      aria-label={`Chọn học bạ của ${card.student_name}`}
      disabled={!canChoose.includes(card)}
      checked={picked.includes(card)}
      onCheckedChange={(on) => choose([card], on === true)}
    />
  );

  return (
    <section aria-labelledby={id} className="grid gap-4 py-4">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 id={id} className="font-sans font-semibold max-sm:w-full">
          {listed ? (
            <Button
              variant="ghost"
              className="h-auto max-w-full justify-start px-0 py-0 text-left text-base font-semibold whitespace-normal has-[>svg]:px-0"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              <Chevron aria-hidden="true" className="size-4 shrink-0" />
              {title}
            </Button>
          ) : (
            <span className="block pl-6">{title}</span>
          )}
        </h2>
        {cards.length > 0 && (
          <p className="text-sm text-ink-3 max-sm:pl-6">{cards.length} học bạ</p>
        )}
      </div>
      {/* Never display: none, which takes no focus and is not announced when it fills. */}
      <p ref={status} role="status" tabIndex={-1} className="pl-6 font-semibold empty:sr-only">
        {before && <span className="block">Yêu cầu trước: {SIGNING_STATUS[before]}</span>}
        {state && SIGNING_STATUS[state]}
        {waiting && answer.isError && " Chưa đọc được trạng thái, trang đang thử lại."}
      </p>
      {sign.error && !(open && listed) && (
        <div ref={refusal} tabIndex={-1} className="pl-6">
          <FormError
            message={`${formMessage(sign.error)}${
              listed || waiting ? "" : " Hiện không còn học bạ nào ở đây để bạn ký."
            }`}
          />
        </div>
      )}
      {open && listed && (
        <div className="grid gap-4 pl-6 text-sm">
          <p>
            {whole
              ? "Bạn ký toàn bộ nội dung của những học bạ đã chọn. Mở học bạ để xem trước khi chọn."
              : `Bạn ký kết quả môn ${group.subject_name} của những học sinh đã chọn.`}
          </p>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <label className="flex w-fit items-center gap-2 font-semibold">
              <Checkbox
                className="size-5"
                disabled={canChoose.length < cards.length}
                checked={picked.length === cards.length}
                onCheckedChange={(on) => choose(cards, on === true)}
              />
              Chọn cả {cards.length} học bạ
            </label>
            {whole && canChoose.length < cards.length && (
              <Button
                variant="quiet"
                onClick={() => {
                  openCards(cards);
                  // The button goes once all are read.
                  list.current?.querySelector<HTMLElement>("h3 button")?.focus();
                }}
              >
                Mở tất cả
              </Button>
            )}
          </div>
          {whole ? (
            <ul
              ref={list}
              aria-label="Học sinh"
              className="grid divide-y divide-border border-y border-border"
            >
              {cards.map((card, i) => (
                <WholeCard
                  key={card.id}
                  name={card.student_name}
                  box={box(card)}
                  opened={read.has(card.id)}
                  onOpen={() => openCards([card])}
                  detail={details[i]?.data}
                  failed={!!details[i]?.isError}
                />
              ))}
            </ul>
          ) : (
            <SubjectResults group={group} box={box} />
          )}
          <FormError message={formMessage(sign.error)} />
          <Button
            className="justify-self-start"
            disabled={picked.length === 0 || sign.isPending}
            onClick={() => sign.mutate()}
          >
            {state && state !== "signed" ? "Ký lại" : "Ký"}
            {picked.length > 0 && ` ${picked.length} học bạ`}
          </Button>
        </div>
      )}
    </section>
  );
}

type Box = (card: ToSign["cards"][number]) => ReactNode;

/** All a subject teacher signs: the subject's part of each card. */
function SubjectResults({ group, box }: { group: ToSign; box: Box }) {
  const teachersOf = (card: ToSign["cards"][number]) =>
    card.subject_result?.teachers.join(", ") || "Chưa ghi giáo viên";
  const teachers = new Set(group.cards.map(teachersOf));
  // A class is of one form, so its cards are.
  const primary = group.cards.some((card) => card.subject_result && "level" in card.subject_result);
  return (
    <>
      {teachers.size === 1 && (
        <p className="text-ink-3">Giáo viên ghi trên học bạ: {[...teachers][0]}</p>
      )}
      <table
        aria-label={`Kết quả môn ${group.subject_name}`}
        className="w-full max-w-3xl divide-y divide-border"
      >
        <thead>
          <tr className="border-b-[1.5px] border-foreground text-left align-bottom">
            <th scope="col" className="w-9">
              <span className="sr-only">Chọn</span>
            </th>
            <th scope="col" className="py-1.5 pr-3">
              Học sinh
            </th>
            {primary ? <PrimaryHeads /> : <AverageHeads />}
          </tr>
        </thead>
        {group.cards.map((card) => {
          const result = card.subject_result;
          const atPrimary = result && "level" in result ? result : null;
          return (
            <tbody key={card.id}>
              <tr className="align-top">
                <td rowSpan={atPrimary ? 2 : undefined} className="py-1.5">
                  {box(card)}
                </td>
                <th
                  scope={atPrimary ? "rowgroup" : "row"}
                  className="py-1.5 pr-3 text-left font-normal wrap-anywhere"
                >
                  {card.student_name}
                  <span className="block text-xs text-ink-3">Số học bạ: {card.number}</span>
                  {teachers.size > 1 && (
                    <span className="block text-ink-3">{teachersOf(card)}</span>
                  )}
                  {atPrimary?.carried && <Carried />}
                </th>
                {atPrimary ? (
                  <PrimaryCells result={atPrimary} />
                ) : (
                  result && "year" in result && <AverageCells result={result} />
                )}
              </tr>
              {atPrimary && (
                <tr>
                  <Comment text={atPrimary.comment} columns={3} />
                </tr>
              )}
            </tbody>
          );
        })}
      </table>
    </>
  );
}

/** A card whose signer signs all of it: it opens to its whole content, and only then can be
 * chosen. It does not fold before that content is there; folding it later keeps what was read. */
function WholeCard({
  name,
  box,
  opened,
  onOpen,
  detail,
  failed,
}: {
  name: string;
  box: ReactNode;
  opened: boolean;
  onOpen: () => void;
  detail: CardDetail | undefined;
  failed: boolean;
}) {
  const [folded, setFolded] = useState(false);
  const open = opened && !(folded && detail);
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <li className="grid gap-3 py-3">
      <div className="flex items-center gap-3">
        {box}
        <h3>
          <Button
            variant="ghost"
            className="h-auto max-w-full justify-start px-0 py-0 text-left font-semibold whitespace-normal has-[>svg]:px-0"
            aria-expanded={open}
            onClick={() => {
              setFolded(open && !!detail);
              if (!opened) onOpen();
            }}
          >
            <Chevron aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 wrap-anywhere">{name}</span>
          </Button>
        </h3>
      </div>
      {open && failed && (
        <p role="alert" className="text-destructive">
          Không mở được học bạ này. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {open && !failed && !detail && <p className="italic text-ink-3">Đang mở học bạ…</p>}
      {open && detail && (
        <div className="sm:pl-8">
          <ReportCardContent card={detail} />
        </div>
      )}
    </li>
  );
}
