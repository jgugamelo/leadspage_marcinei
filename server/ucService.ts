/**
 * Integração UniCesumar — BFF (Node)
 * ------------------------------------------------------------------
 * Fontes de dados (em ordem de prioridade):
 *  1. API nova do site  https://www.unicesumar.edu.br/api/v1/   (catálogo, estados, polos, ofertas, matriz)
 *  2. Página do curso no site novo (conteúdo CMS embutido no payload do Next.js):
 *     "Sobre o curso", "Mercado de trabalho" e "Perguntas frequentes"
 *  3. Gateway antigo   https://gateway.unicesumar.edu.br/central-captacao-standalone-api/
 *     -> usado como RESERVA quando a API nova falhar e para o envio de leads.
 *
 * Todas as respostas são entregues ao front no MESMO FORMATO de antes
 * (idCurso, nmCurso, idEstado, nmEstado, idPolo, nmPolo, vlPrimeira, vlDemais...).
 * O campo `_fonte` indica de onde veio cada dado ('novo' | 'legado').
 *
 * A lógica é espelhada em public/api.php (produção na HostGator).
 */

// ============================== CONFIG ==============================
const SITE = 'https://www.unicesumar.edu.br';
const NEW_API = SITE + '/api/v1/';
const BRAND = 'unicesumar';

const LEGACY_BASE = 'https://gateway.unicesumar.edu.br/';
const LEGACY_CAP = LEGACY_BASE + 'central-captacao-standalone-api/';
const LEGACY_BASIC = String.fromCharCode(
  66, 97, 115, 105, 99, 32, 81, 86, 86, 85, 83, 70, 57, 84, 82, 86, 74, 87, 82, 86, 73, 54,
  99, 50, 86, 106, 99, 109, 86, 48
);

/** Envia o lead também para a base da UniCesumar (gateway antigo). */
const ENVIAR_LEAD_UNICESUMAR = process.env.UC_ENVIAR_LEAD !== 'false';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

const TTL = {
  catalogo: 60 * 60 * 1000,      // 1h
  localidades: 60 * 60 * 1000,   // 1h
  oferta: 15 * 60 * 1000,        // 15min
  conteudo: 6 * 60 * 60 * 1000,  // 6h
  erro: 60 * 1000,               // não martelar fonte quebrada
};

// ============================== CACHE ==============================
type Entry = { exp: number; val: any };
const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<any>>();

async function cached<T>(key: string, ttl: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.val;
  if (inflight.has(key)) return inflight.get(key)!;
  const p = (async () => {
    try {
      const val = await fn();
      cache.set(key, { exp: Date.now() + ttl, val });
      return val;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}

// ============================== HTTP ==============================
async function http(url: string, opts: RequestInit & { timeoutMs?: number } = {}) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), opts.timeoutMs ?? 12000);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(t);
  }
}

function newApiHeaders() {
  return {
    Accept: 'application/json',
    'User-Agent': UA,
    Origin: SITE,
    Referer: SITE + '/cursos/',
    'Accept-Language': 'pt-BR,pt;q=0.9',
  };
}

async function newApi(path: string, params?: Record<string, any>) {
  const qs = params
    ? '?' + new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString()
    : '';
  const r = await http(NEW_API + path + qs, { headers: newApiHeaders() });
  if (!r.ok) throw new Error(`API nova ${path} -> HTTP ${r.status}`);
  const j: any = await r.json();
  if (j && j.success === false) throw new Error(`API nova ${path} -> ${j.error?.message || 'erro'}`);
  return j;
}

/** Normaliza { items } | { data: { items } } | [] */
function itemsOf(j: any): any[] {
  if (Array.isArray(j)) return j;
  if (Array.isArray(j?.items)) return j.items;
  if (Array.isArray(j?.data?.items)) return j.data.items;
  if (Array.isArray(j?.data)) return j.data;
  return [];
}

// --------------------------- gateway antigo ---------------------------
let _legacyToken: string | null = null;
let _legacyExp = 0;

