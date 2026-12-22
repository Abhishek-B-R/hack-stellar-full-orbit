const consoleToken =
  document.querySelector<HTMLMetaElement>('meta[name="console-token"]')?.content ?? "";

/** Calls the console API and throws the server's own message when it refuses. */
export async function api<T>(
  path: string,
  options: { method?: "GET" | "POST" | "DELETE"; body?: unknown } = {},
): Promise<T> {
  const { body, method = body === undefined ? "GET" : "POST" } = options;
  const response = await fetch(path, {
    method,
    headers: { "content-type": "application/json", "x-console-token": consoleToken },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => undefined)) as
      { message?: string } | undefined;
    throw new Error(detail?.message ?? `request failed with status ${response.status}`);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}
