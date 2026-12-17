/**
 * Adaptador de comunicação com Google Sheets via Google Apps Script (Web App).
 * Substitui o Supabase para persistência de Leads, Visitas e leitura no /admin.
 */

export const SHEETS_URL = import.meta.env.VITE_SHEETS_WEBAPP_URL || '';

export const WHATSAPP_NUMBER = import.meta.env.VITE_WHATSAPP_NUMBER || '5567981558486';

export interface SheetLeadPayload {
  nome: string;
  whatsapp: string;
  email?: string;
  horario?: string;
  observacao?: string;
  id_curso?: string;
  nm_curso?: string;
  id_polo?: string;
  nm_polo?: string;
  vl_primeira?: number | string;
  vl_mensalidade?: number | string;
  contato_preferencia?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  status?: string;
}

export interface SheetVisitPayload {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  referrer?: string;
  full_url?: string;
  user_agent?: string;
}

async function postToSheets<T = any>(payload: Record<string, any>): Promise<T> {
  if (!SHEETS_URL) {
    throw new Error('VITE_SHEETS_WEBAPP_URL não configurada no .env');
  }
  // Content-Type text/plain evita preflight CORS no Google Apps Script
  const res = await fetch(SHEETS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Erro HTTP ${res.status} ao comunicar com Google Sheets`);
  }
  const data = await res.json();
  if (data && data.ok === false) {
    throw new Error(data.error || 'Erro retornado pelo Google Apps Script');
  }
  return data;
}

export async function saveLeadToSheets(data: SheetLeadPayload): Promise<string | null> {
  if (!SHEETS_URL) return null;
  try {
    const res = await postToSheets<{ ok: boolean; id?: string }>({
      action: 'saveLead',
      data,
    });
    return res.id || null;
  } catch (err) {
    console.error('[sheets] Erro ao salvar lead:', err);
    return null;
  }
}

export async function updateLeadPreferenceInSheets(id: string, contato_preferencia: string) {
  if (!SHEETS_URL || !id) return;
  try {
    await postToSheets({
      action: 'updateLeadPreference',
      id,
      contato_preferencia,
    });
  } catch (err) {
    console.error('[sheets] Erro ao atualizar preferência:', err);
  }
}

export async function saveVisitToSheets(data: SheetVisitPayload) {
  if (!SHEETS_URL) return;
  try {
    await postToSheets({
      action: 'saveVisit',
      data,
    });
  } catch (err) {
    console.error('[sheets] Erro ao salvar visita:', err);
  }
}

export async function verifyAdminPassword(password: string): Promise<boolean> {
  const res = await postToSheets<{ ok: boolean }>({
    action: 'verifyAdmin',
    password,
  });
  return !!res.ok;
}

export async function fetchAdminDashboardData(password: string): Promise<{
  leads: any[];
  visits: any[];
}> {
  const res = await postToSheets<{ ok: boolean; leads: any[]; visits: any[] }>({
    action: 'getDashboardData',
    password,
  });
  return {
    leads: res.leads || [],
    visits: res.visits || [],
  };
}

export async function updateLeadInSheets(
  password: string,
  id: string,
  updates: { nm_polo?: string; status?: string }
) {
  await postToSheets({
    action: 'updateLead',
    password,
    id,
    ...updates,
  });
}
