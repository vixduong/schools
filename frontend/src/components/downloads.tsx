import {
  type MutationState,
  type QueryKey,
  skipToken,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type RefObject, useRef } from "react";
import { api } from "@/api/client";
import {
  type Export,
  type ExportFormat,
  type ExportKind,
  exportQuery,
  inProgress,
} from "@/api/exports";
import { formMessage } from "@/components/auth-page";
import { Button } from "@/components/ui/button";
import {
  askFailure,
  buildFailed,
  FILE_GONE,
  fileName,
  fileRefused,
  LOST,
  NO_WORD,
  NoWord,
} from "@/lib/exports";
import { FormFailure } from "@/lib/messages";
import { sayTime } from "@/lib/online-tests";
import { saveFile } from "@/lib/save-file";

/** The lesson or the test on the page. */
export type ExportSource = {
  id: number;
  stamp: number | string; // of what is on the page: another one when that has changed
  queryKey: QueryKey; // of the page's own reading of it
  about?: string; // "bản 5", where the page numbers it
  version?: () => Promise<number | undefined>; // of a lesson: the one on the page
};

/** An export as it was asked for. `stamp`: of what was on the page at the press. `earlier`: it had
 * begun before the press, perhaps before the last change. */
type Held = { export: Export; stamp: number | string; earlier: boolean };

const LATE = 2 * 60_000;
// The server ends a build whose worker died after as long, when it is asked for again.
const STUCK = 15 * 60_000;

const WHAT: Partial<Record<ExportKind, string>> = {
  test: "Để phát cho học sinh: không có đáp án và lời giải.",
  test_with_answers: "Dành cho giáo viên: có đáp án và lời giải.",
};

/** The files of a lesson or a test: a PDF and a Word file of each of `kinds`. */
export function Downloads({
  kinds,
  of,
  unsaved = false, // something typed, or a draft on offer: it would be in no file
}: {
  kinds: ExportKind[];
  of: ExportSource;
  unsaved?: boolean;
}) {
  // Only asking tells; once told, no page offers Word until the app is loaded again.
  const noWord = useMutationState({
    filters: { mutationKey: ["exports"] },
    select: ({ state }) => state.error instanceof NoWord,
  }).includes(true);
  return (
    <section aria-labelledby="downloads" className="grid content-start gap-4">
      <h2 id="downloads" className="font-serif text-2xl font-bold">
        Tải về
      </h2>
      {kinds.map((kind) => (
        <Files key={kind} kind={kind} of={of} unsaved={unsaved} noWord={noWord} />
      ))}
      {noWord && (
        <p role="status" className="text-sm text-ink-3">
          {NO_WORD}
        </p>
      )}
      {unsaved && (
        <p className="text-sm text-ink-3">
          Lưu các thay đổi trước khi tải: tệp chỉ có nội dung đã lưu.
        </p>
      )}
    </section>
  );
}

