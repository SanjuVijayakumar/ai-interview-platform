import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

const loadingState = { data: null, loading: true, error: false };

export function useAdminRead(read, capability, { enabled = true, onMissing, clearOnMissing = false } = {}) {
  const [result, setResult] = useState(null);
  const pending = useRef(null);
  const committed = useRef(null);

  const load = useCallback(async () => {
    if (!enabled || pending.current || !capability.isCurrent()) return;
    const controller = new AbortController();
    pending.current = controller;
    const current = () => pending.current === controller && !controller.signal.aborted && capability.isCurrent();
    setResult((previous) => ({
      read, capability, loading: true, error: false,
      data: previous?.read === read && previous.capability === capability ? previous.data : null,
    }));
    try {
      const data = await read(controller.signal);
      if (current()) setResult({ read, capability, data, loading: false, error: false });
    } catch (error) {
      if (!current()) return;
      if (error?.status === 404 && onMissing) {
        setResult(null);
        onMissing();
      } else {
        setResult((previous) => ({ ...previous, loading: false, error: true, errorStatus: error?.status,
          data: clearOnMissing && error?.status === 404 ? null : previous.data }));
      }
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }, [read, capability, enabled, onMissing, clearOnMissing]);

  useLayoutEffect(() => {
    committed.current = load;
    return () => {
      committed.current = null;
      pending.current?.abort();
      pending.current = null;
    };
  }, [load]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => { if (active && committed.current === load) void load(); });
    return () => { active = false; };
  }, [load]);

  const current = enabled && result?.read === read && result.capability === capability && capability.isCurrent();
  return { ...(current ? result : loadingState), load };
}
