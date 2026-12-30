'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fingerprint, invoices, recoveryCandidate, reductions, serverSchema, wizardSchema, type Draft,
} from '@/domain/ganancias/persistence/wizardIntegrity';
import {
  buildWizardLocalDraftKey, buildWizardNewLocalDraftKey, WIZARD_LOCAL_DRAFT_STORAGE_ERROR_MESSAGE,
} from '@/domain/ganancias/presentation/wizardDraftRecovery';
import { isTaxReturnImmutable } from '@/domain/ganancias/workflow/taxReturnWorkflow';

type Version = { data: Draft; updatedAt: string; signature: string };
type Options = {
  id: string;
  draft: Record<string, unknown>;
  immutable: boolean;
  paused: boolean;
  apply: (draft: Draft) => void;
  created: (id: string) => void;
  setStatus: (status: string) => void;
};

async function fetchVersion(id: string, signal?: AbortSignal) {
  const res = await fetch('/api/declaraciones/' + id, { cache: 'no-store', signal });
  const body = await res.json();
  const checked = serverSchema.safeParse(body.data);
  if (!res.ok || !body.success || !checked.success || checked.data.id !== id) {
    throw new Error('No se pudo validar la DDJJ completa. No se habilitó el guardado.');
  }
  return checked.data;
}

function latestCopy(server: Awaited<ReturnType<typeof fetchVersion>>) {
  const prefix = buildWizardLocalDraftKey(server.id);
  let latest = null;
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || (key !== prefix && !key.startsWith(prefix + ':'))) continue;
    const copy = recoveryCandidate(localStorage.getItem(key) || '', server);
    if (copy && (!latest || copy.savedAt > latest.savedAt)) latest = copy;
  }
  return latest;
}