function Files({
  noWord,
  ...file
}: {
  kind: ExportKind;
  of: ExportSource;
  unsaved: boolean;
  noWord: boolean;
}) {
  const pdf = useRef<HTMLButtonElement>(null);
  const word = useRef<HTMLButtonElement>(null);
  return (
    <div className="grid gap-2">
      {WHAT[file.kind] && <p className="text-sm text-ink-3">{WHAT[file.kind]}</p>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <File {...file} format="pdf" button={pdf} orWord={!noWord} />
        {!noWord && (
          <File
            {...file}
            format="docx"
            button={word}
            onNoWord={() => {
              // The button goes, and the keyboard with it.
              if (document.activeElement === word.current) pdf.current?.focus();
            }}
          />
        )}
      </div>
    </div>
  );
}

/** One file: a button that asks for it and, when it is ready, saves it; under it how far it is. */
function File({
  kind,
  format,
  of,
  unsaved,
  button,
  orWord = false,
  onNoWord,
}: {
  kind: ExportKind;
  format: ExportFormat;
  of: ExportSource;
  unsaved: boolean;
  button: RefObject<HTMLButtonElement | null>;
  orWord?: boolean; // the Word file is on offer beside this one
  onNoWord?: () => void;
}) {
  const queryClient = useQueryClient();
  // By the page's reading: a lesson has a page of its latest version and one of the version shared.
  const asking = { mutationKey: ["exports", kind, format, ...of.queryKey], exact: true };
  const ask = useMutation({
    mutationKey: asking.mutationKey,
    gcTime: Infinity, // for `requests`, when the page is opened again
    mutationFn: async (): Promise<Held> => {
      const { id, stamp } = of;
      const version = await of.version?.();
      const { data, response, error } = await api.POST("/api/exports/", {
        body: { kind, format, id, version },
      });
      if (!data) throw askFailure(response.status, error);
      const known = queryClient
        .getMutationCache()
        .findAll(asking)
        .map(({ state }) => state.data as Held | undefined)
        .find((held) => held?.export.id === data.id);
      if (known) return known;
      // One under way was given. Of a test it may have read what stood there before the last
      // change; a lesson's is of the version named, or of the one that is shared.
      const earlier = response.status === 200 && kind !== "lesson" && data.status === "building";
      return { export: data, stamp, earlier };
    },
  });
  // Also those from before the page was left.
  const requests = useMutationState({
    filters: asking,
    select: ({ state }) => state as MutationState<Held>,
  });
  const last = requests.at(-1);
  const asked = requests.findLast(({ data }) => data); // one refused since takes no file away
  const held = asked?.data;
  const read = useQuery(exportQuery(held?.export.id, of.queryKey));
  const now = read.data === undefined ? held?.export : read.data; // null: gone

  // Why the file is not given any more: written by `save`, and there when the page is opened again.
  const refusal = { queryKey: ["export-refused", now?.id] };
  const { data: refused } = useQuery<string>({ ...refusal, queryFn: skipToken, gcTime: Infinity });
  const saving = { mutationKey: ["export-file", now?.id] };
  const save = useMutation({
    ...saving,
    mutationFn: async (id: number) => {
      const { data, response, error } = await api.GET("/api/exports/{id}/file/", {
        params: { path: { id } },
        parseAs: "blob",
      });
      if (data) {
        const [, name = ""] =
          /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "") ?? [];
        return { content: data as Blob, name };
      }
      const why = fileRefused(response.status, error);
      if (!why) throw new Error(`HTTP ${response.status}`);
      // Gone for another version shared since, perhaps: the page then says that.
      if (response.status === 404)
        await queryClient.refetchQueries({ queryKey: of.queryKey, exact: true });
      queryClient.setQueryData(refusal.queryKey, why);
    },
  });

  const name = fileName(kind, format);
  const title = name.charAt(0).toUpperCase() + name.slice(1);
  const running = !!now && inProgress(now);
  const old = !!held && held.stamp !== of.stamp;
  const sending = last?.status === "pending";
  const ready = now?.status === "ready" && !old && !refused && !sending;
  // To the last reading, also one that failed.
  const waited = asked ? Math.max(read.dataUpdatedAt, read.errorUpdatedAt) - asked.submittedAt : 0;
  const waiting = sending || (running && waited < STUCK);

  const request = () => {
    // Not `isPending`, which a second press may come before.
    if (waiting || unsaved || queryClient.isMutating(asking) || queryClient.isMutating(saving))
      return;
    button.current?.focus(); // “Tạo tệp mới” goes
    save.reset();
    ask.mutate(undefined, { onError: (error) => error instanceof NoWord && onNoWord?.() });
  };
  const press = () => {
    if (!ready) return request();
    if (queryClient.isMutating(saving)) return;
    // Passed here: a file that comes once the page is left is not saved. Someone else may be at
    // the screen.
    save.mutate(now.id, { onSuccess: (file) => file && saveFile(file.content, file.name) });
  };

  const said = (): string => {
    if (sending) return "đang gửi yêu cầu…";
    if (running && waited >= STUCK)
      return "sau 15 phút vẫn chưa xong. Bấm tải lại; nếu vẫn vậy, báo quản trị trường.";
    if (old && running)
      return "bài đã đổi sau khi bấm tải. Đợi tệp của bản trước xong rồi bấm tải lại.";
    if (running && waited >= LATE)
      return "lâu hơn thường lệ, vẫn đang đợi. Nếu 15 phút chưa xong, báo quản trị trường.";
    if (running)
      return `${now.status === "queued" ? "đang chờ đến lượt" : "đang tạo tệp"}, có thể mất vài phút. Bạn có thể sang trang khác rồi quay lại đây lấy.`;
    if (old) return "bài đã đổi sau khi bấm tải. Bấm tải để tạo tệp mới.";
    if (ready && held?.earlier)
      return `đã xong, nhưng được yêu cầu từ trước, lúc ${sayTime(now.asked_at)}. Nếu bài đã sửa sau lúc đó, bấm “Tạo tệp mới”.`;
    return ready ? `đã xong. Bấm “Lưu ${name}” để lấy tệp.` : "";
  };
  const wrong = (): string | undefined => {
    if (sending) return undefined;
    if (last?.error) {
      const why = (last.error instanceof FormFailure && last.error.form) || LOST;
      return `${title}: ${why.charAt(0).toLowerCase()}${why.slice(1)}`;
    }
    // By the times: `isError` ends with each new try. Offline a read waits and is no error.
    if (running && (read.errorUpdatedAt > read.dataUpdatedAt || read.isPaused))
      return `${named}: chưa đọc được tệp đã xong chưa. Kiểm tra mạng; trang tự thử lại.`;
    if (old) return undefined;
    if (now === null) return `${title}: ${FILE_GONE}`;
    if (now?.status === "failed") return `${title}: ${buildFailed(now, orWord)}`;
    if (refused) return `${title}: ${refused}`;
    return formMessage(save.error);
  };
  const named = of.about && !old ? `${title} ${of.about}` : title;
  const [state, alert] = [said(), wrong()];

  return (
    <>
      {/* aria-disabled, not disabled: a disabled button drops the keyboard focus. */}
      <Button
        ref={button}
        type="button"
        variant={ready ? "default" : "secondary"}
        aria-disabled={waiting || save.isPending || (unsaved && !ready) || undefined}
        className="aria-disabled:opacity-50"
        onClick={press}
      >
        {ready ? "Lưu" : "Tải"} {name}
      </Button>
      {ready && held?.earlier && (
        <Button
          type="button"
          variant="quiet"
          aria-label={`Tạo tệp mới: ${name}`}
          aria-disabled={unsaved || save.isPending || undefined}
          className="aria-disabled:opacity-50"
          onClick={request}
        >
          Tạo tệp mới
        </Button>
      )}
      {/* Last in the row and as wide as it: under the buttons. */}
      <p role="status" className="order-last basis-full text-sm text-ink-3 empty:sr-only">
        {state && `${named}: ${state}`}
      </p>
      {alert && (
        <p role="alert" className="order-last basis-full text-sm text-destructive">
          {alert}
        </p>
      )}
    </>
  );
}
