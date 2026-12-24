import { cleanConcreteSettings, type ConcreteSettings } from '../domain/concrete';
import type { ReviewDecision } from '../domain/workflow';
import type { ElementRecord, ModelRecord, ProgressEntry, Project, Role } from '../domain/types';
import { elementsFromModel } from './elements';
import type { SentLine } from '../domain/materialVariation';
import type { PlanningData } from '../domain/planning';
import { call, callMethod } from './frappeApi';
import {
  RepositoryError,
  type ImportModelInput,
  type ErpItem,
  type ErpProject,
  type MaterialRequestInput,
  type MaterialRequestSummary,
  type ItemMap,
  type VariationSettings,
  type ImportModelOutcome,
  type PmcRepository,
  type SaveBatchInput,
  type SaveEntryInput,
} from './repository';

const M = 'api.';

/** The server sends null where the local repository leaves a field out; the UI treats both the same. */
const clean = <T>(e: T): T => {
  const o = e as Record<string, unknown>;
  for (const k of Object.keys(o)) if (o[k] === null) delete o[k];
  return e;
};

/**
 * PmcRepository backed by the pmc_3d_progress Frappe app (pmc_3d_progress/api.py). Same interface and
 * shapes as LocalRepository, so the UI is unchanged; every rule is checked again on the server.
 */
export class FrappeRepository implements PmcRepository {
  listProjects() {
    return call<Project[]>(`${M}list_projects`, {}, 'GET');
  }

  getProject(projectId: string) {
    return call<Project | null>(`${M}get_project`, { project_id: projectId }, 'GET');
  }

  async listModels(projectId?: string) {
    return (await call<ModelRecord[]>(`${M}list_models`, projectId ? { project_id: projectId } : {}, 'GET')).map(clean);
  }

  async getProjectModel(projectId: string) {
    const m = await call<ModelRecord | null>(`${M}get_project_model`, { project_id: projectId }, 'GET');
    return m ? clean(m) : null;
  }

  async listElements(projectId: string): Promise<ElementRecord[]> {
    const model = await this.getProjectModel(projectId);
    return model ? elementsFromModel(model) : [];
  }

  importModel(input: ImportModelInput) {
    return call<ImportModelOutcome>(`${M}import_model`, {
      text: input.text,
      source_name: input.sourceName,
      source_type: input.sourceType,
      target_project_id: input.targetProjectId ?? null,
      role: input.role ?? null,
    });
  }

  async reviewModel(modelKey: string, decision: 'approve' | 'return', remarks: string, role: Role) {
    await call(`${M}review_model`, { model_key: modelKey, decision, remarks, role });
  }

  async setActiveModel(modelKey: string) {
    await call(`${M}set_active_model`, { model_key: modelKey });
  }

  async listProgressEntries(projectId: string, opts?: { modelKey?: string }) {
    return (await call<ProgressEntry[]>(`${M}list_progress_entries`, { project_id: projectId, model_key: opts?.modelKey }, 'GET')).map(clean);
  }

  async listAllProgressEntries() {
    return (await call<ProgressEntry[]>(`${M}list_all_progress_entries`, {}, 'GET')).map(clean);
  }

  async saveProgressEntry(input: SaveEntryInput, role: Role) {
    return clean(await call<ProgressEntry>(`${M}save_progress_entry`, { input, role }));
  }

  async saveBatchEntries(input: SaveBatchInput, role: Role) {
    return (await call<ProgressEntry[]>(`${M}save_batch_entries`, { input, role })).map(clean);
  }

  async submitProgressEntry(entryId: string, role: Role) {
    return clean(await call<ProgressEntry>(`${M}submit_progress_entry`, { entry_id: entryId, role }));
  }

  async reviewProgressEntry(entryId: string, decision: ReviewDecision, remarks: string, role: Role) {
    return clean(await call<ProgressEntry>(`${M}review_progress_entry`, { entry_id: entryId, decision, remarks, role }));
  }

  async deleteDraftEntry(entryId: string, role: Role) {
    await call(`${M}delete_draft_entry`, { entry_id: entryId, role });
  }

  async resetDemoData(): Promise<void> {
    // Shared server data is never wiped from the page; administrators delete records in Frappe Desk.
    throw new RepositoryError('forbidden', 'Clearing all data is not available on the server.');
  }

  // ERPNext data is read with Frappe's standard list API, so the user's own ERP permissions apply.
  async listErpProjects(): Promise<ErpProject[]> {
    const rows = await callMethod<{ name: string; project_name: string }[]>(
      'frappe.client.get_list',
      { doctype: 'Project', fields: ['name', 'project_name'], order_by: 'modified desc', limit_page_length: 500 },
      'GET',
    );
    return rows.map((p) => ({ id: p.name, name: p.project_name || p.name }));
  }

