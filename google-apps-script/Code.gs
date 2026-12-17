/**
 * Google Apps Script — Backend em Planilha Google para Landing Page Marcinei (UniCesumar MS)
 *
 * Como publicar:
 * 1. Abra uma Planilha Google (Google Sheets) -> Extensões -> Apps Script.
 * 2. Cole este código em Code.gs e salve.
 * 3. Altere a senha padrão abaixo (ADMIN_PASSWORD) ou configure em Propriedades do Script.
 * 4. Clique em "Implantar" -> "Nova implantação" -> Tipo: "App da Web".
 *    - Executar como: "Eu"
 *    - Quem tem acesso: "Qualquer pessoa"
 * 5. Copie a URL gerada e coloque em VITE_SHEETS_WEBAPP_URL no projeto.
 */

const ADMIN_PASSWORD =
  PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD') || 'marcinei2026';

const LEADS_HEADERS = [
  'id',
  'created_at',
  'nome',
  'whatsapp',
  'email',
  'horario',
  'observacao',
  'id_curso',
  'nm_curso',
  'id_polo',
  'nm_polo',
  'vl_primeira',
  'vl_mensalidade',
  'contato_preferencia',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'status'
];

const VISITS_HEADERS = [
  'id',
  'created_at',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'referrer',
  'full_url',
  'user_agent'
];

function getOrCreateSheet(name, headers) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.appendRow(headers);
    sheet.setFrozenRows(1);
  } else if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function sheetToObjects(sheet, headers) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  const values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  return values.map((row) => {
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = row[idx];
    });
    return obj;
  });
}

function findRowById(sheet, id) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return -1;
  const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === String(id)) {
      return i + 2;
    }
  }
  return -1;
}

function findRowByPhoneOrEmail(sheet, whatsapp, email) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return -1;
  const cleanPhone = String(whatsapp || '').replace(/\D/g, '');
  const cleanEmail = String(email || '').trim().toLowerCase();
  const rows = sheet.getRange(2, 1, lastRow - 1, 5).getValues(); // id, created_at, nome, whatsapp, email

  for (let i = rows.length - 1; i >= 0; i--) {
    const rowPhone = String(rows[i][3] || '').replace(/\D/g, '');
    const rowEmail = String(rows[i][4] || '').trim().toLowerCase();
    if (cleanPhone && rowPhone && rowPhone === cleanPhone) return i + 2;
    if (cleanEmail && rowEmail && rowEmail === cleanEmail) return i + 2;
  }
  return -1;
}

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || 'ping';
    if (action === 'ping') {
      return jsonOut({ ok: true, service: 'leadspage_marcinei_sheets' });
    }
    return jsonOut({ ok: false, error: 'Use POST para operações autenticadas.' });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.tryLock(10000);
  try {
    const body = e && e.postData && e.postData.contents ? JSON.parse(e.postData.contents) : {};
    const action = body.action || '';

    // -------- AÇÕES PÚBLICAS (Landing Page) --------
    if (action === 'saveLead') {
      const sheet = getOrCreateSheet('Leads', LEADS_HEADERS);
      const data = body.data || {};
      const existingRow = findRowByPhoneOrEmail(sheet, data.whatsapp, data.email);
      const now = new Date().toISOString();

      if (existingRow > 0) {
        const existingId = sheet.getRange(existingRow, 1).getValue();
        sheet.getRange(existingRow, 3).setValue(data.nome || '');
        sheet.getRange(existingRow, 4).setValue(data.whatsapp || '');
        if (data.email) sheet.getRange(existingRow, 5).setValue(data.email);
        if (data.id_curso) sheet.getRange(existingRow, 8).setValue(data.id_curso);
        if (data.nm_curso) sheet.getRange(existingRow, 9).setValue(data.nm_curso);
        if (data.id_polo) sheet.getRange(existingRow, 10).setValue(data.id_polo);
        if (data.nm_polo) sheet.getRange(existingRow, 11).setValue(data.nm_polo);
        if (data.vl_primeira !== undefined) sheet.getRange(existingRow, 12).setValue(data.vl_primeira);
        if (data.vl_mensalidade !== undefined) sheet.getRange(existingRow, 13).setValue(data.vl_mensalidade);
        if (data.contato_preferencia) sheet.getRange(existingRow, 14).setValue(data.contato_preferencia);
        return jsonOut({ ok: true, id: String(existingId), updated: true });
      }

      const id = Utilities.getUuid();
      sheet.appendRow([
        id,
        now,
        data.nome || '',
        data.whatsapp || '',
        data.email || '',
        data.horario || '',
        data.observacao || '',
        data.id_curso || '',
        data.nm_curso || '',
        data.id_polo || '',
        data.nm_polo || '',
        data.vl_primeira || 0,
        data.vl_mensalidade || 0,
        data.contato_preferencia || '',
        data.utm_source || '',
        data.utm_medium || '',
        data.utm_campaign || '',
        data.utm_content || '',
        data.status || 'novo'
      ]);
      return jsonOut({ ok: true, id: id, updated: false });
    }

    if (action === 'updateLeadPreference') {
      const sheet = getOrCreateSheet('Leads', LEADS_HEADERS);
      const row = findRowById(sheet, body.id);
      if (row > 0 && body.contato_preferencia) {
        sheet.getRange(row, 14).setValue(body.contato_preferencia);
      }
      return jsonOut({ ok: true });
    }

    if (action === 'saveVisit') {
      const sheet = getOrCreateSheet('Visitas', VISITS_HEADERS);
      const data = body.data || {};
      const id = Utilities.getUuid();
      sheet.appendRow([
        id,
        new Date().toISOString(),
        data.utm_source || '',
        data.utm_medium || '',
        data.utm_campaign || '',
        data.utm_content || '',
        data.utm_term || '',
        data.referrer || '',
        data.full_url || '',
        data.user_agent || ''
      ]);
      return jsonOut({ ok: true, id: id });
    }

    // -------- AÇÕES PROTEGIDAS (Painel Admin) --------
    if (String(body.password || '') !== String(ADMIN_PASSWORD)) {
      return jsonOut({ ok: false, error: 'Senha inválida' });
    }

    if (action === 'verifyAdmin') {
      return jsonOut({ ok: true });
    }

    if (action === 'getDashboardData') {
      const leadsSheet = getOrCreateSheet('Leads', LEADS_HEADERS);
      const visitsSheet = getOrCreateSheet('Visitas', VISITS_HEADERS);
      const leads = sheetToObjects(leadsSheet, LEADS_HEADERS).reverse();
      const visits = sheetToObjects(visitsSheet, VISITS_HEADERS).reverse();
      return jsonOut({ ok: true, leads: leads, visits: visits });
    }

    if (action === 'updateLead') {
      const leadsSheet = getOrCreateSheet('Leads', LEADS_HEADERS);
      const row = findRowById(leadsSheet, body.id);
      if (row < 0) return jsonOut({ ok: false, error: 'Lead não encontrado' });
      if (body.nm_polo !== undefined) leadsSheet.getRange(row, 11).setValue(body.nm_polo);
      if (body.status !== undefined) leadsSheet.getRange(row, 19).setValue(body.status);
      return jsonOut({ ok: true });
    }

    return jsonOut({ ok: false, error: 'Ação desconhecida: ' + action });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
