import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { moleculeText } from "@/api/content";
import { LiveBoard, LiveMolecule } from "@/components/content/live-drawing";
import { Button } from "@/components/ui/button";
import {
  type Board,
  isKnownBlock,
  type Label,
  type MoleculeFormat,
  type MoleculeStyle,
  snapshotUrl,
} from "@/lib/blocks";
import { cn } from "@/lib/utils";

type Props = { type: string; attrs: Record<string, unknown> };

/** A molecule as it is stored: its text is asked for only now. */
function StoredMolecule({
  attrs,
  onDrawn,
}: Pick<Props, "attrs"> & { onDrawn: (drawn: boolean) => void }) {
  const file = Number(attrs.file);
  const { data, isError, isFetching } = useQuery({
    queryKey: ["content-file", file],
    queryFn: () => moleculeText(file),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY, // it never changes
  });
  const failed = isError && !isFetching;
  useEffect(() => {
    if (failed) onDrawn(false);
  }, [failed, onDrawn]);
  if (data === undefined) return null;
  return (
    <LiveMolecule
      text={data}
      alt={String(attrs.alt)}
      format={attrs.format as MoleculeFormat}
      style={attrs.style as MoleculeStyle}
      spin={attrs.spin === true}
      onDrawn={onDrawn}
    />
  );
}

/** A subject block to read: its picture. Where it may be `opened`, its library is loaded when that is
 * asked for, and the picture stays until the library has drawn. */
export function SubjectBlock({ type, attrs, opened }: Props & { opened: boolean }) {
  const [state, setState] = useState<"picture" | "opening" | "open" | "failed">("picture");
  const onDrawn = useCallback((drawn: boolean) => setState(drawn ? "open" : "failed"), []);
  const labels = (attrs.labels ?? []) as Label[];
  const live = state === "opening" || state === "open";
  return (
    // With its source, where it came with it: copied from here it is pasted whole in an editor.
    <figure
      data-block={type}
      data-attrs={isKnownBlock(type, attrs) ? JSON.stringify(attrs) : undefined}
    >
      <div className="relative grid grid-cols-1 gap-2">
        {state !== "open" && (
          <div className="block-picture">
            <img src={snapshotUrl(type, attrs)} alt={String(attrs.alt)} loading="lazy" />
            {labels.map(({ x, y }, i) => (
              <span
                key={i}
                aria-hidden="true"
                className="block-mark"
                style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
              >
                {i + 1}
              </span>
            ))}
          </div>
        )}
        {live && (
          <div className={cn("w-full", state === "opening" && "invisible absolute top-0 left-0")}>
            {type === "board" ? (
              <LiveBoard spec={attrs.spec as Board} alt={String(attrs.alt)} onDrawn={onDrawn} />
            ) : (
              <StoredMolecule attrs={attrs} onDrawn={onDrawn} />
            )}
          </div>
        )}
      </div>
      {labels.length > 0 && (
        <ol>
          {labels.map(({ text }, i) => (
            <li key={i}>{text}</li>
          ))}
        </ol>
      )}
      {opened && (type === "board" || type === "molecule3d") && (
        <Button
          type="button"
          variant="quiet"
          onClick={() => setState(live ? "picture" : "opening")}
        >
          {state === "open"
            ? "Đóng hình tương tác"
            : state === "opening"
              ? "Đang mở… Bấm để dừng"
              : "Mở hình tương tác"}
        </Button>
      )}
      {state === "failed" && (
        <p role="alert" className="text-sm text-destructive">
          Không mở được hình tương tác. Hình ở trên vẫn đủ để xem; muốn thử lại, tải lại trang.
        </p>
      )}
    </figure>
  );
}