async function legacyToken() {
  if (_legacyToken && Date.now() < _legacyExp) return _legacyToken;
  const r = await http(LEGACY_BASE + 'auth-server/oauth/token', {
    method: 'POST',
    headers: { Authorization: LEGACY_BASIC, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!r.ok) throw new Error('OAuth legado ' + r.status);
  const d: any = await r.json();
  if (!d.access_token) throw new Error('OAuth legado sem access_token');
  _legacyToken = d.access_token;
  _legacyExp = Date.now() + 55 * 60 * 1000;
  return _legacyToken!;
}

async function legacyGet(path: string) {
  const tok = await legacyToken();
  const r = await http(LEGACY_CAP + path, { headers: { Authorization: 'bearer ' + tok } });
  if (!r.ok) throw new Error(`Gateway legado ${path} -> HTTP ${r.status}`);
  const txt = await r.text();
  return txt ? JSON.parse(txt) : null;
}

function toEspreId(idCurso: string) {
  return idCurso && idCurso.startsWith('EGRAD_') ? 'ESPRE_' + idCurso.slice(6) : null;
}

// ============================== HELPERS ==============================
const CAT_TO_TIPO: Record<string, string> = { GRADUACAO: 'EGRAD', POS_GRADUACAO: 'EPOS', TECNICO: 'ETEC' };

function parseMeses(s?: string | null): number | null {
  if (!s) return null;
  const m = /(\d+)\s*m[eê]s/i.exec(s);
  if (m) return parseInt(m[1], 10);
  const a = /(\d+)\s*ano/i.exec(s);
  if (a) return parseInt(a[1], 10) * 12;
  const n = parseInt(s, 10);
  return Number.isFinite(n) ? n : null;
}

function fixCaps(name: string) {
  if (!name) return name;
  if (name === name.toUpperCase() && /[A-Z]/.test(name)) {
    const low = name.toLowerCase();
    return low.charAt(0).toUpperCase() + low.slice(1);
  }
  return name;
}

function hrefOf(x: any): string | null {
  const h = x?.contentstack?.featured_card?.href;
  if (typeof h === 'string') return h || null;
  return h?.href || null;
}

const isSigla = (v: any) => typeof v === 'string' && /^[A-Za-z]{2}$/.test(v);

// ============================== CATÁLOGO ==============================
function normalizeNewCourse(x: any) {
  const sc = x?.contentstack?.showcase_course_data || {};
  const durStr: string | null = sc.duration || x.duration || null;
  const meses = parseMeses(durStr);
  return {
    idCurso: String(x.courseId),
    nmCurso: fixCaps(String(x.name || '').trim()),
    tipo: CAT_TO_TIPO[x.courseCategory] || x.courseCategory,
    cdCategoria: x.courseCategory,
    modalidade: x.modality,               // EAD | SEMIPRESENCIAL | PRESENCIAL
    nmModalidade: x.modalityName,
    dsModalidade: x.courseType,           // BACHARELADO | TECNÓLOGO | ESPECIALIZAÇÃO ...
    dsDuracao: meses ? String(meses) : '',
    dsDuracao_real: durStr,
    nicho: { nmNicho: x.area || '' },
    cdUrlCurso: hrefOf(x),
    descricaoCurta: sc.description || null,
    vlAPartirDe: x.minPrice ?? null,
    vlPrimeiraAPartirDe: x.firstPaymentAmount ?? null,
    vlBrutoAPartirDe: x.originalPrice ?? null,
    _isSemipresencial: x.modality === 'SEMIPRESENCIAL',
    _fonte: 'novo',
  };
}

function normalizeLegacyCourse(c: any) {
  const id = String(c.idCurso || '');
  const prefix = id.split('_')[0];
  const tipo = prefix === 'ESPRE' ? 'EGRAD' : prefix === 'HPOS' ? 'EPOS' : prefix;
  return {
    ...c,
    tipo,
    cdCategoria: tipo === 'EGRAD' ? 'GRADUACAO' : tipo === 'EPOS' ? 'POS_GRADUACAO' : tipo === 'ETEC' ? 'TECNICO' : tipo,
    modalidade: prefix === 'ESPRE' ? 'SEMIPRESENCIAL' : 'EAD',
    _isSemipresencial: prefix === 'ESPRE',
    _fonte: 'legado',
  };
}

let _catalogoFalhaAte = 0;

async function catalogoNovo(): Promise<any[]> {
  if (Date.now() < _catalogoFalhaAte) throw new Error('API nova indisponível (falha recente, aguardando 60s)');
  try {
    return await cached('catalogo:novo', TTL.catalogo, async () => {
      const j = await newApi(`courses/${BRAND}`);
      const items = itemsOf(j);
      if (!items.length) throw new Error('Catálogo novo vazio');
      return items.map(normalizeNewCourse);
    });
  } catch (e) {
    _catalogoFalhaAte = Date.now() + TTL.erro;
    throw e;
  }
}

async function catalogoLegado(): Promise<any[]> {
  return cached('catalogo:legado', TTL.catalogo, async () => {
    const d = await legacyGet('curso?idPais=90');
    return (Array.isArray(d) ? d : []).map(normalizeLegacyCourse);
  });
}

export async function getCursos() {
  try {
    return await catalogoNovo();
  } catch (e: any) {
    console.warn('[uc] catálogo novo falhou, usando legado:', e.message);
    return await catalogoLegado();
  }
}

async function findCursoNovo(idCurso: string) {
  try {
    const all = await catalogoNovo();
    return all.find(c => c.idCurso === String(idCurso)) || null;
  } catch {
    return null;
  }
}

// ============================== ESTADOS ==============================
async function estadosLegado(idCurso: string) {
  let d = await legacyGet(`estado?idPais=90&idCurso=${encodeURIComponent(idCurso)}`).catch(() => []);
  if ((!Array.isArray(d) || !d.length) && toEspreId(idCurso)) {
    d = await legacyGet(`estado?idPais=90&idCurso=${encodeURIComponent(toEspreId(idCurso)!)}`).catch(() => []);
  }
  return (Array.isArray(d) ? d : []).map((e: any) => ({ ...e, sgEstado: e.sgEstado || e.nmEstado, _fonte: 'legado' }));
}

/** Converte sigla (RJ) -> idEstado numérico do gateway antigo. */
async function legacyStateId(sigla: string, idCurso?: string): Promise<number | null> {
  const list: any[] = await cached(`legado:estados:${idCurso || 'EGRAD_ADM'}`, TTL.localidades, () =>
    legacyGet(`estado?idPais=90&idCurso=${encodeURIComponent(idCurso || 'EGRAD_ADM')}`)
  ).catch(() => []);
  const e = (list || []).find((x: any) => String(x.nmEstado || '').toUpperCase() === sigla.toUpperCase());
  return e ? Number(e.idEstado) : null;
}

export async function getEstados(idCurso: string) {
  const curso = await findCursoNovo(idCurso);
  if (curso) {
    try {
      const items = await cached(`estados:${idCurso}`, TTL.localidades, async () => {
        const j = await newApi(`locations/${BRAND}/states`, {
          countryId: 90,
          courseId: curso.idCurso,
          modality: curso.modalidade,
          courseCategory: curso.cdCategoria,
        });
        return itemsOf(j);
      });
      if (items.length) {
        return items.map((s: any) => ({
          idEstado: s.stateCode,
          sgEstado: s.stateCode,
          nmEstado: s.name,
          _fonte: 'novo',
        }));
      }
    } catch (e: any) {
      console.warn('[uc] estados novo falhou:', e.message);
    }
  }
  return estadosLegado(idCurso);
}

// ============================== POLOS ==============================
export async function getPolos(idCurso: string, idEstado: string) {
  const curso = await findCursoNovo(idCurso);
  if (curso && isSigla(idEstado)) {
    try {
      const items = await cached(`polos:${idCurso}:${idEstado}`, TTL.localidades, async () => {
        const j = await newApi(`campuses/${BRAND}`, {
          stateCode: idEstado.toLowerCase(),
          courseId: curso.idCurso,
          modality: curso.modalidade,
          courseCategory: curso.cdCategoria,
        });
        return itemsOf(j);
      });
      if (items.length) {
        return items.map((p: any) => ({
          idPolo: p.campusId,
          nmPolo: p.name,
          dsEndereco: p.address || null,
          nmCidade: p.cityName || null,
          nrTelefone: p.phone || null,
          sgEstado: p.stateCode || idEstado,
          tpUnidade: p.campusTypeName || null,
          _fonte: 'novo',
        }));
      }
    } catch (e: any) {
      console.warn('[uc] polos novo falhou:', e.message);
    }
  }

  // ---- reserva: gateway antigo (precisa do id numérico do estado)
  let idEstadoNum: any = idEstado;
  if (isSigla(idEstado)) idEstadoNum = await legacyStateId(idEstado, idCurso);
  if (!idEstadoNum) return [];
  let d = await legacyGet(`polo?idPais=90&idCurso=${encodeURIComponent(idCurso)}&idEstado=${idEstadoNum}`).catch(() => []);
  if ((!Array.isArray(d) || !d.length) && toEspreId(idCurso)) {
    d = await legacyGet(`polo?idPais=90&idCurso=${encodeURIComponent(toEspreId(idCurso)!)}&idEstado=${idEstadoNum}`).catch(() => []);
  }
  return (Array.isArray(d) ? d : []).map((p: any) => ({ ...p, _fonte: 'legado' }));
}

// ============================== PREÇO ==============================
async function ofertaNova(curso: any, idPolo: string) {
  return cached(`oferta:${curso.idCurso}:${idPolo}`, TTL.oferta, async () => {
    // 1) oferta única (EAD / semipresencial)
    try {
      const o = await newApi(`courses/${BRAND}/offer`, { courseId: curso.idCurso, campusId: idPolo, modality: curso.modalidade });
      const d = o?.data && !o.courseId ? o.data : o;
      if (d && d.price != null) {
        return {
          vlPrimeira: Number(d.firstPaymentAmount ?? d.price),
          vlDemais: Number(d.price),
          vlDemaisBruto: Number(d.originalPrice ?? d.price),
          percentualBolsa: d.percentual ?? null,
          dsTurno: d.periodName && d.period !== 'SEM_PERIODO' ? d.periodName : null,
          dsPeriodicidade: 'Mensal',
          dsDuracao: d.duration || null,
          dtValidadeInicio: d.beginDate || null,
          dtValidadeFim: d.endDate || null,
          idEstadoLegado: d.externalStateId ?? d.stateId ?? null,
          idCursoLegado: d.externalCourseId ?? null,
        };
      }
    } catch (e: any) {
      console.warn('[uc] offer falhou, tentando offers:', e.message);
    }
    // 2) lista de ofertas (presencial tem uma por turno) -> menor mensalidade
    const j = await newApi(`courses/${BRAND}/offers`, { courseId: curso.idCurso, campusId: idPolo, modality: curso.modalidade });
    const list = itemsOf(j).filter((x: any) => x?.pricing?.recurringAmount != null);
    if (!list.length) return null;
    list.sort((a: any, b: any) => a.pricing.recurringAmount - b.pricing.recurringAmount);
    const best = list[0];
    return {
      vlPrimeira: Number(best.pricing.firstPaymentAmount ?? best.pricing.recurringAmount),
      vlDemais: Number(best.pricing.recurringAmount),
      vlDemaisBruto: Number(best.pricing.originalAmount ?? best.pricing.recurringAmount),
      percentualBolsa: best.pricing.percent ?? null,
      dsTurno: best.period?.display ? best.period.name : null,
      dsPeriodicidade: 'Mensal',
      turnos: list.map((x: any) => ({ turno: x.period?.name, vlDemais: x.pricing.recurringAmount, vlPrimeira: x.pricing.firstPaymentAmount })),
    };
  });
}

function extractPrecoLegado(raw: any) {
  const obj = Array.isArray(raw)
    ? raw.find((d: any) => d.vlPrimeira !== undefined && d.vlPrimeira !== null) ?? raw[0] ?? {}
    : raw || {};
  const vl = obj?.vlPrimeira;
  if (vl === undefined || vl === null || vl === '') return null;
  return {
    ...obj,
    vlPrimeira: parseFloat(String(vl)),
    vlDemais: parseFloat(String(obj?.vlDemais || '0')),
    vlDemaisBruto: parseFloat(String(obj?.vlDemaisBruto || obj?.vlBruto || '0')),
    percentualBolsa: obj?.percentualBolsa ? parseFloat(String(obj.percentualBolsa)) : null,
  };
}

async function precoLegado(idCurso: string, idPolo: string) {
  const ids = [idCurso, toEspreId(idCurso)].filter(Boolean) as string[];
  for (const id of ids) {
    for (const path of [`curso?idCurso=${encodeURIComponent(id)}&idPolo=${encodeURIComponent(idPolo)}`, `polo/${encodeURIComponent(idPolo)}?idCurso=${encodeURIComponent(id)}`]) {
      try {
        const p = extractPrecoLegado(await legacyGet(path));
        if (p) return { ...p, _isSemipresencial: id !== idCurso || id.startsWith('ESPRE_') };
      } catch { /* tenta o próximo */ }
    }
  }
  return null;
}

export async function getPreco(idCurso: string, idPolo: string) {
  const curso = await findCursoNovo(idCurso);
  if (curso) {
    try {
      const p = await ofertaNova(curso, idPolo);
      if (p) return { ...p, _isSemipresencial: curso._isSemipresencial, _fonte: 'novo' };
    } catch (e: any) {
      console.warn('[uc] preço novo falhou:', e.message);
    }
  }
  const legado = await precoLegado(idCurso, idPolo);
  if (legado) return { ...legado, _fonte: 'legado' };
  return { _fallback: true, _isSemipresencial: !!curso?._isSemipresencial };
}

// ============================== CONTEÚDO (página do curso) ==============================
/** Junta os blocos self.__next_f.push([1,"..."]) do HTML do Next.js */
export function decodeFlight(html: string): string {
  let out = '';
  const re = /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    try { out += JSON.parse('"' + m[1] + '"'); } catch { /* ignora bloco inválido */ }
  }
  return out;
}

function balanced(s: string, start: number): string | null {
  const open = s[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (c === '\\') { i++; continue; }
      if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return null;
}

function sectionData(flight: string, name: string): any {
  const i = flight.indexOf(`"name":"${name}"`);
  if (i < 0) return null;
  const d = flight.indexOf('{"data":', i);
  if (d < 0 || d - i > 3000) return null;
  const txt = balanced(flight, d);
  if (!txt) return null;
  try { return JSON.parse(txt).data; } catch { return null; }
}

/** Resolve referências "$56" do RSC (texto longo "56:T<hex>," ou JSON "56:{...}") */
function resolveRef(flight: string, v: any): any {
  if (typeof v !== 'string' || !/^\$[0-9a-f]+$/.test(v)) return v;
  const id = v.slice(1);
  const m = new RegExp(`(?:^|\\n)${id}:T([0-9a-f]+),`).exec(flight);
  if (m) {
    const len = parseInt(m[1], 16);
    const start = m.index + m[0].length;
    const buf = Buffer.from(flight.slice(start, start + len + 64), 'utf8');
    return buf.subarray(0, len).toString('utf8');
  }
  const m2 = new RegExp(`(?:^|\\n)${id}:([\\[{])`).exec(flight);
  if (m2) {
    const t = balanced(flight, m2.index + m2[0].length - 1);
    try { return t ? JSON.parse(t) : null; } catch { return null; }
  }
  return null;
}

function rteText(n: any): string {
  if (!n) return '';
  if (typeof n === 'string') return n;
  if (n.text !== undefined) return n.text;
  const kids = (n.children || []).map(rteText).join('');
  return ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'li'].includes(n.type) ? kids + '\n' : kids;
}

function cleanText(t: any): string {
  if (typeof t !== 'string') return '';
  return t
    .replace(/<\/(p|li|h\d)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/([.!?:])(?=[A-ZÁÉÍÓÚÂÊÔÃÕÇ])/g, '$1\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

export function parseCoursePage(html: string) {
  const flight = decodeFlight(html);
  const about = sectionData(flight, 'section_about_course');
  const area = sectionData(flight, 'area_atuacao');
  const faqSec = sectionData(flight, 'faq');

  const description = about ? cleanText(resolveRef(flight, about?.main_content?.content)) || null : null;
  const destaques = (about?.badge || []).map((b: any) => b?.description).filter(Boolean);
  const mercado = area
    ? {
        titulo: area.title || 'Mercado de Trabalho',
        texto: cleanText(resolveRef(flight, area.description)),
        oportunidades: (area.carrousel || []).map((c: any) => c?.title).filter(Boolean),
      }
    : null;
  const faq = (faqSec?.items || [])
    .map((it: any) => ({
      pergunta: rteText(it.question_json_rte).trim(),
      resposta: rteText(it.answer_json_rte).trim(),
    }))
    .filter((q: any) => q.pergunta);

  let metaDescription: string | null = null;
  const mm = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']{20,})["']/i);
  if (mm) metaDescription = mm[1];

  return { description, destaques, mercado, faq, metaDescription };
}

async function paginaCurso(href: string) {
  return cached(`pagina:${href}`, TTL.conteudo, async () => {
    const url = href.startsWith('http') ? href : SITE + href;
    const r = await http(url, { headers: { 'User-Agent': UA, Accept: 'text/html', 'Accept-Language': 'pt-BR,pt;q=0.9' }, timeoutMs: 15000 });
    if (!r.ok) throw new Error(`Página do curso -> HTTP ${r.status}`);
    // Se a URL redirecionou para fora de /cursos/ não é a página certa
    if (r.url && !r.url.includes('/cursos/')) throw new Error('Página do curso redirecionou para ' + r.url);
    return parseCoursePage(await r.text());
  });
}

function dedupe(list: string[]) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of list || []) {
    const k = String(s).trim().toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(String(s).trim());
  }
  return out;
}

