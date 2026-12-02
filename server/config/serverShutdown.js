export function createServerShutdown({
  server, recorder, disconnect, httpGraceMs = 4000, deadlineMs = 8000,
  forceExit = () => process.exit(1),
}) {
  let closing;
  async function close() {
    const deadline = setTimeout(forceExit, deadlineMs);
    try {
      await new Promise((resolve) => {
        const timeout = setTimeout(() => {
          server.closeAllConnections();
          resolve();
        }, httpGraceMs);
        server.close(() => {
          clearTimeout(timeout);
          resolve();
        });
      });
      try { await recorder?.shutdown(); }
      finally { await disconnect(); }
    } finally {
      clearTimeout(deadline);
    }
  }
  return () => closing ??= close();
}