export function useWizardPersistence({ id, draft: input, immutable, paused, apply, created, setStatus }: Options) {
  // Congelar la petición por contenido, aun si una celda se edita durante la escritura.
  const serialized = JSON.stringify(input);
  const draft = useMemo<Record<string, unknown>>(() => JSON.parse(serialized), [serialized]);
  const [initialId] = useState(id);
  const [ready, setReady] = useState(!initialId);
  const [loadError, setLoadError] = useState(false);
  const [ack, setAck] = useState<Version | null>(null);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [localError, setLocalError] = useState('');
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const session = useRef('');
  const [readingHistory, setReadingHistory] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    if (initialId) {
      fetchVersion(initialId, controller.signal).then(server => {
        if (controller.signal.aborted) return;
        let selected: Draft = server;
        if (!isTaxReturnImmutable(server.status)) {
          try {
            const copy = new URLSearchParams(window.location.search).has('soloBase') ? null : latestCopy(server);
            if (copy && window.confirm('Hay una copia local más reciente para esta DDJJ. ¿Recuperar para revisar? Cancelar conserva la base sin modificarla.')) {
              selected = copy;
              setReview(true);
            }
          } catch {
            setLocalError(WIZARD_LOCAL_DRAFT_STORAGE_ERROR_MESSAGE);
          }
        }
        setAck({ data: server, updatedAt: server.updatedAt, signature: fingerprint(server) });
        setStatus(server.status);
        apply(selected);
        setReady(true);
      }).catch(() => {
        if (!controller.signal.aborted) setLoadError(true);
      });
    }
    return () => { alive.current = false; controller.abort(); };
  }, [initialId, apply, setStatus]);

  const signature = useMemo(() => fingerprint(draft), [draft]);
  const dirty = ready && !immutable && (ack ? signature !== ack.signature : Boolean(draft.cuit && draft.clientName));
  const checked = useMemo(() => dirty ? wizardSchema.safeParse(draft) : null, [dirty, draft]);
  const removals = ack && checked?.success ? reductions(ack.data, checked.data) : [];
  const needsReview = review || removals.length > 0;

  const save = useCallback(async (mode: 'auto' | 'borrador' | 'cerrar') => {
    if (!alive.current || !ready || immutable || paused || lock.current || conflict || (id && !ack)) return false;
    if (!dirty && mode !== 'cerrar') return false;
    const parsed = wizardSchema.safeParse(draft);
    if (!parsed.success) {
      setError('Revise el campo incompleto: ' + parsed.error.issues[0].path.join('.'));
      return false;
    }
    const changes = ack ? reductions(ack.data, parsed.data) : [];
    if (mode === 'auto' && (review || changes.length || error || localError)) return false;
    if (review && mode === 'cerrar') return false;
    if (changes.length && !window.confirm('¿Confirma eliminar o poner a cero estos datos?\n' + changes.join('\n'))) return false;
    lock.current = true;
    setBusy(true);
    const status = mode === 'cerrar' ? 'Cerrada' : 'Borrador';
    try {
      const res = await fetch('/api/declaraciones' + (id ? '/' + id : ''), {
        method: id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...draft, id, status, lastKnownUpdatedAt: ack?.updatedAt, confirmedRemovals: changes }),
      });
      const body = await res.json();
      if (!alive.current) return false;
      if (res.status === 409 && id) setConflict(true);
      const date = body.data?.updatedAt;
      if (!res.ok || !body.success || typeof date !== 'string' || !Number.isFinite(Date.parse(date)) ||
          body.data.status !== status || (!id && !body.data.id) || (ack && date === ack.updatedAt)) {
        throw new Error(body.error || 'La base no confirmó el guardado.');
      }
      if (!id) {
        created(body.data.id);
        window.history.replaceState(null, '', '/declaraciones/' + body.data.id + '/wizard');
      }
      setStatus(status);
      setAck({ data: parsed.data, updatedAt: date, signature });
      setError('');
      setReview(false);
      return true;
    } catch (err) {
      setError(err instanceof Error && !(err instanceof TypeError) && !(err instanceof SyntaxError)
        ? err.message : 'No se confirmó el guardado. Verifique la conexión y vuelva a intentar.');
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, [ready, immutable, paused, conflict, id, ack, dirty, draft, review, error, localError, created, setStatus, signature]);

  const copyData = useCallback(() => JSON.stringify({
    ...draft, id, baseUpdatedAt: ack?.updatedAt, savedAt: new Date().toISOString(),
  }), [draft, id, ack]);

  useEffect(() => {
    if (!dirty || needsReview || conflict || (!id && draft.currentStep === 1)) return;
    // Una clave por instancia. No modificar las copias anteriores, ni al cancelar ni al guardar.
    try {
      session.current ||= crypto.randomUUID();
      const key = id ? buildWizardLocalDraftKey(id) : buildWizardNewLocalDraftKey(String(draft.cuit)) + ':' + draft.fiscalYear;
      // Conservar la última copia recuperable mientras se completa un dato obligatorio.
      const suffix = checked?.success ? '' : ':incompleta';
      localStorage.setItem(key + ':' + session.current + suffix, copyData());
    } catch {
      queueMicrotask(() => setLocalError(WIZARD_LOCAL_DRAFT_STORAGE_ERROR_MESSAGE));
      return;
    }
    if (!checked?.success || busy || paused || error || localError) return;
    const timer = setTimeout(() => void save('auto'), 1600);
    return () => clearTimeout(timer);
  }, [dirty, checked?.success, needsReview, id, draft, copyData, busy, paused, conflict, error, localError, save]);

  const recoverNew = () => {
    if (id || !ready || lock.current || draft.currentStep !== 1 || !draft.cuit || !draft.clientName) return;
    const prefix = buildWizardNewLocalDraftKey(String(draft.cuit)) + ':' + draft.fiscalYear + ':';
    try {
      let latest: { savedAt: number; data: Draft } | undefined;
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key?.startsWith(prefix)) continue;
        let raw;
        try {
          raw = JSON.parse(localStorage.getItem(key) || 'null');
        } catch {
          continue;
        }
        const result = wizardSchema.safeParse(raw);
        if (!result.success || raw.id !== '' || raw.cuit !== draft.cuit || raw.fiscalYear !== draft.fiscalYear ||
            raw.clientName !== draft.clientName || !Number.isFinite(Date.parse(raw.savedAt))) continue;
        if (!latest || Date.parse(raw.savedAt) > latest.savedAt) latest = { savedAt: Date.parse(raw.savedAt), data: result.data };
      }
      if (!latest) return window.alert('No hay una copia nueva válida para este cliente y período.');
      if (window.confirm('¿Reemplazar la carga de esta ventana por la copia del ' +
          new Date(latest.savedAt).toLocaleString('es-AR') + ' para revisar? No se guardará automáticamente.')) {
        setReview(true);
        apply(latest.data);
      }
    } catch {
      setLocalError(WIZARD_LOCAL_DRAFT_STORAGE_ERROR_MESSAGE);
    }
  };

  const download = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([copyData()], { type: 'application/json' }));
    link.download = 'DDJJ-' + (id || 'nueva') + '-' + Date.now() + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  };

  const recoverInvoices = async () => {
    if (!ack || dirty || immutable || lock.current || paused || ack.data.sales.length || ack.data.purchases.length) return;
    lock.current = true;
    setBusy(true);
    setReadingHistory(true);
    try {
      const response = await fetch('/api/declaraciones/' + id + '?historial=comprobantes', {
        cache: 'no-store', headers: { 'if-unmodified-since-version': ack.updatedAt },
      });
      const body = await response.json();
      if (!response.ok || !body.success || body.data.id !== id) throw new Error(body.error);
      const rows = invoices.parse(body.data);
      if (!alive.current || !window.confirm('Versión del ' + new Date(body.data.runDate).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour12: false }) + ' ART' +
        ': ' + rows.sales.length + ' ventas y ' + rows.purchases.length +
        ' compras. ¿Cargar solo estos comprobantes para revisar sin guardar?')) return;
      setReview(true);
      apply({ ...ack.data, ...rows, currentStep: 2 });
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'No se pudo leer el historial.');
    } finally {
      lock.current = false;
      setBusy(false);
      setReadingHistory(false);
    }
  };

  return {
    ready, loadError, dirty, busy, readingHistory, conflict, error, localError, needsReview, download, recoverInvoices, recoverNew, save,
    updatedAt: ack?.updatedAt, invalid: checked && !checked.success ? checked.error.issues[0].path.join('.') : '',
  };
}