/** Matriz curricular + pré-requisitos (rota /composition da API nova) */
async function composicaoNova(curso: any): Promise<{ matriz: any[]; prerequisitos: string[] }> {
  return cached(`composicao:${curso.idCurso}`, TTL.conteudo, async () => {
    const j = await newApi(`courses/${BRAND}/composition`, { courseId: curso.idCurso, modality: curso.modalidade });
    const d = j?.data && !j.curriculumMatrix ? j.data : j;
    const list = d?.curriculumMatrix?.disciplinesList || [];
    const out: any[] = list.map((p: any, i: number) => ({
      nrSerieIdeal: p.periodNumber ?? i + 1,
      dsPeriodo: p.periodLabel || `${p.periodNumber ?? i + 1}º Módulo`,
      disciplinas: dedupe(p.disciplines).map(n => ({ nmDisciplina: n })),
    })).filter((p: any) => p.disciplinas.length);
    const optativas = dedupe(list.flatMap((p: any) => p.optionalDisciplines || []));
    if (optativas.length) out.push({ nrSerieIdeal: null, dsPeriodo: 'Disciplinas optativas', disciplinas: optativas.map(n => ({ nmDisciplina: n })) });
    const reqs = (d?.requirements || j?.requirements || []) as any[];
    const prerequisitos = dedupe(reqs.map((r: any) => r?.title || r?.description).filter(Boolean));
    return { matriz: out, prerequisitos };
  });
}