  async listMaterialSent(erpProjectId: string, fromDate?: string, toDate?: string): Promise<SentLine[]> {
    const dates = (dt: string) => [
      ...(fromDate ? [[dt, 'posting_date', '>=', fromDate]] : []),
      ...(toDate ? [[dt, 'posting_date', '<=', toDate]] : []),
    ];
    // the project may be on the document or on its item line
    const lines = (doctype: string, child: string, qtyField: string, extra: unknown[][]) =>
      callMethod<{ name: string; posting_date: string; item_code: string; item_name: string; qty: number; uom: string }[]>(
        'frappe.client.get_list',
        {
          doctype,
          fields: ['name', 'posting_date', ...['item_code', 'item_name', `${qtyField} as qty`, 'stock_uom as uom'].map((f) => '`tab' + child + '`.' + f)],
          filters: [[doctype, 'docstatus', '=', 1], ...extra, ...dates(doctype)],
          or_filters: [
            [doctype, 'project', '=', erpProjectId],
            [child, 'project', '=', erpProjectId],
          ],
          limit_page_length: 0,
        },
        'GET',
      );
    const [issues, receipts] = await Promise.all([
      lines('Stock Entry', 'Stock Entry Detail', 'transfer_qty', [['Stock Entry', 'purpose', 'in', ['Material Issue', 'Material Transfer']]]),
      lines('Purchase Receipt', 'Purchase Receipt Item', 'stock_qty', []),
    ]);
    return [...issues, ...receipts].map((l) => ({
      voucher: l.name,
      date: l.posting_date,
      itemCode: l.item_code,
      itemName: l.item_name || l.item_code,
      qty: Number(l.qty) || 0,
      uom: l.uom || '',
    }));
  }

  async listErpItems(): Promise<ErpItem[]> {
    const rows = await callMethod<{ name: string; item_name: string; stock_uom: string }[]>(
      'frappe.client.get_list',
      { doctype: 'Item', fields: ['name', 'item_name', 'stock_uom'], filters: [['Item', 'disabled', '=', 0]], order_by: 'item_name asc', limit_page_length: 5000 },
      'GET',
    );
    return rows.map((i) => ({ code: i.name, name: i.item_name || i.name, uom: i.stock_uom }));
  }

  async listErpCompanies(): Promise<string[]> {
    const rows = await callMethod<{ name: string }[]>('frappe.client.get_list', { doctype: 'Company', fields: ['name'], limit_page_length: 500 }, 'GET');
    return rows.map((c) => c.name);
  }

  async listErpWarehouses(company: string): Promise<string[]> {
    const rows = await callMethod<{ name: string }[]>(
      'frappe.client.get_list',
      { doctype: 'Warehouse', fields: ['name'], filters: [['Warehouse', 'company', '=', company], ['Warehouse', 'is_group', '=', 0], ['Warehouse', 'disabled', '=', 0]], limit_page_length: 1000 },
      'GET',
    );
    return rows.map((w) => w.name);
  }

  async createMaterialRequest(input: MaterialRequestInput) {
    const doc = await callMethod<{ name: string; workflow_state?: string; status?: string }>('frappe.client.insert', {
      doc: {
        doctype: 'Material Request',
        material_request_type: 'Purchase',
        company: input.company,
        transaction_date: new Date().toISOString().slice(0, 10),
        schedule_date: input.requiredBy,
        ...(input.warehouse ? { set_warehouse: input.warehouse } : {}),
        items: input.lines.map((l) => ({
          item_code: l.itemCode,
          qty: l.qty,
          uom: l.uom,
          stock_uom: l.uom,
          conversion_factor: 1,
          schedule_date: input.requiredBy,
          ...(input.warehouse ? { warehouse: input.warehouse } : {}),
          ...(input.project ? { project: input.project } : {}),
        })),
      },
    });
    return { name: doc.name, state: doc.workflow_state || doc.status || 'Draft' };
  }

  async submitMaterialRequest(name: string) {
    type MrDoc = { name: string; docstatus: number; workflow_state?: string; status?: string };
    const doc = await callMethod<MrDoc>('frappe.client.get', { doctype: 'Material Request', name }, 'GET');
    // with an approval workflow the request moves on by the workflow's first forward action (not Reject)
    const actions = await callMethod<{ action: string }[]>('frappe.model.workflow.get_transitions', { doc });
    const forward = actions.find((t) => !/reject|cancel/i.test(t.action));
    const out = forward
      ? await callMethod<MrDoc>('frappe.model.workflow.apply_workflow', { doc, action: forward.action })
      : await callMethod<MrDoc>('frappe.client.submit', { doc });
    return { name: out.name, state: out.workflow_state || out.status || 'Submitted' };
  }

