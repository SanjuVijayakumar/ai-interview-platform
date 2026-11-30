export function observeRequestAbort(req, res) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const close = () => {
    if (!res.writableEnded) abort();
  };
  req.once("aborted", abort);
  res.once("close", close);
  if (req.aborted || (res.destroyed && !res.writableEnded)) abort();
  return {
    signal: controller.signal,
    dispose() {
      req.removeListener("aborted", abort);
      res.removeListener("close", close);
    },
  };
}