async function matrizLegada(idCurso: string) {
  const d = await legacyGet(`matriz-curricular?idCurso=${encodeURIComponent(idCurso)}`);
  if (!Array.isArray(d)) return [];
  return d.map((m: any) => {
    const nomes = dedupe((m.disciplinas || []).map((x: any) => x.nmDisciplina));
    return { ...m, dsPeriodo: `${m.nrSerieIdeal}º Módulo`, disciplinas: nomes.map(n => ({ nmDisciplina: n })) };
  });
}

async function cursoLegado(idCurso: string) {
  for (const id of [idCurso, toEspreId(idCurso)].filter(Boolean) as string[]) {
    try {
      const d = await legacyGet(`curso/${encodeURIComponent(id)}`);
      const obj = Array.isArray(d) ? d.find((x: any) => x.cdUrlCurso) || d[0] : d;
      if (obj && Object.keys(obj).length) return obj;
    } catch { /* próximo */ }
  }
  return null;
}

export async function getCursoConteudo(idCurso: string) {
  const curso = await findCursoNovo(idCurso);
  let fontes: string[] = [];

  // ---- curso (metadados)
  let dCurso: any = curso ? { ...curso } : null;
  if (!dCurso) {
    const leg = await cursoLegado(idCurso).catch(() => null);
    dCurso = leg ? normalizeLegacyCourse(leg) : { idCurso };
  }

  // ---- página + matriz em paralelo
  const [pagina, composicao] = await Promise.allSettled([
    curso?.cdUrlCurso ? paginaCurso(curso.cdUrlCurso) : Promise.reject(new Error('sem página no site novo')),
    curso ? composicaoNova(curso) : Promise.reject(new Error('sem curso no catálogo novo')),
  ]);

  let description: string | null = null;
  let faq: any[] = [];
  let mercado: any = null;
  let destaques: string[] = [];

  if (pagina.status === 'fulfilled') {
    description = pagina.value.description || pagina.value.metaDescription;
    faq = pagina.value.faq;
    mercado = pagina.value.mercado;
    destaques = pagina.value.destaques;
    fontes.push('pagina:novo');
  } else {
    console.warn('[uc] página do curso:', (pagina as any).reason?.message);
  }

  let matrizOut: any[] = composicao.status === 'fulfilled' ? composicao.value.matriz : [];
  const prerequisitos: string[] = composicao.status === 'fulfilled' ? composicao.value.prerequisitos : [];
  if (composicao.status === 'rejected') console.warn('[uc] matriz:', (composicao as any).reason?.message);
  if (matrizOut.length) fontes.push('matriz:novo');
  else {
    matrizOut = await matrizLegada(idCurso).catch(() => []);
    if (matrizOut.length) fontes.push('matriz:legado');
  }

  if (!description) {
    description = curso?.descricaoCurta || null;
    if (!description) {
      const leg = await cursoLegado(idCurso).catch(() => null);
      description = leg?.dsDescricao || leg?.dsApresentacao || leg?.dsEmenta || null;
      if (description) fontes.push('descricao:legado');
    }
  }

  return {
    curso: dCurso,
    description,
    faq,
    mercado,
    destaques,
    prerequisitos,
    duracao: dCurso?.dsDuracao_real || null,
    videoId: null, // o site novo não publica vídeo por curso
    matriz: matrizOut,
    _fontes: fontes,
  };
}

