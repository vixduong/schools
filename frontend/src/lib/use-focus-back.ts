import { useState } from "react";

/** For the `onCloseAutoFocus` of a dialog opened from a row (`rowId`): the focus goes back to the
 * button pressed; when that is gone, to the first one left in the row, or else to `otherwiseId`. */
export function useFocusBack(rowId: string, otherwiseId: string) {
  const [opener] = useState(() => document.activeElement);
  return (event: Event) => {
    event.preventDefault();
    const row = document.getElementById(rowId);
    const back = row?.contains(opener) ? (opener as HTMLElement) : row?.querySelector("button");
    (back ?? document.getElementById(otherwiseId))?.focus();
  };
}