  async listMaterialRequests(erpProject: string): Promise<MaterialRequestSummary[]> {
    // the project is on the item lines: find the lines, then their requests
    const lines = await callMethod<{ parent: string; item_name: string; item_code: string; qty: number; uom: string }[]>(
      'frappe.client.get_list',
      {
        doctype: 'Material Request Item',
        parent: 'Material Request',
        fields: ['parent', 'item_name', 'item_code', 'qty', 'uom'],
        filters: [['Material Request Item', 'project', '=', erpProject]],
        limit_page_length: 1000,
      },
      'GET',
    );
    const names = [...new Set(lines.map((l) => l.parent))];
    if (!names.length) return [];
    const docs = await callMethod<{ name: string; transaction_date: string; workflow_state?: string; status?: string; docstatus: number }[]>(
      'frappe.client.get_list',
      {
        doctype: 'Material Request',
        fields: ['name', 'transaction_date', 'workflow_state', 'status', 'docstatus'],
        filters: [['Material Request', 'name', 'in', names]],
        order_by: 'creation desc',
        limit_page_length: 50,
      },
      'GET',
    );
    return docs.map((d) => ({
      name: d.name,
      date: d.transaction_date,
      state: d.docstatus === 2 ? 'Cancelled' : d.workflow_state || d.status || (d.docstatus ? 'Submitted' : 'Draft'),
      items: lines.filter((l) => l.parent === d.name).map((l) => ({ name: l.item_name || l.item_code, qty: Number(l.qty) || 0, uom: l.uom })),
    }));
  }

  getVariationSettings(projectId: string) {
    return call<VariationSettings>(`${M}get_variation_settings`, { project_id: projectId }, 'GET');
  }

  ensureErpProject(projectId: string) {
    // beta: the linked ERPNext project must belong to the Material Request company, else it is re-linked
    return call<{ erpProject: string; erpProjectName: string }>('beta_api.ensure_erp_project', { project_id: projectId });
  }

  async getConcreteSettings(projectId: string) {
    return cleanConcreteSettings(await call<unknown>('beta_api.get_concrete_settings', { project_id: projectId }, 'GET'));
  }

  async saveConcreteSettings(projectId: string, settings: ConcreteSettings, role: Role) {
    return cleanConcreteSettings(
      await call<unknown>('beta_api.save_concrete_settings', { project_id: projectId, mode: settings.mode, grade_by_type: JSON.stringify(settings.gradeByType), role }),
    );
  }

  // planning lives in pmc_3d_progress/beta_api.py (reports-mobile branch)
  getPlanning(projectId: string) {
    return call<PlanningData>('beta_api.get_planning', { project_id: projectId }, 'GET');
  }
  addPlans(projectId: string, input: { date: string; to?: string; activityCode: string; elementIds: string[]; note?: string }, role: Role) {
    return call<PlanningData & { added: number; skipped: number }>('beta_api.add_plans', {
      project_id: projectId,
      date: input.date,
      to_date: input.to ?? input.date,
      activity_code: input.activityCode,
      element_ids: JSON.stringify(input.elementIds),
      note: input.note ?? '',
      role,
    });
  }
  deletePlans(projectId: string, planIds: string[], role: Role) {
    return call<PlanningData>('beta_api.delete_plans', { project_id: projectId, plan_ids: JSON.stringify(planIds), role });
  }
  changePlanDates(projectId: string, planIds: string[], date: string, to: string, role: Role) {
    return call<PlanningData>('beta_api.change_plan_dates', { project_id: projectId, plan_ids: JSON.stringify(planIds), date, to_date: to, role });
  }
  submitPlans(projectId: string, planIds: string[], role: Role) {
    return call<PlanningData>('beta_api.submit_plans', { project_id: projectId, plan_ids: JSON.stringify(planIds), role });
  }
  setNoWork(projectId: string, planIds: string[], reason: string, role: Role) {
    return call<PlanningData>('beta_api.set_no_work', { project_id: projectId, plan_ids: JSON.stringify(planIds), reason, role });
  }
  markStarted(projectId: string, elementIds: string[], activityCode: string, date: string, role: Role) {
    return call<PlanningData>('beta_api.mark_started', { project_id: projectId, element_ids: JSON.stringify(elementIds), activity_code: activityCode, date, role });
  }
  clearStarted(projectId: string, elementIds: string[], activityCode: string, role: Role) {
    return call<PlanningData>('beta_api.clear_started', { project_id: projectId, element_ids: JSON.stringify(elementIds), activity_code: activityCode, role });
  }

  saveVariationSettings(projectId: string, change: { erpProject?: string; itemMap?: ItemMap }) {
    return call<VariationSettings>(`${M}save_variation_settings`, {
      project_id: projectId,
      ...(change.erpProject !== undefined ? { erp_project: change.erpProject } : {}),
      ...(change.itemMap !== undefined ? { item_map: JSON.stringify(change.itemMap) } : {}),
    });
  }
}

export interface SessionInfo {
  user: string;
  fullName: string;
  roles: Role[];
  aiConfigured: boolean;
  /** The Sketch to 3D page is switched on for this site (on trial). */
  sketchTo3d?: boolean;
  /** ERPNext installed on the site; absent on older servers (then taken as installed). */
  erp?: boolean;
}

export const getSession = () => call<SessionInfo>(`${M}get_session`, {}, 'GET');