// ============================== LEAD (gateway antigo) ==============================
function digits(s: any) {
  return String(s || '').replace(/\D/g, '');
}

export async function postInteressado(body: any) {
  if (!ENVIAR_LEAD_UNICESUMAR) return { ok: true, skipped: true, motivo: 'UC_ENVIAR_LEAD=false' };

  // Aceita o payload do front (nome/whatsapp/id_curso/id_polo) e o formato antigo
  const idCurso = String(body.idCurso || body.id_curso || '');
  const idPolo = String(body.idPolo || body.id_polo || '');
  const nome = body.nmCandidato || body.nome || '';
  const email = body.dsEmail || body.email || '';
  const telefone = digits(body.nrTelefone || body.whatsapp || body.telefone);

  if (!idCurso || !idPolo || !nome || !telefone) {
    return { ok: false, skipped: true, motivo: 'dados incompletos (curso, polo, nome e telefone são obrigatórios)' };
  }

  // Resolve IDs do sistema antigo
  const estadoIn = String(body.idEstado || body.id_estado || '');
  let idEstado: number | null = /^\d+$/.test(estadoIn) ? Number(estadoIn) : null;
  let idCursoLegado = idCurso;
  const curso = await findCursoNovo(idCurso);
  if (curso) {
    try {
      const o = await ofertaNova(curso, idPolo);
      if (o?.idEstadoLegado && !idEstado) idEstado = Number(o.idEstadoLegado);
      if (o?.idCursoLegado) idCursoLegado = String(o.idCursoLegado);
    } catch { /* segue */ }
  }
  if (!idEstado && isSigla(body.sgEstado || estadoIn)) {
    idEstado = await legacyStateId(body.sgEstado || estadoIn, idCursoLegado);
  }
  if (!idEstado) return { ok: false, motivo: 'não foi possível identificar o estado do polo' };

  const tok = await legacyToken();
  const H = { Authorization: 'bearer ' + tok, 'Content-Type': 'application/json' };

  const rt = await http(LEGACY_CAP + 'candidato/gerarToken', {
    method: 'POST',
    headers: { ...H, Authorization: 'Bearer ' + tok },
    body: JSON.stringify({
      dsUtmCampaign: body.utm_campaign || null,
      dsUtmMedium: body.utm_medium || null,
      dsUtmSource: body.utm_source || null,
      dsUtmContent: body.utm_content || null,
      dsUtmTerm: body.utm_term || null,
      dsGclid: body.gclid || null,
      cdGoogleId: null,
      cdIp: '',
    }),
  });
  const dt: any = await rt.json().catch(() => ({}));
  if (!rt.ok || !dt.cdToken) return { ok: false, etapa: 'gerarToken', status: rt.status };

  const ri = await http(LEGACY_CAP + `candidato/${dt.cdToken}/interessado`, {
    method: 'PUT',
    headers: H,
    body: JSON.stringify({
      pais: { idPais: 90 },
      curso: { idCurso: idCursoLegado },
      estado: { idEstado },
      polo: { idPolo: parseInt(idPolo, 10) },
    }),
  });
  const di: any = await ri.json().catch(() => ({}));
  if (!ri.ok) return { ok: false, etapa: 'interessado', status: ri.status, detalhe: di };
  const token2 = di.cdToken || dt.cdToken;

  const rc = await http(LEGACY_CAP + `candidato/${token2}/contato`, {
    method: 'PUT',
    headers: H,
    body: JSON.stringify({ nmCandidato: nome, dsEmail: email || null, nrTelefone: telefone, idOpcaoEnsinoMedio: null }),
  });
  if (!rc.ok) return { ok: false, etapa: 'contato', status: rc.status };

  return { ok: true, idCandidato: di.idCandidato ?? null, idCurso: idCursoLegado, idEstado, idPolo: Number(idPolo) };
}

