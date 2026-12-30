import { use, useEffect, useMemo, useSyncExternalStore } from "react";
import { dictionaryVersion, loadHyphenationLangs, missingDictionary, subscribeDictionaries } from "../core/hyphenation.js";
import { init, isReady } from "../core/wasm.js";

// React may restart a suspended render before any effect has committed.
// Preserve the result across those attempts. WASM owns successful loads.
const pending = new Map<string, Promise<Error | null>>();

function request(key: string, start: () => Promise<void>): Promise<Error | null> {
  const existing = pending.get(key);
  if (existing) return existing;
  const ready = start().then(() => null, (cause: unknown) =>
    cause instanceof Error ? cause : new Error(String(cause)));
  pending.set(key, ready);
  void ready.then((error) => {
    if (!error) pending.delete(key);
    else {
      // A throwing hook or an abandoned tree may never commit.
      const expiry = setTimeout(() => forget(key, ready), 1000);
      if (typeof expiry === "object") expiry.unref();
    }
  });
  return ready;
}

function forget(key: string, ready: Promise<Error | null>) {
  if (pending.get(key) === ready) pending.delete(key);
}

const inactive = () => () => undefined;

export function useEngine(hyphenate: boolean, lang: string): {
  error: Error | null;
  lang: string;
  version: number;
} {
  // Keep the resource stable across Suspense replays even when another
  // view completes the load. Preloaded resources must work in renderToString.
  const engine = useMemo(() => isReady() ? null : request("wasm", init), []);
  const initError = engine && use(engine);
  const dictionary = useMemo(() => {
    const key = !initError && hyphenate ? missingDictionary(lang) : undefined;
    return { key, promise: key ? request(key, () => loadHyphenationLangs([key])) : null };
  }, [hyphenate, lang, initError]);
  const dictionaryError = dictionary.promise && use(dictionary.promise);
  useEffect(() => {
    if (engine && initError) forget("wasm", engine);
    if (dictionary.key && dictionary.promise && dictionaryError) forget(dictionary.key, dictionary.promise);
  }, [engine, initError, dictionary, dictionaryError]);

  const snapshot = () => hyphenate ? dictionaryVersion(lang) : 0;
  const version = useSyncExternalStore(hyphenate ? subscribeDictionaries : inactive, snapshot, snapshot);
  const error = initError ?? (version ? null : dictionaryError);
  return useMemo(() => ({ error, lang, version }), [error, lang, version]);
}
