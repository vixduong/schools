import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { buildCountsQuery, building, type FileKind, type ReportCard } from "@/api/report-cards";
import { FormError, formMessage } from "@/components/auth-page";
import { Button } from "@/components/ui/button";
import { cardFailure, noFile } from "@/lib/report-cards";
import { FormFailure } from "@/lib/messages";

/** Said once above the list; every XML button is described by it. */
const XML_NOTE = "xml-not-accepted";

/** A button that fetches a file and saves it, and says beside itself why it could not. Every fetch
 * is an entry of the card's log, so it is made on a press only. A file that answers once the button
 * is gone (another child chosen, signed out) is not saved: someone else may be at the screen. */
export function Download({
  get,
  name,
  missing,
  built,
  children,
  ...button
}: {
  get: () => Promise<{ data?: unknown; error?: unknown; response: Response }>;
  name: string;
  missing: string; // the API's 404
  built?: number; // the class's cards with files, where the screen reads the counts
  children: ReactNode;
} & Pick<React.ComponentProps<typeof Button>, "variant" | "aria-label" | "aria-describedby">) {
  // Set at the press: the screen knows of a fetch only a moment later.
  const sending = useRef(false);
  const noFileYet = useRef(false); // the failure shown is the 404
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const download = useMutation({
    mutationFn: async () => {
      noFileYet.current = false;
      const { data, response, error } = await get();
      if (!shown.current) return;
      if (response.status === 404) {
        noFileYet.current = true;
        throw new FormFailure(missing, {});
      }
      if (!data) throw cardFailure(response.status, error);
      const url = URL.createObjectURL(data as Blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      // Not at once: some browsers read the address only after the click has returned.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    onSettled: () => {
      sending.current = false;
    },
  });
  // The count moved since it said there was no file: old news. Its first read is no move.
  const { reset } = download;
  const seen = useRef(built);
  useEffect(() => {
    if (seen.current !== undefined && seen.current !== built && noFileYet.current) reset();
    seen.current = built;
  }, [built, reset]);
  return (
    <>
      {/* aria-disabled, not disabled: a disabled button drops the keyboard focus. */}
      <Button
        {...button}
        aria-disabled={download.isPending || undefined}
        className="aria-disabled:opacity-50"
        onClick={() => {
          if (sending.current) return;
          sending.current = true;
          download.mutate();
        }}
      >
        {children}
      </Button>
      {download.isError && (
        <p role="alert" className="order-last basis-full text-sm text-destructive">
          {formMessage(download.error)}
        </p>
      )}
    </>
  );
}

/** What the member may do with the class's files. The XML carries the signers' certificates, so
 * the list's `can` says who takes it; a PDF goes to whoever sees the card. */
export type FileRights = { canBuild: boolean; canXml: boolean; built?: number };

/** An issued card's files. */
export function CardFiles({ card, canBuild, canXml, built }: { card: ReportCard } & FileRights) {
  const file = (kind: FileKind) => ({
    get: () =>
      api.GET("/api/setup/report-cards/{id}/files/{kind}/", {
        params: { path: { id: card.id, kind } },
        parseAs: "blob",
      }),
    name: `${card.number}.${kind}`,
    missing: noFile(`Chưa có tệp ${kind.toUpperCase()}.`, canBuild),
    built,
    variant: "quiet" as const,
    "aria-label": `Tải ${kind.toUpperCase()} học bạ của ${card.student_name}`,
  });
  return (
    <div className="-mt-2 flex flex-wrap items-center gap-x-4 pl-6">
      <Download {...file("pdf")}>PDF</Download>
      {canXml && (
        <>
          <Download {...file("xml")} aria-describedby={XML_NOTE}>
            XML
          </Download>
          <span className="text-sm italic text-ink-3">XML chưa được Bộ chấp nhận</span>
        </>
      )}
    </div>
  );
}

/** The files of the class as a whole: the build and how far it is, for who may build; every PDF
 * in one ZIP; and what the XML is. */
export function ClassFiles({ classId, canBuild, canXml, built }: { classId: number } & FileRights) {
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        {canBuild && <Build classId={classId} />}
        <Download
          get={() =>
            api.GET("/api/setup/report-cards/files/", {
              params: { query: { school_class: classId, kind: "pdf" } },
              parseAs: "blob",
            })
          }
          name={`report-cards-${classId}-pdf.zip`}
          missing={noFile("Lớp chưa có tệp PDF nào.", canBuild)}
          built={built}
          variant="secondary"
        >
          Tải PDF cả lớp
        </Download>
      </div>
      {canXml && (
        <p id={XML_NOTE} className="text-sm text-ink-3">
          Tệp XML là cách chúng tôi tự đọc định dạng học bạ của Bộ Giáo dục và Đào tạo, chưa được Bộ
          chấp nhận.
        </p>
      )}
    </div>
  );
}

/** "Tạo tệp" and the class's counts, as items of the row of actions. */
function Build({ classId }: { classId: number }) {
  const queryClient = useQueryClient();
  const [asked, setAsked] = useState<number>(); // the issued cards at this screen's last request
  const counts = useQuery(buildCountsQuery(classId, asked));
  const busy = !counts.isError && building(counts.data, asked);
  // Ended, or the counts are refused: forgotten, or a card issued anew later would read as queued.
  if (asked !== undefined && !busy) setAsked(undefined);
  // Set at the press: the screen knows of the request only a moment later.
  const sending = useRef(false);

  const build = useMutation({
    mutationFn: async () => {
      const { data, response, error } = await api.POST("/api/setup/report-cards/build-files/", {
        body: { school_class: classId },
      });
      if (!data) throw cardFailure(response.status, error);
      return data;
    },
    onSuccess: async (data) => {
      const { queryKey } = buildCountsQuery(classId);
      // A read sent before the POST must not land on top of its answer.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, data);
      setAsked(data.issued);
    },
    onSettled: () => {
      sending.current = false;
    },
  });
  const waiting = build.isPending || busy;
  const { built, issued, failed } = counts.data ?? {};

  return (
    <>
      <Button
        variant="secondary"
        aria-disabled={waiting || undefined}
        className="aria-disabled:opacity-50"
        onClick={() => {
          if (waiting || sending.current) return;
          sending.current = true;
          build.mutate();
        }}
      >
        {waiting ? "Đang tạo tệp…" : "Tạo tệp"}
      </Button>
      {/* Last in the row and as wide as it: under the buttons. */}
      <div className="order-last grid basis-full gap-1">
        <p role="status" className="font-semibold tabular-nums empty:sr-only">
          {counts.data && `${built}/${issued} học bạ đã có tệp`}
          {!!failed && `. ${failed} học bạ không tạo được tệp.`}
        </p>
        {counts.isError && (
          <p role="alert" className="text-sm text-destructive">
            Không đọc được số tệp đã tạo. Tải lại trang để xem.
          </p>
        )}
        <FormError message={formMessage(build.error)} />
      </div>
    </>
  );
}
