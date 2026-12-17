import React, { useState, useEffect } from 'react';
import { fetchCursos, fetchEstados, fetchPolos, fetchPreco } from '../lib/api';
import { ArrowRight, CheckCircle2, MessageCircle, AlertCircle, Loader2, MapPin, GraduationCap } from 'lucide-react';
import { processLeadSubmission, getWhatsAppLink } from '../lib/leadUtils';
import { updateLeadPreferenceInSheets } from '../lib/sheets';
import { POLOS_MARCINEI_IDS } from '../lib/polos';

// ==========================================
// CONFIGURAÇÕES INTERNAS DO SISTEMA (MARCINEI - MS)
// ==========================================
const CONFIG = {
  ESTADO_PADRAO: 'MS',
  OCULTAR_SELECAO_ESTADO: true,
  MODALIDADES_PERMITIDAS: ['EAD', 'SEMIPRESENCIAL']
};

const norm = (s: string) =>
  (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();

const tipoDoCurso = (c: any): string => {
  if (c?.tipo) return c.tipo;
  const p = String(c?.idCurso || '').split('_')[0];
  return p === 'ESPRE' ? 'EGRAD' : p;
};

const cursoPermitido = (c: any, tipo: string) =>
  !!c?.idCurso &&
  tipoDoCurso(c) === tipo &&
  (!c.modalidade || CONFIG.MODALIDADES_PERMITIDAS.includes(c.modalidade));

const labelCurso = (c: any) => (c?.modalidade === 'SEMIPRESENCIAL' ? `${c.nmCurso} (Semipresencial)` : c?.nmCurso);

interface LeadFormProps {
  onCourseSelect: (course: any) => void;
  onLeadSuccess: () => void;
  onPricingUpdate: (data: any) => void;
  leadData: any;
  setLeadData: (data: any) => void;
  dbLeadId: string | null;
  setDbLeadId: (id: string | null) => void;
}

export function LeadForm({
  onCourseSelect,
  onLeadSuccess,
  onPricingUpdate,
  leadData,
  setLeadData,
  dbLeadId,
  setDbLeadId
}: LeadFormProps) {
  const [step, setStep] = useState(1);

  const [cursosCache, setCursosCache] = useState<any[]>([]);
  const [filteredCursos, setFilteredCursos] = useState<any[]>([]);
  const [estados, setEstados] = useState<any[]>([]);
  const [polos, setPolos] = useState<any[]>([]);
  const [loadingPolos, setLoadingPolos] = useState(false);
  const [preco, setPreco] = useState<any | null>(null);
  const [loadingPreco, setLoadingPreco] = useState(false);
  const [autoSelectFailed, setAutoSelectFailed] = useState(false);

  const [tipoCurso, setTipoCurso] = useState('');
  const [searchPos, setSearchPos] = useState('');
  const [idCurso, setIdCurso] = useState('');
  const [idEstado, setIdEstado] = useState('');
  const [idPolo, setIdPolo] = useState('');

  const lead = leadData;
  const setLead = setLeadData;
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleWhatsAppClick = () => {
    if (dbLeadId) {
      updateLeadPreferenceInSheets(dbLeadId, 'whatsapp');
    }

    const nmCurso = filteredCursos.find(c => String(c.idCurso) === String(idCurso))?.nmCurso || 'um de seus cursos';
    const nmPolo = polos.find(p => String(p.idPolo) === String(idPolo))?.nmPolo || '';
    const origin = new URLSearchParams(window.location.search).get('utm_source') || 'direto';

    const link = getWhatsAppLink({
      lead,
      idCurso,
      nmCurso,
      nmPolo,
      preco: preco || undefined,
      origin
    });

    window.open(link, '_blank');
  };

  // Load Initial Courses
  useEffect(() => {
    fetchCursos()
      .then(data => setCursosCache(data || []))
      .catch(err => console.error(err));
  }, []);

  // Handle Tipo change
  useEffect(() => {
    setIdCurso('');
    setIdEstado('');
    setIdPolo('');
    setSearchPos('');
    if (tipoCurso && cursosCache.length > 0) {
      const all = cursosCache.filter(c => cursoPermitido(c, tipoCurso));
      setFilteredCursos(all.sort((a, b) => labelCurso(a).localeCompare(labelCurso(b), 'pt-BR')));
    } else {
      setFilteredCursos([]);
    }
  }, [tipoCurso, cursosCache]);

  // Busca por texto nos cursos de Pós-Graduação
  useEffect(() => {
    if (tipoCurso !== 'EPOS') return;
    setIdCurso('');
    let pool = cursosCache.filter(c => cursoPermitido(c, 'EPOS'));
    if (searchPos.trim()) {
      const q = norm(searchPos);
      pool = pool.filter(c => norm(c.nmCurso).includes(q));
    }
    setFilteredCursos(pool.sort((a, b) => labelCurso(a).localeCompare(labelCurso(b), 'pt-BR')));
  }, [searchPos]);

  // Handle Curso change -> auto-select MS
  useEffect(() => {
    setIdEstado('');
    setIdPolo('');
    setAutoSelectFailed(false);
    if (idCurso) {
      const course = cursosCache.find(c => c.idCurso === idCurso);
      onCourseSelect(course);
      fetchEstados(idCurso)
        .then(data => {
          const estadosRes = data || [];
          setEstados(estadosRes);
          const alvo = norm(CONFIG.ESTADO_PADRAO);
          const est = estadosRes.find(
            (e: any) => norm(e.sgEstado) === alvo || norm(e.nmEstado) === alvo || norm(String(e.idEstado)) === alvo
          );
          if (est) {
            setIdEstado(String(est.idEstado));
          } else {
            setAutoSelectFailed(true);
          }
        })
        .catch(console.error);
    } else {
      onCourseSelect(null);
      setEstados([]);
    }
  }, [idCurso]);

  // Handle Estado change -> carrega e filtra apenas os 9 polos da rede Marcinei
  useEffect(() => {
    setIdPolo('');
    setAutoSelectFailed(false);
    if (idCurso && idEstado) {
      setLoadingPolos(true);
      fetchPolos(idCurso, idEstado)
        .then(data => {
          const polosRes = (data || []).filter((p: any) => POLOS_MARCINEI_IDS.has(String(p.idPolo)));
          polosRes.sort((a: any, b: any) => String(a.nmPolo).localeCompare(String(b.nmPolo), 'pt-BR'));
          setPolos(polosRes);
          if (polosRes.length === 0) {
            setAutoSelectFailed(true);
          }
        })
        .catch(err => console.error('[LeadForm] Erro ao buscar polos:', err))
        .finally(() => setLoadingPolos(false));
    } else {
      setPolos([]);
    }
  }, [idEstado, idCurso]);

  // Handle Polo change
  useEffect(() => {
    setPreco(null);
    if (idCurso && idPolo) {
      setLoadingPreco(true);

      const timeout = new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 8000));
      Promise.race([fetchPreco(idCurso, idPolo), timeout])
        .then((data: any) => {
          const vl = data?.vlPrimeira;
          if (data && vl !== undefined && vl !== null && vl !== '') {
            setPreco(data);
          } else {
            setPreco({ _fallback: true });
          }
        })
        .catch(() => setPreco({ _fallback: true }))
        .finally(() => setLoadingPreco(false));
    }
  }, [idPolo, idCurso]);

  // Update pricing state to parent
  useEffect(() => {
    if (onPricingUpdate) {
      onPricingUpdate({
        loading: loadingPreco,
        preco,
        curso: cursosCache.find(c => String(c.idCurso) === String(idCurso)),
        polo: polos.find(p => String(p.idPolo) === String(idPolo)),
        tipo: tipoCurso,
        idPolo,
        ocultarPolo: false,
        estadoPadrao: CONFIG.ESTADO_PADRAO
      });
    }
  }, [loadingPreco, preco, idCurso, idPolo, tipoCurso, cursosCache, polos, onPricingUpdate]);

  const maskPhone = (v: string) => {
    const r = v.replace(/\D/g, '').slice(0, 11);
    if (r.length > 10) return r.replace(/^(\d{2})(\d{5})(\d{4})$/, '($1) $2-$3');
    if (r.length > 6) return r.replace(/^(\d{2})(\d{4})(\d*)$/, '($1) $2-$3');
    if (r.length > 2) return r.replace(/^(\d{2})(\d*)$/, '($1) $2');
    if (r.length > 0) return '(' + r;
    return r;
  };

  const isStep2Valid = lead.nome.length > 2 && lead.whatsapp.replace(/\D/g, '').length >= 10;

  const handleSubmit = async () => {
    setIsSubmitting(true);
    try {
      const cursoSel =
        filteredCursos.find(c => String(c.idCurso) === String(idCurso)) ||
        cursosCache.find(c => String(c.idCurso) === String(idCurso));
      const nmCursoSelecionado = cursoSel ? labelCurso(cursoSel) : '';
      const nmPoloSelecionado = polos.find(p => String(p.idPolo) === String(idPolo))?.nmPolo || '';

      const leadIdStr = await processLeadSubmission({
        lead,
        idCurso,
        nmCurso: nmCursoSelecionado,
        idEstado: idEstado || CONFIG.ESTADO_PADRAO,
        idPolo: idPolo || undefined,
        nmPolo: nmPoloSelecionado,
        tipoCurso,
        preco: preco && !preco._fallback ? { vlPrimeira: preco.vlPrimeira, vlDemais: preco.vlDemais } : undefined
      });

      if (leadIdStr) {
        setDbLeadId(leadIdStr);
      }

      setStep(3);
      if (onLeadSuccess) onLeadSuccess();
    } catch (error) {
      console.error(error);
    } finally {
      setIsSubmitting(false);
    }
  };

  const formatBRL = (val: number) =>
    'R$ ' + parseFloat(String(val)).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  return (
    <div className="bg-transparent text-gray-800 flex flex-col p-8 md:p-10 w-full h-fit relative z-20">
      <div className="mb-8">
        <h2 className="text-[26px] font-black text-[#003B5C] mb-2 tracking-tight">Comece sua Jornada</h2>
        <p className="text-[15px] text-gray-500 font-medium">
          Preencha as informações para ver os valores do curso no seu polo e receber a proposta de bolsa exclusiva.
        </p>
      </div>

      <div className="w-full">
        {/* Steps Header */}
        <div className="flex items-center justify-center mb-8">
          <div className="flex flex-col items-center gap-2">
            <div className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold transition-all duration-300 ${step >= 1 ? 'bg-[#003B5C] text-white shadow-md' : 'bg-gray-100 text-[#666666]'}`}>1</div>
            <span className={`text-[11px] font-bold uppercase tracking-wider ${step >= 1 ? 'text-[#003B5C]' : 'text-gray-400'}`}>Curso</span>
          </div>
          <div className={`h-[2px] w-12 md:w-20 mx-2 mb-6 transition-colors duration-300 ${step >= 2 ? 'bg-[#003B5C]' : 'bg-gray-200'}`}></div>
          <div className="flex flex-col items-center gap-2">
            <div className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold transition-all duration-300 ${step >= 2 ? 'bg-[#003B5C] text-white shadow-md' : 'bg-gray-100 text-[#666666]'}`}>2</div>
            <span className={`text-[11px] font-bold uppercase tracking-wider ${step >= 2 ? 'text-[#003B5C]' : 'text-gray-400'}`}>Contato</span>
          </div>
          <div className={`h-[2px] w-12 md:w-20 mx-2 mb-6 ${step >= 3 ? 'bg-[#004b8d]' : 'bg-[#d1d9e0]'}`}></div>
          <div className="flex flex-col items-center gap-2">
            <div className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold transition-colors ${step >= 3 ? 'bg-green-600 text-white' : 'bg-gray-100 text-[#666666]'}`}>
              <CheckCircle2 size={16} />
            </div>
            <span className="text-[11px] font-semibold text-[#666666] uppercase tracking-wider">Pronto!</span>
          </div>
        </div>

        {/* Step 1 */}
        {step === 1 && (
          <div className="space-y-5 animate-in fade-in slide-in-from-bottom-4 duration-500">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {/* Tipo de Curso */}
              <div className="space-y-1.5 mb-4">
                <label className="block text-[12px] font-[600] text-[#004b8d] uppercase mb-1.5">Tipo de Curso <span className="text-red-500">*</span></label>
                <select
                  value={tipoCurso}
                  onChange={e => setTipoCurso(e.target.value)}
                  className="w-full p-[12px] bg-[#fafbfc] border border-[#d1d9e0] rounded-[6px] text-[14px] outline-none focus:border-[#004b8d] transition-colors disabled:opacity-50"
                >
                  <option value="">Selecione...</option>
                  <option value="EGRAD">Graduação</option>
                  <option value="EPOS">Pós-Graduação</option>
                </select>
              </div>

              {/* Curso */}
              <div className={`space-y-1.5 mb-4 ${tipoCurso === 'EPOS' ? 'md:col-span-2' : ''}`}>
                <label className="block text-[12px] font-[600] text-[#004b8d] uppercase mb-1.5">Curso <span className="text-red-500">*</span></label>
                {tipoCurso === 'EPOS' && (
                  <input
                    type="text"
                    value={searchPos}
                    onChange={e => setSearchPos(e.target.value)}
                    placeholder="Buscar curso de pós-graduação..."
                    className="w-full p-[10px] mb-2 bg-[#fafbfc] border border-[#d1d9e0] rounded-[6px] text-[13px] outline-none focus:border-[#004b8d]"
                  />
                )}
                <select
                  disabled={!tipoCurso || cursosCache.length === 0}
                  value={idCurso}
                  onChange={e => setIdCurso(e.target.value)}
                  className="w-full p-[12px] bg-[#fafbfc] border border-[#d1d9e0] rounded-[6px] text-[14px] outline-none focus:border-[#004b8d] transition-colors disabled:opacity-50"
                >
                  <option value="">{tipoCurso ? (cursosCache.length ? 'Selecione o curso' : 'Carregando...') : 'Selecione o tipo primeiro'}</option>
                  {filteredCursos.map(c => (
                    <option key={c.idCurso} value={c.idCurso}>{labelCurso(c)}</option>
                  ))}
                </select>
              </div>

              {!CONFIG.OCULTAR_SELECAO_ESTADO && (
                <div className="space-y-1.5 mb-4">
                  <label className="block text-[12px] font-[600] text-[#004b8d] uppercase mb-1.5">Estado <span className="text-red-500">*</span></label>
                  <select
                    disabled={!idCurso || estados.length === 0 || !!CONFIG.ESTADO_PADRAO}
                    value={idEstado}
                    onChange={e => setIdEstado(e.target.value)}
                    className="w-full p-4 bg-slate-50 border border-slate-200 rounded-xl text-[14px] font-medium outline-none focus:border-[#003B5C] focus:ring-4 focus:ring-[#003B5C]/10 transition-all disabled:opacity-50"
                  >
                    <option value="">{idCurso ? (estados.length ? 'Selecione o estado' : 'Buscando...') : 'Selecione o curso primeiro'}</option>
                    {estados.map((e: any) => (
                      <option key={e.idEstado} value={e.idEstado}>{e.nmEstado}</option>
                    ))}
                  </select>
                </div>
              )}

              {/* Polo / Cidade (9 polos MS) */}
              <div className="space-y-1.5 mb-4 md:col-span-2">
                <label className="block text-[12px] font-[600] text-[#004b8d] uppercase mb-1.5">
                  Polo / Cidade (MS) <span className="text-red-500">*</span>
                </label>
                <select
                  disabled={!idEstado || loadingPolos || polos.length === 0}
                  value={idPolo}
                  onChange={e => setIdPolo(e.target.value)}
                  className="w-full p-[12px] bg-[#fafbfc] border border-[#d1d9e0] rounded-[6px] text-[14px] outline-none focus:border-[#004b8d] transition-colors disabled:opacity-50"
                >
                  <option value="">
                    {!idCurso
                      ? 'Selecione o curso primeiro'
                      : loadingPolos
                      ? 'Buscando polos disponíveis...'
                      : polos.length
                      ? 'Selecione o polo mais próximo'
                      : 'Nenhum polo da rede disponível para este curso'}
                  </option>
                  {polos.map((p: any) => (
                    <option key={p.idPolo} value={p.idPolo}>{p.nmPolo}</option>
                  ))}
                </select>
              </div>
            </div>

            {idPolo && (
              <div className="mt-2 pt-4 border-t border-[#d1d9e0]">
                <div className="bg-[#f4f7f9] border border-[#d1d9e0] rounded-[6px] p-4 flex items-start gap-3">
                  <MapPin className="text-[#004b8d] shrink-0 mt-0.5" size={18} />
                  <div>
                    <strong className="block text-[#1a1a1a] text-[14px]">
                      Polo selecionado: {polos.find(p => String(p.idPolo) === String(idPolo))?.nmPolo}
                    </strong>
                  </div>
                </div>
              </div>
            )}

            {idPolo && preco && !preco._fallback && !loadingPreco && (
              <div className="mt-6 border border-[#fdb913]/40 bg-[#FAFAFA] rounded-[24px] p-6 mb-2 shadow-sm relative overflow-hidden animate-in fade-in zoom-in-95 duration-500">
                <div className="absolute top-0 right-0 w-32 h-32 bg-[#fdb913]/10 rounded-full blur-2xl -z-10"></div>

                <div className="flex items-center gap-2 mb-4 flex-wrap relative z-10">
                  <div className="inline-flex self-start bg-blue-50/80 text-[#003B5C] px-3 py-1.5 rounded-full font-bold text-[11px] uppercase tracking-wider border border-[#003B5C]/10">
                    <span className="mr-1">🔥</span> Oferta Exclusiva Ativada
                  </div>
                  <div className="inline-flex self-start bg-slate-100 text-[#003B5C] px-3 py-1.5 rounded-full font-bold text-[11px] uppercase tracking-wider border border-gray-200 shadow-sm">
                    <GraduationCap size={14} className="mr-1 inline text-gray-500" />
                    {(() => {
                      const cSel = filteredCursos.find(c => String(c.idCurso) === String(idCurso));
                      const nm = cSel?.nmCurso?.toLowerCase() || '';
                      const isSemi = cSel?.modalidade
                        ? cSel.modalidade === 'SEMIPRESENCIAL'
                        : (preco?._isSemipresencial || ['semipresencial', 'hibrido', 'híbrido', 'biomedicina', 'enfermagem', 'farmácia', 'fisioterapia', 'nutrição', 'odontologia', 'arquitetura', 'estética'].some(k => nm.includes(k)));
                      return isSemi ? 'EAD Semipresencial' : '100% Online (EAD)';
                    })()}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-5">
                  <div className="bg-white p-4 rounded-xl border border-gray-100 flex flex-col justify-center shadow-[0_2px_10px_-4px_rgba(0,0,0,0.05)]">
                    <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">1ª Mensalidade</span>
                    <span className="text-[#003B5C] font-black text-[30px] leading-none tracking-tighter">
                      {formatBRL(preco.vlPrimeira)}
                    </span>
                  </div>
                  <div className="bg-white p-4 rounded-xl border border-gray-100 flex flex-col justify-center shadow-[0_2px_10px_-4px_rgba(0,0,0,0.05)]">
                    <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Demais Meses</span>
                    <div className="flex flex-col gap-0">
                      {parseFloat(preco.vlDemaisBruto || preco.vlBruto || preco.vlDemais * 2) > parseFloat(preco.vlDemais) && (
                        <span className="text-gray-400 text-[11px] font-bold line-through decoration-gray-300">
                          De {formatBRL(preco.vlDemaisBruto || preco.vlBruto || preco.vlDemais * 2)}
                        </span>
                      )}
                      <div className="flex items-baseline gap-1.5 mt-0.5">
                        <span className="text-gray-500 font-bold text-[13px]">Por</span>
                        <span className="text-[#003B5C] font-black text-[24px] tracking-tighter leading-none">
                          {formatBRL(preco.vlDemais)}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="bg-red-50 border border-red-100 rounded-lg p-3 mb-5 text-center shadow-sm">
                  <p className="text-red-700 font-black text-[14px] leading-tight">
                    🔥 Temos algumas bolsas com +10% de desconto extra!
                  </p>
                  <p className="text-red-600 font-medium text-[11px] mt-1">Fale com o consultor agora mesmo para garantir.</p>
                </div>
                <button
                  onClick={() => setStep(2)}
                  className="w-full bg-[#fdb913] border-2 border-[#fdb913] text-[#003B5C] font-[900] text-[16px] uppercase tracking-widest py-4 rounded-xl hover:bg-yellow-400 hover:border-yellow-400 hover:shadow-[0_10px_20px_-10px_rgba(253,185,19,0.5)] hover:-translate-y-0.5 transition-all flex justify-center items-center"
                >
                  Eu quero!
                </button>

                <div className="mt-5 text-center">
                  <a
                    href="#course-details"
                    onClick={e => {
                      e.preventDefault();
                      document.getElementById('course-details')?.scrollIntoView({ behavior: 'smooth' });
                    }}
                    className="inline-flex items-center gap-1.5 text-[#003B5C] hover:text-[#004b8d] text-[13px] font-bold group"
                  >
                    Ler tudo sobre este curso <ArrowRight size={14} className="group-hover:translate-y-1 rotate-90 transition-transform" />
                  </a>
                </div>
              </div>
            )}

            {idPolo && preco && preco._fallback && !loadingPreco && (
              <div className="mt-6 p-6 border border-amber-200 bg-amber-50 rounded-[24px] flex items-start gap-4">
                <AlertCircle className="text-amber-500 shrink-0" size={24} />
                <div>
                  <h4 className="font-bold text-amber-900 text-sm">Consulta de valores indisponível</h4>
                  <p className="text-amber-800 text-xs mt-1">
                    Não conseguimos recuperar a bolsa exata agora, mas finalize seu interesse que um consultor te passará a melhor condição pelo WhatsApp.
                  </p>
                </div>
              </div>
            )}

            {autoSelectFailed && (
              <div className="mt-6 p-6 border border-red-200 bg-red-50 rounded-[24px] flex items-start gap-4 animate-in fade-in zoom-in-95 duration-500">
                <AlertCircle className="text-red-500 shrink-0" size={24} />
                <div>
                  <h4 className="font-bold text-red-900 text-[15px]">Curso Indisponível na Rede</h4>
                  <p className="text-red-800 text-xs mt-1 leading-relaxed">
                    Lamentamos, mas o curso selecionado não está disponível nos polos da nossa rede no MS no momento. Por favor, selecione outro curso de seu interesse.
                  </p>
                </div>
              </div>
            )}

            {!autoSelectFailed && (!idPolo || loadingPreco || (preco && preco._fallback)) && (
              <button
                disabled={!idPolo}
                onClick={() => setStep(2)}
                className="w-full mt-6 bg-[#fdb913] border-2 border-[#fdb913] text-[#003B5C] font-[900] text-[16px] uppercase tracking-wider py-4 rounded-xl hover:bg-yellow-400 hover:shadow-lg hover:-translate-y-0.5 transition-all flex justify-center items-center gap-2 disabled:opacity-50 disabled:translate-y-0 disabled:shadow-none"
              >
                {idPolo && loadingPreco ? (
                  <><Loader2 size={20} className="animate-spin" /> Calculando...</>
                ) : idPolo ? 'Avançar para contato' : 'Preencha para ver os valores'}
              </button>
            )}
          </div>
        )}

        {/* Step 2 */}
        {step === 2 && (
          <div className="space-y-4 animate-in fade-in slide-in-from-right-8 duration-500">
            <div className="bg-slate-50 border border-slate-100 rounded-2xl p-4 text-center mb-2">
              <h4 className="font-black text-[#003B5C] text-[16px]">Falta pouco!</h4>
              <p className="text-gray-500 text-[13px] font-medium mt-1">
                Preencha os campos abaixo para liberar seu atendimento imediato no WhatsApp.
              </p>
            </div>

            <div className="space-y-3">
              <div className="space-y-1.5">
                <label className="block text-[12px] font-[600] text-[#004b8d] uppercase mb-1.5">Como podemos te chamar? <span className="text-red-500">*</span></label>
                <input
                  type="text"
                  value={lead.nome}
                  onChange={e => setLead({ ...lead, nome: e.target.value })}
                  placeholder="Seu nome"
                  className="w-full p-[14px] bg-[#fafbfc] border border-[#d1d9e0] rounded-[10px] text-[15px] outline-none focus:border-[#004b8d] transition-colors"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-[12px] font-[600] text-[#004b8d] uppercase mb-1.5">Seu WhatsApp (com DDD) <span className="text-red-500">*</span></label>
                <input
                  type="tel"
                  value={lead.whatsapp}
                  onChange={e => setLead({ ...lead, whatsapp: maskPhone(e.target.value) })}
                  placeholder="(00) 00000-0000"
                  className="w-full p-[14px] bg-[#fafbfc] border border-[#d1d9e0] rounded-[10px] text-[15px] outline-none focus:border-[#004b8d] transition-colors"
                />
              </div>
            </div>

            <div className="flex flex-col items-center gap-3 mt-6">
              <button
                disabled={!isStep2Valid || isSubmitting}
                onClick={handleSubmit}
                className="w-full bg-[#25D366] text-white font-[900] text-[16px] uppercase tracking-wider py-4 rounded-xl hover:bg-[#20bd5a] hover:shadow-lg hover:-translate-y-0.5 transition-all flex justify-center items-center gap-2 disabled:opacity-50 disabled:translate-y-0 disabled:shadow-none"
              >
                {isSubmitting ? <><Loader2 size={20} className="animate-spin" /> Conectando...</> : <><MessageCircle size={22} /> Falar no WhatsApp Agora</>}
              </button>
              <button onClick={() => setStep(1)} className="text-[#666666] hover:text-[#004b8d] text-[13px] font-bold mt-2">
                Voltar e mudar curso
              </button>
            </div>
          </div>
        )}

        {/* Step 3 */}
        {step === 3 && (
          <div className="text-center py-8 animate-in zoom-in-95 duration-500">
            <div className="w-20 h-20 bg-green-100 text-green-600 rounded-full flex items-center justify-center mx-auto mb-6 shadow-xl shadow-green-100/50">
              <CheckCircle2 size={40} className="text-green-600" />
            </div>
            <h2 className="text-2xl md:text-3xl font-black text-blue-900 mb-3">Interesse registrado!</h2>
            <p className="text-gray-600 mb-8 max-w-sm mx-auto font-medium">
              Um consultor especializado entrará em contato em até <strong className="text-gray-800">1 hora útil</strong> via WhatsApp.
            </p>

            <div className="flex flex-col gap-3">
              <button
                onClick={handleWhatsAppClick}
                className="w-full bg-green-500 text-white font-[900] text-[15px] uppercase tracking-wider py-4 px-6 rounded-xl hover:bg-green-400 hover:shadow-lg hover:-translate-y-0.5 transition-all flex justify-center items-center gap-3"
              >
                <MessageCircle size={24} />
                Falar pelo WhatsApp
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
