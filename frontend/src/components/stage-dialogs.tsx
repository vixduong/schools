import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { type Stage, type StageSheet, stageQuery, stagesQuery } from "@/api/observation";
import {
  Field,
  FormError,
  fieldError,
  formMessage,
  invalidProps,
  useFocusRefused,
} from "@/components/auth-page";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { FormFailure } from "@/lib/messages";
import { STAGE_KINDS, stageDays, stageFailure } from "@/lib/observation";
import { useFocusBack } from "@/lib/use-focus-back";

/** A question or a form about a stage. The focus goes back into the element `rowId`, or once
 * `doneAt` is set, to the element with that id. */
export function StageFrame({
  title,
  lead,
  rowId,
  doneAt,
  busy,
  onClose,
  children,
}: {
  title: string;
  lead: ReactNode;
  rowId: string;
  doneAt?: RefObject<string | undefined>;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const focusBack = useFocusBack(rowId, rowId);
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          focusBack(event);
          if (doneAt?.current) document.getElementById(doneAt.current)?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
          <DialogDescription>{lead}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

/** "Đóng", and the button that does what the dialog asks. */
export function StageButtons({
  busy,
  onClose,
  children,
}: {
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <DialogFooter>
      <Button
        type="button"
        variant="secondary"
        className="max-sm:h-11"
        disabled={busy}
        onClick={onClose}
      >
        Đóng
      </Button>
      {children}
    </DialogFooter>
  );
}

/** Makes a stage of a class, or changes the name and days of `stage`. */
export function StageDialog({
  classId,
  className,
  stage,
  stages,
  rowId,
  onClose,
}: {
  classId: number;
  className: string;
  stage?: StageSheet;
  /** Those of the class as last read, for a new one whose answer was lost. */
  stages?: Stage[];
  rowId: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const form = useRef<HTMLFormElement>(null);
  const [kind, setKind] = useState<Stage["kind"]>(stage?.kind ?? "theme");
  const [typedName, setName] = useState(stage?.name ?? "");
  const [fromOn, setFromOn] = useState(stage?.from_on ?? "");
  const [toOn, setToOn] = useState(stage?.to_on ?? "");
  const body = { name: typedName.trim(), from_on: fromOn, to_on: toOn };
  const isSame = (one: Omit<Stage, "id" | "last_release">) =>
    one.kind === kind && one.name === body.name && one.from_on === fromOn && one.to_on === toOn;
  const { queryKey } = stagesQuery(classId);
  const save = useMutation({
    mutationFn: async () => {
      const missing = {
        ...(!body.name && { name: "Nhập tên." }),
        ...(!fromOn && { from_on: "Chọn ngày." }),
        ...(!toOn && { to_on: "Chọn ngày." }),
      };
      if (Object.keys(missing).length) throw new FormFailure(undefined, missing);
      const { data, response, error } = stage
        ? await api.PUT("/api/preschool/stages/{id}/", {
            params: { path: { id: stage.id } },
            body,
          })
        : await api.POST("/api/preschool/classes/{id}/stages/", {
            params: { path: { id: classId } },
            body: { kind, ...body } as Stage,
          });
      if (!data) throw stageFailure(response.status, error);
      if (stage) queryClient.setQueryData(stageQuery(stage.id).queryKey, data as StageSheet);
    },
    onSuccess: onClose,
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey });
      if (stage) void queryClient.invalidateQueries({ queryKey: stageQuery(stage.id).queryKey });
    },
  });
  // Made after all, though the answer was lost.
  const made = save.isError && !!stages?.some(isSame);
  useEffect(() => {
    if (made) onClose();
  }, [made, onClose]);
  useFocusRefused(form, save.error);
  const busy = save.isPending;
  const day = (
    name: "from_on" | "to_on",
    label: string,
    value: string,
    set: (to: string) => void,
  ) => (
    <Field id={name} label={label} error={fieldError(save.error, name)}>
      <Input
        id={name}
        type="date"
        lang="vi"
        className="max-sm:h-11"
        value={value}
        disabled={busy}
        onChange={(event) => set(event.target.value)}
        {...invalidProps(save.error, name)}
      />
    </Field>
  );
  return (
    <StageFrame
      title={
        stage ? `Sửa “${stage.name}”, lớp ${className}` : `Thêm giai đoạn cho lớp ${className}`
      }
      lead="Tên và ngày chỉ sửa được khi chưa ai ghi nhận xét. Phụ huynh đọc được tên khi giai đoạn được công bố."
      rowId={rowId}
      busy={busy}
      onClose={onClose}
    >
      <form
        ref={form}
        noValidate
        autoComplete="off"
        className="grid min-w-0 gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) save.mutate();
        }}
      >
        {!stage && (
          <Field id="kind" label="Loại">
            <NativeSelect
              id="kind"
              className="max-sm:h-11"
              value={kind}
              disabled={busy}
              onChange={(event) => setKind(event.target.value as Stage["kind"])}
            >
              {STAGE_KINDS.map((one) => (
                <option key={one.value} value={one.value}>
                  {one.label}
                </option>
              ))}
            </NativeSelect>
          </Field>
        )}
        <Field id="name" label="Tên" error={fieldError(save.error, "name")}>
          <Input
            id="name"
            autoComplete="off"
            maxLength={150}
            placeholder="Chủ đề Gia đình"
            className="max-sm:h-11"
            value={typedName}
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
            {...invalidProps(save.error, "name")}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          {day("from_on", "Từ ngày", fromOn, setFromOn)}
          {day("to_on", "Đến hết ngày", toOn, setToOn)}
        </div>
        <FormError message={made ? undefined : formMessage(save.error)} />
        <StageButtons busy={busy} onClose={onClose}>
          <Button
            type="submit"
            className="max-sm:h-11"
            disabled={busy || (!!stage && isSame(stage))}
          >
            {stage ? "Lưu" : "Thêm giai đoạn"}
          </Button>
        </StageButtons>
      </form>
    </StageFrame>
  );
}

/** Removes a stage nobody has used, and goes to the class's others. */
export function RemoveStageDialog({
  stage,
  rowId,
  onClose,
}: {
  stage: StageSheet;
  rowId: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const remove = useMutation({
    mutationFn: async () => {
      const { response, error } = await api.DELETE("/api/preschool/stages/{id}/", {
        params: { path: { id: stage.id } },
      });
      // Gone already: by this dialog, whose answer was lost, or by a colleague.
      if (!response.ok && response.status !== 404) throw stageFailure(response.status, error);
    },
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: stagesQuery(stage.school_class).queryKey });
      await navigate({
        to: "/classes/$classId/stages",
        params: { classId: String(stage.school_class) },
      });
      queryClient.removeQueries({ queryKey: stageQuery(stage.id).queryKey });
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: stageQuery(stage.id).queryKey }),
  });
  return (
    <StageFrame
      title={`Xóa “${stage.name}”, lớp ${stage.class_name}?`}
      lead={`${stageDays(stage)}. Chưa ai ghi nhận xét trong giai đoạn này. Xóa rồi thì không lấy lại được.`}
      rowId={rowId}
      busy={remove.isPending}
      onClose={onClose}
    >
      <FormError message={formMessage(remove.error)} />
      <StageButtons busy={remove.isPending} onClose={onClose}>
        <Button
          variant="destructive"
          className="max-sm:h-11"
          disabled={remove.isPending}
          onClick={() => remove.mutate()}
        >
          Xóa giai đoạn
        </Button>
      </StageButtons>
    </StageFrame>
  );
}
