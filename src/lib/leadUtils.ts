import { submitInteressado } from './api';
import { saveLeadToSheets, WHATSAPP_NUMBER } from './sheets';

export interface LeadData {
  nome: string;
  whatsapp: string;
  email: string;
  horario?: string;
  observacao?: string;
}

export interface SubmissionParams {
  lead: LeadData;
  idCurso: string;
  nmCurso: string;
  idEstado?: string;
  idPolo?: string;
  nmPolo?: string;
  tipoCurso?: string;
  preco?: {
    vlPrimeira: number | string;
    vlDemais: number | string;
  };
}

/**
 * Processa a submissão do lead para a API da UniCesumar e para o Google Sheets.
 * Retorna o ID do lead criado/atualizado na planilha.
 */
export async function processLeadSubmission({
  lead,
  idCurso,
  nmCurso,
  idEstado,
  idPolo,
  nmPolo,
  tipoCurso,
  preco
}: SubmissionParams) {
  const qs = new URLSearchParams(window.location.search);
  const payload = {
    ...lead,
    curso: nmCurso,
    id_curso: idCurso,
    id_estado: idEstado,
    sgEstado: idEstado && /^[A-Za-z]{2}$/.test(idEstado) ? idEstado.toUpperCase() : undefined,
    polo: nmPolo,
    id_polo: idPolo,
    tipo_curso: tipoCurso,
    utm_source: qs.get('utm_source') || undefined,
    utm_medium: qs.get('utm_medium') || undefined,
    utm_campaign: qs.get('utm_campaign') || undefined,
    utm_content: qs.get('utm_content') || undefined,
    utm_term: qs.get('utm_term') || undefined,
    gclid: qs.get('gclid') || undefined,
    ...(preco && { preco_primeira: preco.vlPrimeira, preco_demais: preco.vlDemais })
  };

  // 1. API Externa (UniCesumar)
  submitInteressado(payload).catch(console.error);

  // 2. Google Sheets (Apps Script)
  const leadId = await saveLeadToSheets({
    nome: lead.nome,
    whatsapp: lead.whatsapp,
    email: lead.email || '',
    horario: lead.horario || '',
    observacao: lead.observacao || '',
    id_curso: idCurso,
    nm_curso: nmCurso,
    id_polo: idPolo || '',
    nm_polo: nmPolo || '',
    vl_primeira: preco?.vlPrimeira || 0,
    vl_mensalidade: preco?.vlDemais || 0,
    contato_preferencia: 'whatsapp',
    utm_source: qs.get('utm_source') || 'direto',
    utm_medium: qs.get('utm_medium') || '',
    utm_campaign: qs.get('utm_campaign') || '',
    utm_content: qs.get('utm_content') || '',
    status: 'novo',
  });

  return leadId;
}

/**
 * Gera o link do WhatsApp com a mensagem personalizada.
 */
export function getWhatsAppLink({ lead, nmCurso, nmPolo, preco, origin }: SubmissionParams & { origin?: string }) {
  const vl1 = preco?.vlPrimeira ? `R$ ${parseFloat(String(preco.vlPrimeira)).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}` : 'não informado';
  const vlDemais = preco?.vlDemais ? `R$ ${parseFloat(String(preco.vlDemais)).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}` : 'não informado';

  let msg = `Olá, vim pelo site e gostaria de mais informações!\n\n`;
  if (lead.nome) msg += `*Meu Nome:* ${lead.nome}\n`;
  msg += `*Curso Desejado:* ${nmCurso}\n`;
  if (nmPolo) msg += `*Polo:* ${nmPolo}\n`;
  if (preco) {
    msg += `*1ª Mensalidade:* ${vl1}\n`;
    msg += `*Demais Mensalidades:* ${vlDemais}\n`;
  }
  if (lead.observacao && lead.observacao.trim() !== '') {
    msg += `\n*Sua Observação:* ${lead.observacao.trim()}\n`;
  }

  const utmOrigin = origin || 'direto';
  const finalMsg = msg + `\n*Origem:* (${utmOrigin})`;

  return `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(finalMsg)}`;
}
