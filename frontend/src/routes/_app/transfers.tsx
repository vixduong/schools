import {
  type UseMutationResult,
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useRef } from "react";
import { api } from "@/api/client";
import { meQuery } from "@/api/queries";
import {
  type TransferConsent,
  type TransferPackage,
  transferConsentsQuery,
} from "@/api/report-cards";
import rest from "@/art/rest.webp";
import { FormError, formMessage } from "@/components/auth-page";
import { PageHead } from "@/components/page-head";
import { Download } from "@/components/report-card-files";
import { Button } from "@/components/ui/button";
import { reach } from "@/lib/capabilities";
import { FormFailure } from "@/lib/messages";
import { sentDay } from "@/lib/notices";
import { cardFailure } from "@/lib/report-cards";

export const Route = createFileRoute("/_app/transfers")({ component: Screen });

type Card = TransferConsent["cards"][number];
type Asked = { consent: TransferConsent; card: Card };

const REVOKED = "Học bạ này đã thu hồi nên không tạo được gói.";
const REFUSED: Record<string, string> = {
  not_in_force: "Đồng ý này không còn hiệu lực nên không tạo được gói.",
  not_issued: REVOKED,
  no_files: "Học bạ này chưa đủ tệp PDF và XML. Vào Khóa học kỳ, mở học bạ của lớp để tạo tệp.",
  // The database's words for either, when it happened at the same moment.
  transferpackage_consented: "Đồng ý hoặc học bạ này không còn hiệu lực nên không tạo được gói.",
};

