import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, messageOf, signedInEvent } from "@/lib/api-client";
import { parseSchema, type FormSchema } from "@/lib/form-schema";
import type { SavedForm } from "@/lib/form-types";

// Key order differs between the editor and the database, and empty values disappear on the way.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([key, item]) => [key, canonical(item)]));
}
export function sameDraft(left: FormSchema | null, right: FormSchema | null) {
  if (!left || !right) return left === right;
  const shape = (draft: FormSchema) => { try { return parseSchema(draft); } catch { return draft; } };
  return JSON.stringify(canonical(shape(left))) === JSON.stringify(canonical(shape(right)));
}

/** What the editor opens: the last thing that was typed, finished or not. */
export const workingDraft = (form: SavedForm) => form.unfinished ?? form.draft;

export type SaveProblem = { kind: "offline" | "session" | "other"; message: string; again: boolean };

// A copy on this device, from the first keystroke until the server has it. It outlives Back, a reload and a lost connection.
type Backup = { base: string; draft: FormSchema };
const backup = {
  read(key: string): Backup | null { try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; } },
  write(key: string, value: Backup) { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } },
  clear(key: string) { try { localStorage.removeItem(key); } catch { /* Storage is off. */ } },
};

export function useFormDraft(id: string, ownerId: string, onSaved: (form: SavedForm) => void) {
  const key = `fold-draft:${ownerId}:${id}`;
  const [form, setFormState] = useState<SavedForm | null>(null);
  const [draft, setDraft] = useState<FormSchema | null>(null);
  const [loadError, setLoadError] = useState("");
  const [problem, setProblem] = useState<SaveProblem | null>(null);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<SavedForm | null>(null);
  const [attempt, retryLoad] = useState(0);
  const server = useRef<SavedForm | null>(null);
  const latest = useRef<FormSchema | null>(null);
  const running = useRef<Promise<boolean> | null>(null);
  const blocked = useRef(false), backedUp = useRef(true);
  const report = useRef(onSaved);
  report.current = onSaved;

  const setForm = useCallback((saved: SavedForm) => { server.current = saved; setFormState(saved); report.current(saved); }, []);
  const adopt = useCallback((saved: SavedForm, text = workingDraft(saved)) => { setForm(saved); latest.current = text; setDraft(text); }, [setForm]);
  const pending = () => Boolean(latest.current && server.current && !sameDraft(latest.current, workingDraft(server.current)));

  const load = useCallback(async () => {
    try {
      const saved = await api<SavedForm>(`/api/forms/${id}`);
      const kept = backup.read(key);
      setLoadError("");
      if (kept && !sameDraft(kept.draft, workingDraft(saved))) {
        adopt(saved, kept.draft);
        // Typed here, but someone or another window has changed the form since.
        if (kept.base !== saved.updatedAt) { blocked.current = true; setConflict(saved); }
      } else { backup.clear(key); adopt(saved); }
    } catch (cause) { setLoadError(messageOf(cause)); }
  }, [id, key, adopt]);
  useEffect(() => { void load(); }, [load, attempt]);

  /** A function gets the draft as it is by then, for a change that took a while. */
  function updateDraft(change: FormSchema | ((now: FormSchema) => FormSchema)) {
    const next = typeof change === "function" ? change(latest.current!) : change;
    latest.current = next;
    setDraft(next);
    // What the server refused may be fixed by this change, so it is tried again.
    setProblem(now => now?.kind === "other" ? null : now);
    if (server.current) backedUp.current = backup.write(key, { base: server.current.updatedAt, draft: next });
  }

  /** Resolves to true once the server has everything that was typed. */
  const save = useCallback((keepalive = false): Promise<boolean> => running.current ??= (async () => {
    // Without this pause, a save with nothing to do would end before it is remembered as running, and block every later one.
    await null;
    try {
      while (pending() && !blocked.current) {
        const snapshot = latest.current!;
        setSaving(true);
        try {
          const saved = await api<SavedForm>(`/api/forms/${id}`, "PATCH", { draft: snapshot, expectedUpdatedAt: server.current!.updatedAt },
            // Browsers finish a small request after the page is gone, a large one not. The copy on this device covers that.
            { keepalive: keepalive && JSON.stringify(snapshot).length < 40_000 });
          setProblem(null);
          setForm(saved);
          if (latest.current === snapshot) backup.clear(key);
          else backup.write(key, { base: saved.updatedAt, draft: latest.current! });
        } catch (cause) {
          const error = cause as ApiError;
          if (error.code === "CHANGED_ELSEWHERE") {
            const other = await api<SavedForm>(`/api/forms/${id}`);
            if (sameDraft(workingDraft(other), latest.current)) { backup.clear(key); setForm(other); continue; }
            blocked.current = true;
            setConflict(other);
            return false;
          }
          throw cause;
        }
      }
      return !pending();
    } catch (cause) {
      const error = cause as ApiError;
      setProblem({ kind: error.offline ? "offline" : error.status === 401 ? "session" : "other", message: messageOf(cause, "Your changes could not be saved."), again: Boolean(error.offline) || error.status >= 500 || error.status === 429 });
      return false;
    } finally { running.current = null; setSaving(false); }
  })(), [id, key, setForm]);

  const dirty = Boolean(form && draft && !sameDraft(draft, workingDraft(form)));
  useEffect(() => {
    if (!dirty || problem || conflict) return;
    const timer = setTimeout(() => { void save(); }, 800);
    return () => clearTimeout(timer);
  }, [draft, dirty, problem, conflict, save]);
  // A lost connection or a busy server repairs itself.
  useEffect(() => {
    if (!problem) return;
    const again = () => { void save(); };
    const timer = problem.again ? setInterval(again, 10_000) : undefined;
    window.addEventListener("online", again);
    window.addEventListener(signedInEvent, again);
    return () => { clearInterval(timer); window.removeEventListener("online", again); window.removeEventListener(signedInEvent, again); };
  }, [problem, save]);

  useEffect(() => {
    const hide = () => { if (document.visibilityState === "hidden") void save(true); else void look(); };
    // Coming back to this window: show what was changed in another one, unless something is still being saved here.
    async function look() {
      if (!server.current || running.current || pending() || blocked.current) return;
      try {
        const now = await api<SavedForm>(`/api/forms/${id}`);
        if (now.updatedAt !== server.current.updatedAt && !pending() && !running.current) adopt(now);
      } catch { /* The next save says what is wrong. */ }
    }
    const warn = (event: BeforeUnloadEvent) => { if (pending() && !backedUp.current) { event.preventDefault(); event.returnValue = ""; } };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("focus", look);
    window.addEventListener("beforeunload", warn);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("focus", look);
      window.removeEventListener("beforeunload", warn);
      void save(true);
    };
  }, [id, save, adopt]);

  function settle(choice: "mine" | "theirs") {
    if (!conflict) return;
    blocked.current = false;
    setConflict(null);
    if (choice === "theirs") { backup.clear(key); adopt(conflict); return; }
    setForm(conflict);
    updateDraft({ ...latest.current! });
    void save();
  }

  return {
    form, draft, dirty, saving, problem, loadError, conflict, settle, updateDraft, save,
    reload: () => retryLoad(value => value + 1),
    current: () => server.current,
    /** After publishing and similar: the server's answer, without touching newer typing. */
    accept: setForm,
    forget: () => backup.clear(key),
  };
}
