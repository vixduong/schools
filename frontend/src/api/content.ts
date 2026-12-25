import { api } from "./client";
import {
  FIGURE_REFUSED,
  FILE_REFUSED,
  MOLECULE_REFUSED,
  uploadFailure,
} from "@/lib/content-failures";
import { refusal } from "@/lib/messages";

// The schema writes a file as text; the form is what is sent.
const sending = (file: Blob, name?: string) => ({
  body: { file: "" },
  bodySerializer: () => {
    const form = new FormData();
    form.append("file", file, name);
    return form;
  },
});

/** Upload a picture for rich content; its id goes into an `image` node or a block. A refusal is said
 * under `field`, or of the whole form where nobody chose the picture (""). */
export async function uploadImage(file: File, field = "image-file"): Promise<number> {
  const { data, response, error } = await api.POST("/api/content/images/", sending(file));
  if (!data) throw uploadFailure(response.status, error, FILE_REFUSED, field);
  return data.id;
}

/** Upload the picture of a board; its id is the board's `snapshot`. */
export async function uploadFigure(svg: string): Promise<number> {
  const file = new Blob([svg], { type: "image/svg+xml" });
  const { data, response, error } = await api.POST(
    "/api/content/figures/",
    sending(file, "board.svg"),
  );
  if (!data) throw uploadFailure(response.status, error, FIGURE_REFUSED);
  return data.id;
}

/** Upload a molecule. The server says which format its text is of. */
export async function uploadMolecule(file: Blob) {
  const { data, response, error } = await api.POST(
    "/api/content/files/",
    sending(file, "molecule.txt"),
  );
  if (!data) throw uploadFailure(response.status, error, MOLECULE_REFUSED, "molecule-file");
  return data;
}

/** The text of an uploaded molecule. */
export async function moleculeText(id: number): Promise<string> {
  const { data, response, error } = await api.GET("/api/content/files/{id}/", {
    params: { path: { id } },
    parseAs: "text",
  });
  if (data === undefined)
    throw refusal(response.status, error, "Không tải được tệp phân tử. Tải lại trang để thử lại.");
  return data;
}
