import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";

/** A form in a dialog. `onClose` decides whether it closes: the caller asks first when something is
 * typed, and stays while it is being saved. The other props are the form's. */
export function FormDialog({
  busy,
  onClose,
  onCloseAutoFocus,
  submit,
  children,
  ...form
}: ComponentProps<"form"> & {
  busy: boolean;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  /** The button that sends it. */
  submit: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={false}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <form noValidate autoComplete="off" className="grid gap-4" {...form}>
          {children}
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
            {submit}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