/** A refused package in Vietnamese. */
function packageFailure(status: number, body: unknown): Error {
  const refused = body as Record<"consent" | "card" | "constraint", string[]> | undefined;
  const code = refused?.consent?.[0] ?? refused?.card?.[0] ?? refused?.constraint?.[0] ?? "";
  const text = status === 400 && REFUSED[code];
  return text ? new FormFailure(text, {}) : cardFailure(status, body);
}

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const packs = reach(me, "transfer_package.issue") === "write";
  const consents = useQuery({ ...transferConsentsQuery, enabled: packs });
  const queryClient = useQueryClient();
  const { queryKey } = transferConsentsQuery;
  // Set at the press: the screen knows of the request only a moment later.
  const sending = useRef(false);
  // Of the page, not of a row: a refusal may be the very reason its row is gone.
  const pack = useMutation({
    mutationFn: async ({ consent, card }: Asked) => {
      const { data, response, error } = await api.POST("/api/setup/transfer-packages/", {
        // The read-only fields are in the request type; the server ignores them.
        body: { consent: consent.id, card: card.id } as TransferPackage,
      });
      if (!data) throw packageFailure(response.status, error);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
    // Its answer may be lost: the list is the server's word. The failure does not wait for it.
    onError: () => void queryClient.invalidateQueries({ queryKey }),
    onSettled: () => {
      sending.current = false;
    },
  });
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const busy = pack.isPending || (pack.isError && reading);
  const send: Pack["send"] = (asked, onPacked) => {
    if (busy || sending.current) return;
    sending.current = true;
    pack.mutate(asked, { onSuccess: onPacked });
  };
  const failure = formMessage(pack.error);
  // Its row is gone from the list, so there is no place in it to say so.
  const asked = pack.variables;
  const gone = !consents.data?.some(
    ({ id, cards }) => id === asked?.consent.id && cards.some((card) => card.id === asked.card.id),
  );

  return (
    <section className="grid gap-6">
      <PageHead
        title="Chuyển học bạ"
        lead={
          packs
            ? "Tạo gói, tải về, rồi giao cho đúng trường ghi trong yêu cầu. Gia đình có thể rút lại đồng ý bất cứ lúc nào."
            : "Bạn không có quyền tạo gói học bạ chuyển trường."
        }
        art="gradebook"
      />
      {packs && consents.isPending && <p className="italic text-ink-3">Đang tải…</p>}
      {consents.isError && (
        <p role="alert" className="text-destructive">
          Không tải được các yêu cầu. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {failure && asked && gone && (
        <div className="max-w-3xl">
          <FormError
            message={`${asked.consent.student_name}, ${asked.consent.to_school}: ${failure}`}
          />
        </div>
      )}
      {consents.data?.length === 0 && (
        <div>
          <img src={rest} alt="" width={390} height={291} className="w-52" />
          <p className="italic text-ink-3">Chưa có yêu cầu chuyển học bạ nào.</p>
        </div>
      )}
      <div className="max-w-3xl divide-y divide-border">
        {consents.data?.map((consent) => (
          <Request key={consent.id} consent={consent} pack={pack} busy={busy} send={send} />
        ))}
      </div>
    </section>
  );
}

type Pack = {
  pack: UseMutationResult<void, Error, Asked>;
  busy: boolean;
  send: (asked: Asked, onPacked: () => void) => void;
};

function Request({ consent, ...pack }: { consent: TransferConsent } & Pack) {
  const id = `request-${consent.id}`;
  const day = sentDay(consent.given_at);
  return (
    <section aria-labelledby={id} className="grid gap-1 py-5">
      <h2 id={id} className="font-serif text-2xl font-bold wrap-anywhere">
        {consent.student_name}
      </h2>
      <p className="wrap-anywhere">
        Chuyển đến <strong>{consent.to_school}</strong>
      </p>
      <p className="text-sm text-ink-3 tabular-nums wrap-anywhere">
        {consent.given_as === "self"
          ? `Học sinh tự đồng ý ngày ${day}`
          : `${consent.given_by_name} (phụ huynh) đồng ý ngày ${day}`}
      </p>
      {consent.cards.length === 0 ? (
        <p className="italic text-ink-3">Học sinh chưa có học bạ nào được phát hành.</p>
      ) : (
        <ul>
          {consent.cards.map((card) => (
            <CardRow key={card.id} consent={consent} card={card} {...pack} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** The file's name, less what a file system refuses. */
function packageName({ student_name, to_school }: TransferConsent, card: Card): string {
  const school = to_school.slice(0, 40).trim();
  const name = [student_name, card.class_name, card.school_year, school, card.id].join("-");
  return `report-card-${name.replace(/[\\/:*?"<>|]/g, "-")}.zip`;
}

function CardRow({ consent, card, pack, busy, send }: Asked & Pack) {
  const row = useRef<HTMLLIElement>(null);
  const { variables: asked, error } = pack;
  const failed = asked?.consent.id === consent.id && asked.card.id === card.id;
  // Two students may have one name: what tells their packages apart is said, and is in the file name.
  const which = `gói học bạ năm học ${card.school_year}, lớp ${card.class_name}, của ${consent.student_name}, gửi ${consent.to_school}`;
  return (
    <li
      ref={row}
      tabIndex={-1}
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 outline-none"
    >
      <p className="tabular-nums">
        Năm học {card.school_year} · Lớp {card.class_name}
      </p>
      {card.package !== null ? (
        <Download
          get={() =>
            api.GET("/api/setup/transfer-packages/{id}/file/", {
              params: { path: { id: card.package as number } },
              parseAs: "blob",
            })
          }
          name={packageName(consent, card)}
          missing="Không còn tải được gói này: đồng ý đã rút lại hoặc học bạ đã thu hồi. Tải lại trang để xem."
          variant="secondary"
          aria-label={`Tải ${which}`}
        >
          Tải gói
        </Download>
      ) : card.has_files ? (
        <Button
          // Not `disabled`: it would drop the keyboard focus.
          aria-disabled={busy || undefined}
          className="aria-disabled:opacity-50"
          aria-label={`Tạo ${which}`}
          onClick={() =>
            // The button pressed is gone once the package is there.
            send({ consent, card }, () => row.current?.focus())
          }
        >
          Tạo gói
        </Button>
      ) : (
        <p className="text-sm text-ink-3">
          Chưa đủ tệp. Vào Khóa học kỳ, mở học bạ của lớp để tạo tệp.
        </p>
      )}
      {failed && error && (
        <div className="basis-full">
          <FormError message={formMessage(error)} />
        </div>
      )}
    </li>
  );
}
