// A fleet run can outlive both Bun's 30s idle timeout and Compute's 60s
// first-byte deadline. Leading whitespace keeps a single JSON document valid.
// After headers are sent, callers must check the final JSON for errors.
export function streamCollection(result: Promise<Response>): Response {
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval>;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const pulse = () => controller.enqueue(encoder.encode("\n"));
      pulse();
      timer = setInterval(pulse, 15_000);
      void result
        .then((response) => response.text())
        .then((json) => {
          if (cancelled) return;
          controller.enqueue(encoder.encode(json));
          controller.close();
        })
        .catch((error) => {
          if (!cancelled) controller.error(error);
        })
        .finally(() => clearInterval(timer));
    },
    cancel() {
      cancelled = true;
      clearInterval(timer);
    },
  });
  return new Response(body, {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
