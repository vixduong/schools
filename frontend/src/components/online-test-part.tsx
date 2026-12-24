import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useRef } from "react";
import { type OnlineTestDetail, TESTS_KEY, testQuery } from "@/api/online-tests";
import { FormError, formMessage, useFocusRefused } from "@/components/auth-page";
import { ConflictChoice } from "@/components/draft-controls";
import { Button } from "@/components/ui/button";
import { confirmDraft, type DraftEdit, type useDraftedEdits } from "@/lib/drafts";
import { FormFailure } from "@/lib/messages";
import { testFailure } from "@/lib/online-tests";

export type Drafted = ReturnType<typeof useDraftedEdits> & {
  test: OnlineTestDetail;
  draftId: string;
  isFetching: boolean; // the test is being read
};

type Answer = { data?: unknown; response: Response; error?: unknown };

/** One part of a test with its own saving: `saved` as the server has it until something else is
 * typed, which is a draft over the version it was typed over. */
export function useTestPart<T>(
  name: "fields" | "items" | "classes",
  saved: T,
  { test, draftId, edits, setEdits, pending, isFetching }: Drafted,
  send: (value: T, expected: number) => Promise<Answer>,
) {
  const queryClient = useQueryClient();
  const draft = edits[name];
  const value: T = draft ? JSON.parse(draft.text) : saved;
  const mutationKey = ["test-part", test.id];
  // Any part's: a second saving over the same version would read as somebody else's.
  const saving = useIsMutating({ mutationKey }) > 0;

  const save = useMutation({
    mutationKey,
    mutationFn: async (sent: Record<string, DraftEdit>) => {
      const part = sent[name] as DraftEdit;
      const { data, response, error } = await send(
        JSON.parse(part.text),
        part.expected ?? test.version,
      );
      if (!data) throw testFailure(response.status, error);
      return data as OnlineTestDetail;
    },
    onSuccess: (data, sent) => {
      queryClient.setQueryData(testQuery(test.id).queryKey, data);
      confirmDraft(draftId, sent); // also when the page was left meanwhile
      // The other parts were typed over the version this saving replaced: they go on from the new
      // one, or one's own saving would read as somebody else's.
      const over = sent[name]?.expected;
      setEdits((current) =>
        Object.fromEntries(
          Object.entries(current).map(([part, edit]) => [
            part,
            edit.expected === over ? { ...edit, expected: data.version } : edit,
          ]),
        ),
      );
    },
    // Saved or not, the test is the server's word. A failure is said without waiting for it.
    onSettled: (_, error) => {
      const read = queryClient.invalidateQueries({ queryKey: TESTS_KEY });
      return error ? undefined : read;
    },
  });

  function change(update: (current: T) => T) {
    setEdits(({ [name]: current, ...others }): Record<string, DraftEdit> => {
      const text = JSON.stringify(update(current ? JSON.parse(current.text) : saved));
      if (text === JSON.stringify(saved)) return others;
      // The version it was typed over stays: a refetch must not move it past somebody's saving.
      return { ...others, [name]: { text, expected: current ? current.expected : test.version } };
    });
  }

  // After a refusal nothing was saved: the form is free at once, and the focus goes to what was
  // refused. After a lost answer it waits for the reading.
  const unknown = !!save.error && !(save.error instanceof FormFailure);
  const held = !!pending || saving || (unknown && isFetching);

  return {
    name,
    value,
    change,
    save,
    draft,
    send: () => draft && save.mutate({ [name]: draft }),
    stale: !!draft && draft.expected !== test.version,
    held,
    busy: held || (save.isError && isFetching), // no saving until the test is read again
    keep: () => {
      setEdits((current) => ({
        ...current,
        [name]: { ...(current[name] as DraftEdit), expected: test.version },
      }));
      save.reset();
    },
    take: () => {
      setEdits((current) =>
        Object.fromEntries(Object.entries(current).filter(([part]) => part !== name)),
      );
      save.reset();
    },
  };
}

export type TestPart<T> = ReturnType<typeof useTestPart<T>>;

/** The form of a part: its fields, what became of its saving, and its button. */
export function PartForm<T>({
  part,
  conflict,
  saveLabel,
  warning,
  children,
}: {
  part: TestPart<T>;
  conflict: string; // what `Giữ của tôi` keeps, for a screen reader
  saveLabel: string;
  warning?: string;
  children: ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  useFocusRefused(form, part.save.error);
  return (
    <form
      ref={form}
      noValidate
      className="grid min-w-0 gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!part.busy && !part.stale) part.send();
      }}
    >
      <fieldset disabled={part.held} className="grid min-w-0 gap-4">
        {children}
      </fieldset>
      {part.stale ? (
        <div className="grid gap-1 text-sm">
          <p role="alert" className="text-destructive">
            Bài này vừa được lưu ở nơi khác. Giữ phần đang sửa để lưu đè lên, hoặc lấy bản mới.
          </p>
          <ConflictChoice
            name={conflict}
            takeLabel="Lấy bản mới"
            disabled={part.busy}
            onKeep={part.keep}
            onTake={part.take}
          />
        </div>
      ) : (
        <FormError message={formMessage(part.save.error)} />
      )}
      {warning && <p className="text-sm font-semibold">{warning}</p>}
      <div className="flex flex-wrap items-center gap-4">
        <Button type="submit" disabled={!part.draft || part.busy || part.stale}>
          {saveLabel}
        </Button>
        <p role="status" className="text-sm text-ink-3">
          {part.save.isPending
            ? "Đang lưu…"
            : part.draft
              ? "Chưa lưu"
              : part.save.isSuccess
                ? "Đã lưu"
                : ""}
        </p>
      </div>
    </form>
  );
}
