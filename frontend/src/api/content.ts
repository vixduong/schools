import { api } from "./client";
import { uploadFailure } from "@/lib/content-failures";

/** Upload a picture for rich content; its id goes into an `image` node. */
export async function uploadImage(file: File): Promise<number> {
  const { data, response, error } = await api.POST("/api/content/images/", {
    body: { file: "" }, // the schema writes a file as text; the form below is what is sent
    bodySerializer: () => {
      const form = new FormData();
      form.append("file", file);
      return form;
    },
  });
  if (!data) throw uploadFailure(response.status, error);
  return data.id;
}
