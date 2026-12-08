type BodyResult<T> = { data: T; failure?: never } | { data?: never; failure: "invalid" | "too_large" };

export function requestMediaType(request: Request) {
  return request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() ?? "";
}

export function isCrossOriginBrowserRequest(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  return site === "cross-site" || site === "same-site";
}

export async function readBoundedRequestBody<T>(
  request: Request,
  maxBytes: number,
  parse: (body: Response) => Promise<T>,
): Promise<BodyResult<T>> {
  const length = request.headers.get("content-length");
  if (length !== null) {
    if (!/^\d+$/.test(length)) return { failure: "invalid" };
    if (Number(length) > maxBytes) return { failure: "too_large" };
  }
  if (!request.body) return { failure: "invalid" };

  let received = 0;
  const body = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > maxBytes) {
        controller.error(new Error("Request body limit exceeded"));
        return;
      }
      controller.enqueue(chunk);
    },
  }));

  try {
    return {
      data: await parse(new Response(body, {
        headers: { "Content-Type": request.headers.get("content-type") ?? "" },
      })),
    };
  } catch {
    return { failure: received > maxBytes ? "too_large" : "invalid" };
  }
}