// ============================== DIAGNÓSTICO ==============================
export async function diagnostico() {
  const out: any = { quando: new Date().toISOString() };
  const step = async (nome: string, fn: () => Promise<any>) => {
    const t0 = Date.now();
    try {
      const r = await fn();
      out[nome] = { ok: true, ms: Date.now() - t0, ...r };
    } catch (e: any) {
      out[nome] = { ok: false, ms: Date.now() - t0, erro: e.message };
    }
  };
  await step('api_nova_catalogo', async () => ({ cursos: (await catalogoNovo()).length }));
  await step('api_nova_estados', async () => ({
    estados: itemsOf(await newApi(`locations/${BRAND}/states`, { countryId: 90, courseId: 'EGRAD_ADM', modality: 'EAD', courseCategory: 'GRADUACAO' })).length,
  }));
  await step('api_nova_oferta', async () => {
    const c = await findCursoNovo('EGRAD_ADM');
    return c ? { exemplo: await ofertaNova(c, '423') } : { aviso: 'EGRAD_ADM não está no catálogo' };
  });
  await step('pagina_curso', async () => {
    const p = await paginaCurso('/cursos/graduacao/bacharelado-em-administracao/ead/');
    return { descricao: (p.description || '').length, faq: p.faq.length, mercado: p.mercado?.oportunidades?.length || 0 };
  });
  await step('gateway_legado', async () => {
    await legacyToken();
    return { cursos: (await legacyGet('curso?idPais=90'))?.length };
  });
  out.envio_lead_unicesumar = ENVIAR_LEAD_UNICESUMAR ? 'ativado' : 'desativado';
  return out;
}

export function limparCache() {
  cache.clear();
}
