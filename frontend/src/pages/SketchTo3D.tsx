import { useEffect, useMemo, useRef, useState } from 'react';
import { AiLimitError, AiStoppedError, cancelReadings, listSketchModels, startReading, waitForReading, type SketchModel } from '../ai/serverReader';
import { readingToSpec } from '../ai/drawingSchema';
import { IS_SKETCH_PAGE } from '../config';
import { MaterialTable } from '../components/MaterialTable';
import { ModelViewer } from '../components/ModelViewer';
import { ConfirmDialog, EmptyState, ErrorList, PageHeader } from '../components/ui';
import { DRAWING_ACCEPT, deleteDrawing, reassignDrawings, saveDrawing, type DrawingMeta } from '../data/drawingStore';
import { errorMessages } from '../data/repository';
import { blankSpec, buildModel, headerErrors, kindOf, type BuilderSpec } from '../domain/modelBuilder';
import { compareSpecs, type OtherValue } from '../domain/compareSpecs';
import type { ElementRecord, ModelRecord } from '../domain/types';
import { TYPE_COLORS } from '../lib/colors';
import { downloadText } from '../lib/download';
import { useApp } from '../state/AppContext';
import { DrawingView, N, nextRevision, openSpecInBuilder } from './ModelBuilder';
import { SKETCH_DRAFT_KEY } from './sketchDraft';

/**
 * Sketch to 3D: photo or PDF of a sketch → the AI reads the sizes → the 3D is shown next to the
 * sketch to check → it is saved as the 3D + BOQ of a project. The full form (every element) is the
 * Model Builder, opened from here with "Change everything". On its own page (/sketch-to-3d) there are
 * no PMC projects: the 3D is downloaded as a file that 3D + BOQ Upload accepts.
 */

interface Result {
  id: string;
  /** Name of the AI that read it. */
  label: string;
  spec: BuilderSpec;
  assumptions: string[];
  notes: string[];
  confidence: 'high' | 'medium' | 'low';
  seconds: number;
}
interface Pending {
  id: string;
  /** The AI asked, e.g. gemini-3.6-flash. */
  model?: string;
  label: string;
  startedAt: number;
  /** Its turn has come: when the AI started on it. */
  runningAt?: number;
}
interface Draft {
  /** Drawings are kept on the server under this id until the model is saved in its project. */
  draftId: string;
  drawings: DrawingMeta[];
  hint: string;
  results: Result[];
  pending: Pending[];
  active: string | null;
  /**
   * Results of the running reading, shown together when every AI is ready. Until then the earlier
   * results stay: a failed "Read again" loses nothing, and no 3D is made when an AI is out of requests.
   */
  fresh?: Result[];
  project: { existing: string; id: string; name: string };
}

