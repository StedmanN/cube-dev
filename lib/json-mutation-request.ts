import { isCrossOriginBrowserRequest, readBoundedRequestBody, requestMediaType } from "./bounded-request-body";

const MAX_JSON_MUTATION_BYTES = 2 * 1024 * 1024;
type JsonMutationResult = { body: Record<string, unknown>; response?: never } | { body?: never; response: Response };

function reject(error: string, status: number): JsonMutationResult {
  return { response: Response.json({ ok: false, error }, { status }) };
}

export async function readJsonMutation(request: Request): Promise<JsonMutationResult> {
  if (isCrossOriginBrowserRequest(request)) {
    return reject("This action must be submitted from CUBE.", 403);
  }
  if (requestMediaType(request) !== "application/json") {
    return reject("This action requires an application/json request.", 415);
  }

  const result = await readBoundedRequestBody(request, MAX_JSON_MUTATION_BYTES, async (body) => {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await body.arrayBuffer());
    return JSON.parse(text) as unknown;
  });
  if (result.failure === "too_large") return reject("This request exceeds the 2 MiB limit.", 413);
  if (result.failure || result.data === null || typeof result.data !== "object" || Array.isArray(result.data)) {
    return reject("The request body must contain a valid JSON object.", 400);
  }
  return { body: result.data as Record<string, unknown> };
}
