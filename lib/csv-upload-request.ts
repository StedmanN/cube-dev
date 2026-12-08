import { isCrossOriginBrowserRequest, readBoundedRequestBody, requestMediaType } from "./bounded-request-body";

const MAX_CSV_UPLOAD_BYTES = 10 * 1024 * 1024;

type UploadFormResult = { formData: FormData; response?: never } | { formData?: never; response: Response };

function uploadError(error: string, status: number): UploadFormResult {
  return { response: Response.json({ ok: false, error }, { status }) };
}

export async function readCsvUploadForm(request: Request): Promise<UploadFormResult> {
  if (isCrossOriginBrowserRequest(request)) {
    return uploadError("This upload must be submitted from CUBE.", 403);
  }  if (requestMediaType(request) !== "multipart/form-data") {
    return uploadError("CSV uploads require a multipart form.", 415);
  }

  const result = await readBoundedRequestBody(request, MAX_CSV_UPLOAD_BYTES, (body) => body.formData());
  if (result.failure === "too_large") return uploadError("The CSV upload exceeds the 10 MiB request limit.", 413);
  if (result.failure) return uploadError("The CSV upload form is empty or malformed.", 400);
  return { formData: result.data };
}