const freshDraft = (): Draft => ({
  draftId: `SKETCH-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase(),
  drawings: [],
  hint: '',
  results: [],
  pending: [],
  active: null,
  project: { existing: '', id: '', name: '' },
});
function readDraft(): Draft {
  try {
    const d = JSON.parse(localStorage.getItem(SKETCH_DRAFT_KEY) ?? 'null') as Draft | null;
    if (d?.draftId && Array.isArray(d.results)) return { ...freshDraft(), ...d };
  } catch {
    /* unreadable: start fresh */
  }
  return freshDraft();
}

/** "Pump House, Phase 2" → "PUMP-HOUSE-PHASE-2" */
export const projectIdFrom = (name: string) =>
  name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');

const CONFIDENCE = { high: 'Sketch is clear', medium: 'Partly clear — check the sizes', low: 'Not clear — check every size' };
/** The app says sunshade everywhere; the AI and the builder may still say chhajja. */
const plain = (t: string) => t.replace(/chhajja/gi, 'sunshade');
const metres = (v: number) => (v / 1000).toFixed(2);

/** Under a size the other AI read differently: what it read. */
function Differs({ values }: { values?: OtherValue[] }) {
  if (!values) return null;
  return (
    <div className="sketch-differs">
      {values.map((v) => (
        <div key={v.label}>
          {v.label}: {v.value}
        </div>
      ))}
    </div>
  );
}

/** One AI is ready (or failed, without a result). When it was the last one, the new results replace the old. */
function settle(d: Draft, id: string, result?: Result): Draft {
  if (!d.pending.some((x) => x.id === id)) return d; // saved, stopped or started again meanwhile
  const pending = d.pending.filter((x) => x.id !== id);
  const fresh = [...(d.fresh ?? []), ...(result ? [result] : [])];
  if (pending.length || !fresh.length) return { ...d, pending, fresh: pending.length ? fresh : [] };
  const name = fresh[0].spec.projectName;
  return {
    ...d,
    pending,
    fresh: [],
    results: fresh,
    active: fresh[0].id,
    project: d.project.existing || d.project.name ? d.project : { existing: '', name, id: projectIdFrom(name) },
  };
}

export function SketchTo3D() {
  const { repo, projects, projectId, setProjectId, refresh, notify, go, role } = useApp();
  const [draft, setDraft] = useState<Draft>(readDraft);
  const [models, setModels] = useState<SketchModel[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [register, setRegister] = useState<ModelRecord[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [readErrors, setReadErrors] = useState<string[]>([]);
  const [saveErrors, setSaveErrors] = useState<string[]>([]);
  const [saved, setSaved] = useState<ModelRecord | null>(null);
  const [now, setNow] = useState(Date.now());
  const [confirmClear, setConfirmClear] = useState(false);
  const inFlight = useRef(false);
  const latest = useRef(draft);
  latest.current = draft;

  const patch = (f: (d: Draft) => Partial<Draft>) => setDraft((d) => ({ ...d, ...f(d) }));
  useEffect(() => {
    try {
      localStorage.setItem(SKETCH_DRAFT_KEY, JSON.stringify(draft));
    } catch {
      /* storage blocked or full: only not remembered after a reload */
    }
  }, [draft]);

  const loadModels = () =>
    listSketchModels()
      .then((list) => {
        setModels(list);
        const first = list.find((m) => m.available);
        setPicked((p) => (p.length || !first ? p : [first.id]));
        return list;
      })
      .catch((e) => {
        setModels((m) => m ?? []);
        setReadErrors(errorMessages(e));
        return null;
      });
  useEffect(() => void loadModels(), []);
  // an AI opens again: take its note off without a reload of the page
  useEffect(() => {
    const left = (models ?? []).flatMap((m) => (m.limit ? [m.limit.seconds] : []));
    if (!left.length) return;
    const t = setTimeout(() => void loadModels(), Math.min(...left, 3600) * 1000 + 2000);
    return () => clearTimeout(t);
  }, [models]);
  /** One of the chosen AIs is out of requests: stop them all, make no 3D from the others. */
  const [stopped, setStopped] = useState<string[]>([]);
  const stopAll = (label: string, message: string) => {
    setStopped([`${label}: ${message}`]);
    setReadErrors([]);
    void cancelReadings(latest.current.pending.map((x) => x.id)).catch(() => {});
    setDraft((d) => ({ ...d, pending: [], fresh: [] }));
    void loadModels();
  };
  useEffect(() => {
    if (!IS_SKETCH_PAGE) void repo.listModels().then(setRegister);
  }, [repo, saved]);

  // Follow every reading that is running, also one started before the page was closed or reloaded.
  const following = useRef(new Map<string, AbortController>());
  useEffect(() => {
    for (const p of draft.pending) {
      if (following.current.has(p.id)) continue;
      const abort = new AbortController();
      following.current.set(p.id, abort);
      waitForReading(p.id, abort.signal, p.startedAt, () =>
        setDraft((d) =>
          d.pending.some((x) => x.id === p.id && !x.runningAt) ? { ...d, pending: d.pending.map((x) => (x.id === p.id ? { ...x, runningAt: Date.now() } : x)) } : d,
        ),
      )
        .then((res) => {
          const { structureKind, rooms, elements, columns, assumptions } = res.reading;
          // a photo of a person, an animal, a poster …: the AI finds no building in it
          if (structureKind === 'other' && !rooms.length && !elements.length && !columns.length)
            throw new Error(`This is not a drawing of a building, so no 3D was made.${assumptions[0] ? ` The AI says: ${assumptions[0]}` : ''}`);
          const { spec, notes } = readingToSpec(res.reading, blankSpec());
          // Google answers for a retired AI with a newer one: say so, or two results look independent when they are not
          const other = p.model && res.model && !res.model.startsWith(p.model);
          const result: Result = {
            id: p.id,
            label: other ? `${p.label} (answered by ${res.model})` : p.label,
            spec,
            assumptions: res.reading.assumptions,
            notes,
            confidence: res.reading.confidence,
            seconds: res.seconds ?? Math.round((Date.now() - p.startedAt) / 1000),
          };
          // saved or started again meanwhile: the late answer does not belong to the new sketch
          setDraft((d) => settle(d, p.id, result));
        })
        .catch((e) => {
          if (abort.signal.aborted) return;
          if (e instanceof AiLimitError) return stopAll(p.label, e.message);
          setDraft((d) => settle(d, p.id));
          if (e instanceof AiStoppedError) return; // said by the AI that stopped it
          setReadErrors((old) => [...old, `${p.label}: ${errorMessages(e).join(' ')}`]);
        })
        .finally(() => following.current.delete(p.id));
    }
    // no longer wanted (the sketch was saved, or started again)
    following.current.forEach((abort, id) => {
      if (!draft.pending.some((p) => p.id === id)) abort.abort();
    });
  }, [draft.pending]);
  useEffect(() => {
    const map = following.current;
    return () => {
      map.forEach((a) => a.abort());
      map.clear();
    };
  }, []);
  /** Stop button: nothing is waited for any more, and the server ends the readings. */
  const stopReading = () => {
    const ids = draft.pending.map((p) => p.id);
    setDraft((d) => ({ ...d, pending: [], fresh: [] }));
    notify('Reading stopped.', 'info');
    void cancelReadings(ids).catch((e) => setReadErrors(errorMessages(e)));
  };
  const reading = draft.pending.length > 0;
  useEffect(() => {
    if (!reading) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [reading]);

  const result = draft.results.find((x) => x.id === draft.active) ?? null;
  // sizes the other AIs read differently, marked in step 3
  const diff = useMemo(() => {
    const others = draft.results.filter((x) => x.id !== result?.id);
    return result && others.length ? compareSpecs(result.spec, others) : null;
  }, [result, draft.results]);
  const drawing = draft.drawings.find((d) => d.id === current) ?? draft.drawings[0] ?? null;

  // names and revision come from step 4, not from the AI
  const target = projects.find((p) => p.id === draft.project.existing);
  const activeModel = target ? register.find((m) => m.key === target.activeModelKey) : undefined;
  const finalSpec = useMemo<BuilderSpec | null>(() => {
    if (!result) return null;
    const pid = target ? target.id : draft.project.id.trim();
    const name = target ? target.name : draft.project.name.trim();
    const modelId = activeModel?.modelId ?? (pid ? `${pid}-3D` : '');
    let revision = activeModel ? nextRevision(activeModel.revision) : 'R01';
    while (register.some((m) => m.projectId === pid && m.modelId === modelId && m.revision === revision && m.status !== 'Failed')) revision = nextRevision(revision);
    return { ...result.spec, projectId: pid, projectName: name, location: target?.location ?? '', modelId, modelName: name, revision, buildingName: result.spec.buildingName || name };
  }, [result, target, activeModel, register, draft.project]);

  const built = useMemo(
    () =>
      finalSpec &&
      buildModel({
        ...finalSpec,
        projectId: finalSpec.projectId || 'NEW',
        projectName: finalSpec.projectName || 'New project',
        modelId: finalSpec.modelId || 'NEW-3D',
        modelName: finalSpec.modelName || 'New project',
        buildingName: finalSpec.buildingName || 'Building',
        drawingRefs: draft.drawings.map((d) => d.name),
      }),
    [finalSpec, draft.drawings],
  );
  const preview = useMemo<ElementRecord[]>(
    () =>
      (built?.document?.elements ?? []).map((e) => ({
        ...e,
        key: e.id,
        projectId: 'preview',
        modelKey: 'preview',
        modelId: 'preview',
        modelRevision: 'R01',
        buildingName: '',
        levelName: e.levelId,
      })),
    [built],
  );
  const colors = useMemo(() => new Map(preview.map((e) => [e.id, TYPE_COLORS[e.type]])), [preview]);
  const ids = useMemo(() => new Set(preview.map((e) => e.id)), [preview]);
  const [pickedEl, setPickedEl] = useState<string | null>(null);
  const el = preview.find((e) => e.id === pickedEl);
  const selection = useMemo(() => new Set(el ? [el.id] : []), [el]);

  const setSpec = (p: Partial<BuilderSpec>) => patch((d) => ({ results: d.results.map((x) => (x.id === d.active ? { ...x, spec: { ...x.spec, ...p } } : x)) }));

  async function onFiles(files: FileList | null) {
    if (!files?.length) return;
    const list = Array.from(files);
    setUploading(true);
    const errs: string[] = [];
    for (const f of list) {
      try {
        const meta = await saveDrawing(draft.draftId, f);
        patch((d) => ({ drawings: [...d.drawings, meta] }));
        setCurrent(meta.id);
      } catch (e) {
        errs.push(...errorMessages(e));
      }
    }
    setUploading(false);
    setUploadErrors(errs);
  }

  async function removeSketch(d: DrawingMeta) {
    try {
      await deleteDrawing(d.id);
      patch((x) => ({ drawings: x.drawings.filter((y) => y.id !== d.id) }));
    } catch (e) {
      setUploadErrors(errorMessages(e));
    }
  }

  async function read() {
    if (starting || reading) return;
    setStarting(true);
    setReadErrors([]);
    setStopped([]);
    setSaved(null);
    // an AI that is out of requests: nothing is started, so the others do not use up theirs either
    const out = ((await loadModels()) ?? models ?? []).filter((m) => picked.includes(m.id) && m.limit);
    if (out.length) {
      setStopped(out.map((m) => `${m.label}: ${m.limit!.message}`));
      setStarting(false);
      return;
    }
    const errs: string[] = [];
    const queued: Pending[] = [];
    const group = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    for (const id of picked) {
      const label = models?.find((m) => m.id === id)?.label ?? id;
      try {
        queued.push({
          id: await startReading(
            draft.drawings.map((d) => d.id),
            draft.hint,
            id,
            group,
          ),
          model: id,
          label,
          startedAt: Date.now(),
        });
      } catch (e) {
        errs.push(`${label}: ${errorMessages(e).join(' ')}`);
      }
    }
    setNow(Date.now());
    if (queued.length) patch(() => ({ pending: queued, fresh: [] }));
    setReadErrors(errs);
    setStarting(false);
  }

  const nameErrors = finalSpec ? headerErrors(finalSpec).filter((e) => /^Project/.test(e)) : [];
  const idTaken = !target && projects.some((p) => p.id.toLowerCase() === draft.project.id.trim().toLowerCase());
  const canSave = !!built?.document && !built.errors.length && !nameErrors.length && !idTaken && (IS_SKETCH_PAGE || role !== 'owner');

  async function save() {
    if (!canSave || !built?.document || !finalSpec || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setSaveErrors([]);
    try {
      const out = await repo.importModel({
        text: JSON.stringify(built.document, null, 2),
        sourceName: `Sketch to 3D — ${draft.drawings.map((d) => d.name).join(', ')}`,
        sourceType: 'Sketch to 3D (read by AI)',
        role,
      });
      if (!out.ok || !out.record) {
        setSaveErrors(out.errors);
        return;
      }
      const record = out.record;
      // the sketches stay with the project they became; the 3D is saved even if this fails
      await reassignDrawings(draft.draftId, record.projectId).catch((e) => notify(`The 3D is saved, but the sketch was not attached to the project: ${errorMessages(e).join(' ')}`, 'error'));
      setSaved(record);
      setDraft(freshDraft());
      notify(record.status === 'Pending Approval' ? `${record.name} ${record.revision} sent to the PMC Reviewer for approval.` : `${record.name} ${record.revision} saved — ${record.elementCount} elements.`);
      if (record.projectId !== projectId) setProjectId(record.projectId);
      else await refresh();
    } catch (e) {
      setSaveErrors(errorMessages(e));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  const usable = models?.filter((m) => m.available) ?? [];
  const spec = result?.spec;
  const kind = spec ? kindOf(spec) : 'building';
  const s = built?.summary;
  const marked = (key: string) => (diff?.rows[key] ? 'differs' : undefined);

  return (
    <div className="page page-wide sketch">
      <PageHeader
        title="Sketch to 3D"
        subtitle={"Upload a photo or PDF of the sketch. The AI reads the sizes and builds the 3D; check it, then " + (IS_SKETCH_PAGE ? 'download it.' : 'save it to a project.')}
        actions={
          (draft.drawings.length > 0 || draft.results.length > 0) && (
            <button
              className="btn"
              disabled={reading || saving || uploading}
              onClick={() => setConfirmClear(true)}
            >
              Start again
            </button>
          )
        }
      />

      {confirmClear && (
        <ConfirmDialog
          title="Start again?"
          danger
          confirmLabel="Delete sketch and 3D"
          message={<p>The uploaded sketch and the 3D made from it are deleted. {IS_SKETCH_PAGE ? 'Download the 3D first if you need it.' : '3D already saved to a project is not changed.'}</p>}
          onCancel={() => setConfirmClear(false)}
          onConfirm={() => {
            for (const d of draft.drawings) void deleteDrawing(d.id).catch(() => {});
            setDraft(freshDraft());
            setSaved(null);
            setReadErrors([]);
            setStopped([]);
            setSaveErrors([]);
            setConfirmClear(false);
          }}
        />
      )}

      {saved && (
        <div className="alert alert-success">
          <strong>
            {saved.name} {saved.revision}: {saved.elementCount} elements {saved.status === 'Pending Approval' ? 'sent for approval' : 'saved'}.
          </strong>
          {saved.status === 'Pending Approval' && <div>The PMC Reviewer approves it in 3D + BOQ Upload; then it is shown in 3D.</div>}
          <div className="card-actions">
            <button className="btn btn-small btn-primary" onClick={() => go(saved.status === 'Pending Approval' ? 'models' : 'workspace')}>
              {saved.status === 'Pending Approval' ? 'Open 3D + BOQ Upload' : 'Open in 3D'}
            </button>
          </div>
        </div>
      )}

      <div className="sketch-top">
        <section className="card">
          <h2 className="card-title">1 · Sketch</h2>
          <p className="small muted">Photo (JPG, PNG, WebP) or PDF, up to 20 MB each. Write the sizes on it: room sizes, heights, column, footing, beam and slab.</p>
          {draft.drawings.length > 0 && (
            <ul className="sketch-files">
              {draft.drawings.map((d) => (
                <li key={d.id}>
                  <button className={`link ${d.id === drawing?.id ? 'on' : ''}`} onClick={() => setCurrent(d.id)}>
                    {d.name}
                  </button>
                  <button className="btn-icon" aria-label={`Remove ${d.name}`} disabled={reading} onClick={() => void removeSketch(d)}>
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <label className={`btn ${draft.drawings.length ? '' : 'btn-primary'} ${uploading || reading ? 'disabled' : ''}`}>
            {uploading ? 'Uploading…' : draft.drawings.length ? 'Add another sheet' : 'Choose sketch'}
            <input
              type="file"
              accept={DRAWING_ACCEPT}
              multiple
              hidden
              disabled={uploading || reading}
              onChange={(e) => {
                void onFiles(e.target.files).finally(() => (e.target.value = ''));
              }}
            />
          </label>
          <ErrorList title="Not uploaded" errors={uploadErrors} />
        </section>

        <section className="card">
          <h2 className="card-title">2 · Read with AI</h2>
          {models === null ? (
            <p className="muted small">Loading…</p>
          ) : usable.length === 0 ? (
            <p className="small">No AI is set up on this server. An administrator enters an API key in PMC Settings.</p>
          ) : (
            <>
              <fieldset className="sketch-models" disabled={reading || starting}>
                <legend className="small muted">Tick two (e.g. Gemini 3.6 Flash and Gemini Helium): the sizes they read differently are marked for you to check</legend>
                {models.map((m) => (
                  <label key={m.id} className={m.available ? '' : 'off'}>
                    <input
                      type="checkbox"
                      checked={picked.includes(m.id)}
                      disabled={!m.available}
                      onChange={(e) => setPicked((x) => (e.target.checked ? [...x, m.id] : x.filter((y) => y !== m.id)))}
                    />
                    <span>
                      <b>{m.label}</b> <span className={m.limit ? 'small sketch-limit' : 'muted small'}>{!m.available ? 'API key not set' : m.limit ? m.limit.message : m.note}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <label className="sketch-hint">
                <span className="small muted">Note for the AI (optional)</span>
                <input value={draft.hint} maxLength={300} disabled={reading} placeholder="e.g. only the boundary wall" onChange={(e) => patch(() => ({ hint: e.target.value }))} />
              </label>
              <button className={`btn ${draft.results.length ? '' : 'btn-primary'}`} disabled={!draft.drawings.length || !picked.length || reading || starting || uploading} onClick={() => void read()}>
                {reading || starting ? 'Reading…' : draft.results.length ? 'Read again' : 'Make 3D'}
              </button>
              {reading && (
                <button className="btn sketch-stop" onClick={stopReading}>
                  Stop
                </button>
              )}
              {(draft.fresh ?? []).map((x) => (
                <p key={x.id} className="small sketch-ready">
                  {x.label}: ready. The 3D is shown when the other AI is ready too.
                </p>
              ))}
              {draft.pending.map((p) => (
                <p key={p.id} className="small sketch-wait" role="status">
                  {p.runningAt ? `${p.label}: reading the sketch, ${Math.max(0, Math.round((now - p.runningAt) / 1000))} s` : `${p.label}: waiting for its turn`}
                </p>
              ))}
            </>
          )}
          {stopped.length > 0 && (
            <div className="alert alert-error" role="alert">
              <strong>Stopped. No 3D was made from this reading.</strong>
              <ul>
                {stopped.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
              Start again after that time, or untick this AI.
            </div>
          )}
          <ErrorList title="Not read" errors={readErrors} />
        </section>
      </div>

      {(drawing || result) && (
        <section className="card sketch-compare">
          {(draft.results.length > 1 || (draft.results.length > 0 && reading)) && (
            <div className="view-tabs" role="group" aria-label="Results">
              {draft.results.map((x) => (
                <button key={x.id} className={`view-tab ${x.id === draft.active ? 'on' : ''}`} aria-pressed={x.id === draft.active} onClick={() => patch(() => ({ active: x.id }))}>
                  {x.label} · {x.seconds} s
                </button>
              ))}
            </div>
          )}
          <div className="sketch-panes">
            <div className="sketch-pane">{drawing ? <DrawingView key={drawing.id} meta={drawing} /> : <EmptyState title="No sketch" />}</div>
            <div className="sketch-pane sketch-3d">
              {preview.length ? (
                <>
                  <ModelViewer elements={preview} colors={colors} visibleIds={ids} selectedIds={selection} showLabels={false} onPick={(id) => setPickedEl(id)} resetSignal={0} frameKey={result?.id} />
                  <span className="pane-tag">
                    {el ? `${el.code} · ${el.type === 'chhajja' ? 'sunshade' : el.type} · ${el.geometry.size.map((v) => Math.round(v * 1000)).join(' × ')} mm` : 'Tap a part to see its size'}
                  </span>
                </>
              ) : (
                <EmptyState title={reading ? 'Reading the sketch' : result ? 'The 3D could not be built' : 'The 3D appears here'}>
                  {reading ? 'It usually takes 1 to 3 minutes. You can leave this page and come back.' : result ? 'See what has to be corrected below.' : 'Choose the sketch, then Make 3D.'}
                </EmptyState>
              )}
            </div>
          </div>
        </section>
      )}

      {result && spec && built && (
        <div className="sketch-bottom">
          <section className="card">
            <h2 className="card-title">3 · Check the sizes</h2>
            <p className={`sketch-conf sketch-conf-${result.confidence}`}>{CONFIDENCE[result.confidence]}</p>
            {diff && (
              <div className={`alert ${diff.count ? 'alert-warn' : 'alert-success'} sketch-diff`} role="status">
                <strong>{diff.count ? `The AIs differ in ${diff.count} place${diff.count > 1 ? 's' : ''}. Look ${diff.count > 1 ? 'them' : 'it'} up on the sketch.` : 'The AIs read the same sizes.'}</strong>
                <div>{diff.count ? 'Sizes are marked in the tables below. If another AI is right, choose its tab above the 3D.' : 'Still compare the main sizes with the sketch.'}</div>
                {diff.notes.length > 0 && (
                  <ul>
                    {diff.notes.map((n, i) => (
                      <li key={i}>{n[0].toUpperCase() + n.slice(1)}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {(result.assumptions.length > 0 || result.notes.length > 0) && (
              <div className="alert alert-warn">
                <strong>Not on the sketch, or not certain. Please confirm:</strong>
                <ul>
                  {[...result.assumptions, ...result.notes].map((a, i) => (
                    <li key={i}>{plain(a)}</li>
                  ))}
                </ul>
              </div>
            )}
            {kind !== 'free' && (
              <table className="table compact sketch-sizes">
                <thead>
                  <tr>
                    <th>Part</th>
                    <th>Size in mm</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className={marked('roofLevel')}>
                    <td>{kind === 'boundary' ? 'Wall top above ground' : 'Roof height above ground'}</td>
                    <td>
                      <N label="Roof height" value={spec.roofLevel} onChange={(roofLevel) => setSpec({ roofLevel })} />
                      <Differs values={diff?.rows.roofLevel} />
                    </td>
                  </tr>
                  <tr className={marked('foundationDepth')}>
                    <td>Foundation depth</td>
                    <td>
                      <N label="Foundation depth" value={spec.foundationDepth} onChange={(foundationDepth) => setSpec({ foundationDepth })} />
                      <Differs values={diff?.rows.foundationDepth} />
                    </td>
                  </tr>
                  {spec.columnTypes.map((c, i) => {
                    const set = (p: object) => setSpec({ columnTypes: spec.columnTypes.map((x, k) => (k === i ? { ...x, ...p } : x)) });
                    return (
                      <tr key={`c${i}`} className={marked(`column:${i}`)}>
                        <td>Column {c.code}</td>
                        <td>
                          <N label={`Column ${c.code} width`} width={70} value={c.w} onChange={(w) => set({ w })} /> × <N label={`Column ${c.code} depth`} width={70} value={c.d} onChange={(d) => set({ d })} />
                          <Differs values={diff?.rows[`column:${i}`]} />
                        </td>
                      </tr>
                    );
                  })}
                  {spec.footingTypes.map((f, i) => {
                    const set = (p: object) => setSpec({ footingTypes: spec.footingTypes.map((x, k) => (k === i ? { ...x, ...p } : x)) });
                    return (
                      <tr key={`f${i}`} className={marked(`footing:${i}`)}>
                        <td>Footing {f.code}</td>
                        <td>
                          <N label={`Footing ${f.code} length`} width={70} value={f.w} onChange={(w) => set({ w })} /> × <N label={`Footing ${f.code} width`} width={70} value={f.d} onChange={(d) => set({ d })} /> ×{' '}
                          <N label={`Footing ${f.code} thickness`} width={70} value={f.t} onChange={(t) => set({ t })} />
                          <Differs values={diff?.rows[`footing:${i}`]} />
                        </td>
                      </tr>
                    );
                  })}
                  {(['plinthBeam', 'roofBeam'] as const)
                    .filter((k) => spec[k].enabled)
                    .map((k) => (
                      <tr key={k} className={marked(k)}>
                        <td>{k === 'plinthBeam' ? 'Plinth beam' : kind === 'boundary' ? 'Top beam' : 'Roof beam'}</td>
                        <td>
                          <N label={`${k} width`} width={70} value={spec[k].w} onChange={(w) => setSpec({ [k]: { ...spec[k], w } })} /> ×{' '}
                          <N label={`${k} depth`} width={70} value={spec[k].h} onChange={(h) => setSpec({ [k]: { ...spec[k], h } })} />
                          <Differs values={diff?.rows[k]} />
                        </td>
                      </tr>
                    ))}
                  {spec.slab.enabled && (
                    <tr className={marked('slab')}>
                      <td>Slab thickness</td>
                      <td>
                        <N label="Slab thickness" value={spec.slab.t} onChange={(t) => setSpec({ slab: { ...spec.slab, t } })} />
                        <Differs values={diff?.rows.slab} />
                      </td>
                    </tr>
                  )}
                  {spec.walls.enabled && (
                    <tr className={marked('walls')}>
                      <td>Wall thickness</td>
                      <td>
                        <N label="Wall thickness" value={spec.walls.t} onChange={(t) => setSpec({ walls: { ...spec.walls, t } })} />
                        <Differs values={diff?.rows.walls} />
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
            {kind === 'rooms' && (
              <table className="table compact sketch-sizes">
                <thead>
                  <tr>
                    <th>Room</th>
                    <th>Size in metres, wall centre to centre</th>
                  </tr>
                </thead>
                <tbody>
                  {[{ name: 'Ground floor', rooms: spec.rooms ?? [] }, ...(spec.upperFloors ?? [])].flatMap((fl, i) =>
                    fl.rooms.map((rm, k) => (
                      <tr key={`${i}-${k}`} className={marked(`room:${i}:${k}`)}>
                        <td>
                          {rm.name}
                          {(spec.upperFloors?.length ?? 0) > 0 && <span className="muted small"> · {fl.name}</span>}
                        </td>
                        <td>
                          {metres(rm.w)} × {metres(rm.d)}
                          <Differs values={diff?.rows[`room:${i}:${k}`]} />
                        </td>
                      </tr>
                    )),
                  )}
                </tbody>
              </table>
            )}
            {kind === 'boundary' && (
              <p className="small">
                {spec.xSpans.length + spec.ySpans.length} spacings between pillars, {metres([...spec.xSpans, ...spec.ySpans].reduce((a, b) => a + b, 0))} m in all.
              </p>
            )}
            {/* below the sizes, so the box being typed in does not move */}
            <ErrorList title="Correct these to build the 3D" errors={built.errors} />
            {built.warnings.length > 0 && (
              <div className="alert alert-warn">
                <strong>Check on the 3D:</strong>
                <ul>
                  {built.warnings.map((a, i) => (
                    <li key={i}>{plain(a)}</li>
                  ))}
                </ul>
              </div>
            )}
            <button
              className="btn"
              onClick={() => {
                if (finalSpec && openSpecInBuilder(finalSpec, draft.draftId)) go('builder');
                else notify('This browser does not allow saving the form.', 'error');
              }}
            >
              {kind === 'rooms' ? 'Change rooms, doors and everything else' : 'Change spacings and everything else'}
            </button>
          </section>

          <section className="card">
            <h2 className="card-title">{IS_SKETCH_PAGE ? '4 · Quantities and download' : '4 · Save to a project'}</h2>
            <div className="sketch-form">
              {!IS_SKETCH_PAGE && (
              <label>
                <span className="small muted">Project</span>
                <select value={draft.project.existing} onChange={(e) => patch((d) => ({ project: { ...d.project, existing: e.target.value } }))}>
                  <option value="">New project</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.id})
                    </option>
                  ))}
                </select>
              </label>
              )}
              {!target && (
                <>
                  <label>
                    <span className="small muted">Project name</span>
                    <input
                      value={draft.project.name}
                      maxLength={120}
                      onChange={(e) =>
                        patch((d) => ({
                          // the ID follows the name until it is changed by hand
                          project: { ...d.project, name: e.target.value, id: d.project.id === projectIdFrom(d.project.name) ? projectIdFrom(e.target.value) : d.project.id },
                        }))
                      }
                    />
                  </label>
                  <label>
                    <span className="small muted">Project ID</span>
                    <input value={draft.project.id} maxLength={60} onChange={(e) => patch((d) => ({ project: { ...d.project, id: e.target.value } }))} />
                  </label>
                </>
              )}
            </div>
            {target && activeModel && (
              <div className="alert alert-warn">
                {target.name} already has a 3D ({activeModel.modelId} {activeModel.revision}). This sketch becomes {finalSpec?.revision} and replaces it
                {role === 'pmc-reviewer' ? '.' : ' once the PMC Reviewer approves it.'}
              </div>
            )}
            {idTaken && <ErrorList title="Project ID is already used" errors={['Choose that project in the list above, or type another ID.']} />}
            {s && (
              <>
                <p className="small">
                  {built.document?.elements.length} parts · concrete {s.concrete} m³ · shuttering {s.shuttering} m²{s.brickwork > 0 ? ` · brickwork ${s.brickwork} m³` : ''} · steel {s.steel} kg
                </p>
                <p className="small muted">Steel is an estimate from standard rates. Take the real weight from the BBS.</p>
                {s.materials && <MaterialTable planned={s.materials} compact />}
              </>
            )}
            <ErrorList title="Not saved" errors={saveErrors} />
            {IS_SKETCH_PAGE ? (
              <p className="small muted">The file holds the 3D and its quantities. To use it in PMC Progress, upload it there in 3D + BOQ Upload.</p>
            ) : (
              role === 'owner' && <p className="small">A PMC Owner can only view. Choose another role above to save.</p>
            )}
            <div className="card-actions">
              {!IS_SKETCH_PAGE && (
              <button className="btn btn-primary" disabled={!canSave || saving} onClick={() => void save()}>
                {saving ? 'Saving…' : role === 'pmc-reviewer' ? 'Save 3D to project' : 'Send 3D for approval'}
              </button>
              )}
              <button
                className={`btn ${IS_SKETCH_PAGE ? 'btn-primary' : ''}`}
                disabled={!canSave}
                onClick={() => built.document && downloadText(`${finalSpec!.modelId}-${finalSpec!.revision}.json`, JSON.stringify(built.document, null, 2) + '\n', 'application/json')}
              >
                {IS_SKETCH_PAGE ? 'Download 3D file' : 'Download JSON'}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
