import React, { useState, useEffect, useMemo } from 'react';
import {
  Users, BarChart2, LogOut, RefreshCw, Search, Download, FileSpreadsheet,
  FileText, MessageCircle, Lock, MapPin, TrendingUp, Globe, AlertCircle
} from 'lucide-react';
import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  verifyAdminPassword,
  fetchAdminDashboardData,
  updateLeadInSheets,
  SHEETS_URL
} from '../lib/sheets';
import { POLOS_MARCINEI } from '../lib/polos';

const SESSION_KEY = 'marcinei_admin_pwd';

export function AdminDashboard() {
  const [password, setPassword] = useState<string>(() => sessionStorage.getItem(SESSION_KEY) || '');
  const [passwordInput, setPasswordInput] = useState('');
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [authError, setAuthError] = useState('');
  const [isCheckingAuth, setIsCheckingAuth] = useState(false);

  const [activeTab, setActiveTab] = useState<'leads' | 'metrics' | 'visits'>('leads');
  const [leads, setLeads] = useState<any[]>([]);
  const [visits, setVisits] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [dataError, setDataError] = useState('');

  // Filtros
  const [searchTerm, setSearchTerm] = useState('');
  const [filterPolo, setFilterPolo] = useState('');
  const [filterStatus, setFilterStatus] = useState('');

  const loadData = async (pwd: string) => {
    setLoading(true);
    setDataError('');
    try {
      const { leads: l, visits: v } = await fetchAdminDashboardData(pwd);
      setLeads(l);
      setVisits(v);
    } catch (err: any) {
      setDataError(err?.message || 'Erro ao carregar dados da planilha');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (password && SHEETS_URL) {
      setIsCheckingAuth(true);
      verifyAdminPassword(password)
        .then(ok => {
          if (ok) {
            setIsAuthenticated(true);
            loadData(password);
          } else {
            sessionStorage.removeItem(SESSION_KEY);
            setPassword('');
          }
        })
        .catch(() => {})
        .finally(() => setIsCheckingAuth(false));
    }
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setIsCheckingAuth(true);
    try {
      const ok = await verifyAdminPassword(passwordInput);
      if (ok) {
        sessionStorage.setItem(SESSION_KEY, passwordInput);
        setPassword(passwordInput);
        setIsAuthenticated(true);
        await loadData(passwordInput);
      } else {
        setAuthError('Senha incorreta.');
      }
    } catch (err: any) {
      setAuthError(err?.message || 'Falha ao validar senha no Google Sheets.');
    } finally {
      setIsCheckingAuth(false);
    }
  };

  const handleLogout = () => {
    sessionStorage.removeItem(SESSION_KEY);
    setPassword('');
    setPasswordInput('');
    setIsAuthenticated(false);
    setLeads([]);
    setVisits([]);
  };

  const handleUpdateLead = async (id: string, updates: { nm_polo?: string; status?: string }) => {
    setLeads(prev => prev.map(l => (l.id === id ? { ...l, ...updates } : l)));
    try {
      await updateLeadInSheets(password, id, updates);
    } catch (err: any) {
      alert('Erro ao atualizar na planilha: ' + (err?.message || err));
    }
  };

  const filteredLeads = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return leads.filter(l => {
      if (filterPolo && String(l.nm_polo || '') !== filterPolo) return false;
      if (filterStatus && String(l.status || 'novo') !== filterStatus) return false;
      if (!q) return true;
      return (
        String(l.nome || '').toLowerCase().includes(q) ||
        String(l.whatsapp || '').toLowerCase().includes(q) ||
        String(l.nm_curso || '').toLowerCase().includes(q) ||
        String(l.nm_polo || '').toLowerCase().includes(q)
      );
    });
  }, [leads, searchTerm, filterPolo, filterStatus]);

  const metrics = useMemo(() => {
    const totalVisits = visits.length;
    const totalLeads = leads.length;
    const conversion = totalVisits > 0 ? ((totalLeads / totalVisits) * 100).toFixed(1) : '0.0';

    const bySource: Record<string, { visits: number; leads: number }> = {};
    visits.forEach(v => {
      const src = v.utm_source || 'direto';
      if (!bySource[src]) bySource[src] = { visits: 0, leads: 0 };
      bySource[src].visits++;
    });
    leads.forEach(l => {
      const src = l.utm_source || 'direto';
      if (!bySource[src]) bySource[src] = { visits: 0, leads: 0 };
      bySource[src].leads++;
    });

    const byPolo: Record<string, number> = {};
    leads.forEach(l => {
      const p = l.nm_polo || 'Não informado';
      byPolo[p] = (byPolo[p] || 0) + 1;
    });

    return { totalVisits, totalLeads, conversion, bySource, byPolo };
  }, [leads, visits]);

  const formatDate = (iso: string) => {
    if (!iso) return '-';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  };

  const exportCSV = () => {
    const headers = ['Data', 'Nome', 'WhatsApp', 'E-mail', 'Curso', 'Polo', '1a Mensalidade', 'Mensalidade', 'Status', 'UTM Source'];
    const rows = filteredLeads.map(l => [
      formatDate(l.created_at),
      l.nome || '',
      l.whatsapp || '',
      l.email || '',
      l.nm_curso || '',
      l.nm_polo || '',
      l.vl_primeira || '',
      l.vl_mensalidade || '',
      l.status || 'novo',
      l.utm_source || ''
    ]);
    const csv = [headers, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `leads_marcinei_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportExcel = () => {
    const ws = XLSX.utils.json_to_sheet(
      filteredLeads.map(l => ({
        Data: formatDate(l.created_at),
        Nome: l.nome || '',
        WhatsApp: l.whatsapp || '',
        Email: l.email || '',
        Curso: l.nm_curso || '',
        Polo: l.nm_polo || '',
        '1a Mensalidade': l.vl_primeira || '',
        Mensalidade: l.vl_mensalidade || '',
        Status: l.status || 'novo',
        Origem: l.utm_source || ''
      }))
    );
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Leads');
    XLSX.writeFile(wb, `leads_marcinei_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const exportPDF = () => {
    const doc = new jsPDF({ orientation: 'landscape' });
    doc.setFontSize(14);
    doc.text('Relatório de Leads - UniCesumar MS (Marcinei)', 14, 15);
    autoTable(doc, {
      startY: 22,
      head: [['Data', 'Nome', 'WhatsApp', 'Curso', 'Polo', 'Status', 'Origem']],
      body: filteredLeads.map(l => [
        formatDate(l.created_at),
        l.nome || '',
        l.whatsapp || '',
        l.nm_curso || '',
        l.nm_polo || '',
        l.status || 'novo',
        l.utm_source || ''
      ])
    });
    doc.save(`leads_marcinei_${new Date().toISOString().slice(0, 10)}.pdf`);
  };

  if (!isAuthenticated) {
    return (
      <div className="min-h-screen bg-[#F4F5F8] flex items-center justify-center p-4 font-sans">
        <div className="bg-white w-full max-w-md rounded-3xl p-8 shadow-xl border border-gray-100">
          <div className="w-14 h-14 bg-[#003B5C]/10 text-[#003B5C] rounded-2xl flex items-center justify-center mx-auto mb-5">
            <Lock size={28} />
          </div>
          <h1 className="text-2xl font-black text-[#003B5C] text-center mb-1">Painel Administrativo</h1>
          <p className="text-sm text-gray-500 text-center mb-6">
            Conectado ao Google Sheets • Rede Marcinei (MS)
          </p>

          {!SHEETS_URL && (
            <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800 flex items-start gap-2">
              <AlertCircle size={16} className="shrink-0 mt-0.5" />
              <span>
                Variável <code>VITE_SHEETS_WEBAPP_URL</code> não configurada. Veja o arquivo <code>GOOGLE_SHEETS_SETUP.md</code>.
              </span>
            </div>
          )}

          {authError && (
            <div className="mb-4 p-3 bg-red-50 border border-red-100 rounded-xl text-xs font-bold text-red-600 text-center">
              {authError}
            </div>
          )}

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-[11px] font-black text-[#003B5C] uppercase tracking-wider mb-1.5">
                Senha de Acesso
              </label>
              <input
                type="password"
                required
                value={passwordInput}
                onChange={e => setPasswordInput(e.target.value)}
                placeholder="Digite a senha do painel"
                className="w-full p-4 bg-slate-50 border border-gray-200 rounded-xl text-sm font-medium outline-none focus:border-[#003B5C]"
              />
            </div>
            <button
              type="submit"
              disabled={isCheckingAuth || !SHEETS_URL}
              className="w-full py-4 bg-[#003B5C] text-white font-black text-sm uppercase tracking-wider rounded-xl hover:bg-[#004b8d] transition-colors disabled:opacity-50"
            >
              {isCheckingAuth ? 'Verificando...' : 'Entrar no Painel'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F4F5F8] text-gray-800 font-sans">
      {/* Header */}
      <header className="bg-[#003B5C] text-white px-6 py-4 shadow-md">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-black tracking-tight">Painel de Leads • Marcinei (MS)</h1>
            <p className="text-xs text-blue-200">Dados sincronizados em tempo real com Google Sheets</p>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => loadData(password)}
              disabled={loading}
              className="px-4 py-2 bg-white/10 hover:bg-white/20 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
              Atualizar
            </button>
            <button
              onClick={handleLogout}
              className="px-4 py-2 bg-red-500/20 hover:bg-red-500/30 text-red-100 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors"
            >
              <LogOut size={14} />
              Sair
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto p-6 space-y-6">
        {dataError && (
          <div className="p-4 bg-red-50 border border-red-200 text-red-700 rounded-2xl text-sm font-medium">
            {dataError}
          </div>
        )}

        {/* Cards resumo */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-white p-6 rounded-2xl border border-gray-100 shadow-sm flex items-center justify-between">
            <div>
              <p className="text-xs font-bold text-gray-400 uppercase tracking-wider">Total de Leads</p>
              <p className="text-3xl font-black text-[#003B5C] mt-1">{metrics.totalLeads}</p>
            </div>
            <div className="w-12 h-12 rounded-2xl bg-blue-50 text-[#003B5C] flex items-center justify-center">
              <Users size={24} />
            </div>
          </div>

          <div className="bg-white p-6 rounded-2xl border border-gray-100 shadow-sm flex items-center justify-between">
            <div>
              <p className="text-xs font-bold text-gray-400 uppercase tracking-wider">Visitas Registradas</p>
              <p className="text-3xl font-black text-[#003B5C] mt-1">{metrics.totalVisits}</p>
            </div>
            <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center">
              <Globe size={24} />
            </div>
          </div>

          <div className="bg-white p-6 rounded-2xl border border-gray-100 shadow-sm flex items-center justify-between">
            <div>
              <p className="text-xs font-bold text-gray-400 uppercase tracking-wider">Conversão</p>
              <p className="text-3xl font-black text-green-600 mt-1">{metrics.conversion}%</p>
            </div>
            <div className="w-12 h-12 rounded-2xl bg-green-50 text-green-600 flex items-center justify-center">
              <TrendingUp size={24} />
            </div>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex gap-2 border-b border-gray-200 pb-2">
          <button
            onClick={() => setActiveTab('leads')}
            className={`px-4 py-2 rounded-xl text-sm font-bold flex items-center gap-2 transition-colors ${
              activeTab === 'leads' ? 'bg-[#003B5C] text-white' : 'bg-white text-gray-600 hover:bg-gray-100'
            }`}
          >
            <Users size={16} /> Leads ({filteredLeads.length})
          </button>
          <button
            onClick={() => setActiveTab('metrics')}
            className={`px-4 py-2 rounded-xl text-sm font-bold flex items-center gap-2 transition-colors ${
              activeTab === 'metrics' ? 'bg-[#003B5C] text-white' : 'bg-white text-gray-600 hover:bg-gray-100'
            }`}
          >
            <BarChart2 size={16} /> Métricas por Polo & Origem
          </button>
          <button
            onClick={() => setActiveTab('visits')}
            className={`px-4 py-2 rounded-xl text-sm font-bold flex items-center gap-2 transition-colors ${
              activeTab === 'visits' ? 'bg-[#003B5C] text-white' : 'bg-white text-gray-600 hover:bg-gray-100'
            }`}
          >
            <Globe size={16} /> Visitas ({visits.length})
          </button>
        </div>

        {/* Tab: Leads */}
        {activeTab === 'leads' && (
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
            <div className="p-4 border-b border-gray-100 flex flex-wrap gap-3 items-center justify-between">
              <div className="flex flex-wrap gap-3 items-center flex-1">
                <div className="relative min-w-[220px] flex-1 max-w-sm">
                  <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={e => setSearchTerm(e.target.value)}
                    placeholder="Buscar nome, WhatsApp, curso..."
                    className="w-full pl-9 pr-4 py-2 bg-slate-50 border border-gray-200 rounded-xl text-sm outline-none focus:border-[#003B5C]"
                  />
                </div>
                <select
                  value={filterPolo}
                  onChange={e => setFilterPolo(e.target.value)}
                  className="px-3 py-2 bg-slate-50 border border-gray-200 rounded-xl text-sm outline-none"
                >
                  <option value="">Todos os Polos</option>
                  {POLOS_MARCINEI.map(p => (
                    <option key={p.idPolo} value={p.nome}>{p.nome}</option>
                  ))}
                </select>
                <select
                  value={filterStatus}
                  onChange={e => setFilterStatus(e.target.value)}
                  className="px-3 py-2 bg-slate-50 border border-gray-200 rounded-xl text-sm outline-none"
                >
                  <option value="">Todos os Status</option>
                  <option value="novo">Novo</option>
                  <option value="em_atendimento">Em Atendimento</option>
                  <option value="matriculado">Matriculado</option>
                  <option value="arquivado">Arquivado</option>
                </select>
              </div>

              <div className="flex items-center gap-2">
                <button onClick={exportCSV} className="px-3 py-2 bg-slate-100 hover:bg-slate-200 rounded-xl text-xs font-bold flex items-center gap-1.5">
                  <Download size={14} /> CSV
                </button>
                <button onClick={exportExcel} className="px-3 py-2 bg-green-50 text-green-700 hover:bg-green-100 rounded-xl text-xs font-bold flex items-center gap-1.5">
                  <FileSpreadsheet size={14} /> Excel
                </button>
                <button onClick={exportPDF} className="px-3 py-2 bg-red-50 text-red-700 hover:bg-red-100 rounded-xl text-xs font-bold flex items-center gap-1.5">
                  <FileText size={14} /> PDF
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-[11px] uppercase font-bold text-gray-500 border-b border-gray-100">
                  <tr>
                    <th className="p-4">Data</th>
                    <th className="p-4">Aluno</th>
                    <th className="p-4">Curso / Valores</th>
                    <th className="p-4">Polo</th>
                    <th className="p-4">Status</th>
                    <th className="p-4">Origem</th>
                    <th className="p-4 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filteredLeads.map(l => {
                    const digits = String(l.whatsapp || '').replace(/\D/g, '');
                    const waHref = digits ? `https://wa.me/${digits.startsWith('55') ? digits : '55' + digits}` : '#';
                    return (
                      <tr key={l.id} className="hover:bg-slate-50/70">
                        <td className="p-4 text-xs text-gray-500 whitespace-nowrap">{formatDate(l.created_at)}</td>
                        <td className="p-4">
                          <div className="font-bold text-[#003B5C]">{l.nome}</div>
                          <div className="text-xs text-gray-500">{l.whatsapp}</div>
                          {l.email && <div className="text-xs text-gray-400">{l.email}</div>}
                        </td>
                        <td className="p-4">
                          <div className="font-semibold text-gray-800">{l.nm_curso || '-'}</div>
                          {(l.vl_primeira || l.vl_mensalidade) && (
                            <div className="text-xs text-gray-500">
                              1ª: R$ {l.vl_primeira || 0} • Demais: R$ {l.vl_mensalidade || 0}
                            </div>
                          )}
                        </td>
                        <td className="p-4">
                          <select
                            value={l.nm_polo || ''}
                            onChange={e => handleUpdateLead(l.id, { nm_polo: e.target.value })}
                            className="px-2 py-1.5 bg-slate-50 border border-gray-200 rounded-lg text-xs font-medium outline-none"
                          >
                            <option value="">Selecionar polo</option>
                            {POLOS_MARCINEI.map(p => (
                              <option key={p.idPolo} value={p.nome}>{p.nome}</option>
                            ))}
                          </select>
                        </td>
                        <td className="p-4">
                          <select
                            value={l.status || 'novo'}
                            onChange={e => handleUpdateLead(l.id, { status: e.target.value })}
                            className="px-2 py-1.5 bg-slate-50 border border-gray-200 rounded-lg text-xs font-bold outline-none"
                          >
                            <option value="novo">Novo</option>
                            <option value="em_atendimento">Em Atendimento</option>
                            <option value="matriculado">Matriculado</option>
                            <option value="arquivado">Arquivado</option>
                          </select>
                        </td>
                        <td className="p-4 text-xs text-gray-500">{l.utm_source || 'direto'}</td>
                        <td className="p-4 text-right">
                          {digits && (
                            <a
                              href={waHref}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#25D366] text-white rounded-lg text-xs font-bold hover:bg-[#20bd5a]"
                            >
                              <MessageCircle size={14} /> WhatsApp
                            </a>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {filteredLeads.length === 0 && (
                    <tr>
                      <td colSpan={7} className="p-8 text-center text-gray-400 text-sm">
                        {loading ? 'Carregando leads da planilha...' : 'Nenhum lead encontrado.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Tab: Metrics */}
        {activeTab === 'metrics' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="bg-white p-6 rounded-2xl border border-gray-100 shadow-sm">
              <h3 className="font-black text-[#003B5C] mb-4 flex items-center gap-2">
                <MapPin size={18} /> Leads por Polo
              </h3>
              <div className="space-y-3">
                {Object.entries(metrics.byPolo).map(([polo, count]) => (
                  <div key={polo} className="flex items-center justify-between text-sm border-b border-gray-50 pb-2">
                    <span className="font-medium text-gray-700">{polo}</span>
                    <span className="font-black text-[#003B5C]">{count}</span>
                  </div>
                ))}
                {Object.keys(metrics.byPolo).length === 0 && (
                  <p className="text-sm text-gray-400">Sem dados ainda.</p>
                )}
              </div>
            </div>

            <div className="bg-white p-6 rounded-2xl border border-gray-100 shadow-sm">
              <h3 className="font-black text-[#003B5C] mb-4 flex items-center gap-2">
                <Globe size={18} /> Origem de Tráfego (UTM Source)
              </h3>
              <div className="space-y-3">
                {(Object.entries(metrics.bySource) as [string, { visits: number; leads: number }][]).map(([src, d]) => (
                  <div key={src} className="flex items-center justify-between text-sm border-b border-gray-50 pb-2">
                    <span className="font-medium text-gray-700">{src}</span>
                    <span className="text-xs font-bold text-gray-500">
                      {d.visits} visitas • <strong className="text-[#003B5C]">{d.leads} leads</strong>
                    </span>
                  </div>
                ))}
                {Object.keys(metrics.bySource).length === 0 && (
                  <p className="text-sm text-gray-400">Sem dados ainda.</p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Tab: Visits */}
        {activeTab === 'visits' && (
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-[11px] uppercase font-bold text-gray-500 border-b border-gray-100">
                <tr>
                  <th className="p-4">Data</th>
                  <th className="p-4">UTM Source</th>
                  <th className="p-4">UTM Medium</th>
                  <th className="p-4">UTM Campaign</th>
                  <th className="p-4">URL</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {visits.slice(0, 100).map((v, i) => (
                  <tr key={v.id || i} className="hover:bg-slate-50/70">
                    <td className="p-4 text-xs text-gray-500 whitespace-nowrap">{formatDate(v.created_at)}</td>
                    <td className="p-4 font-medium">{v.utm_source || 'direto'}</td>
                    <td className="p-4 text-gray-500">{v.utm_medium || '-'}</td>
                    <td className="p-4 text-gray-500">{v.utm_campaign || '-'}</td>
                    <td className="p-4 text-xs text-gray-400 max-w-xs truncate">{v.full_url || '-'}</td>
                  </tr>
                ))}
                {visits.length === 0 && (
                  <tr>
                    <td colSpan={5} className="p-8 text-center text-gray-400 text-sm">
                      Nenhuma visita registrada ainda.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  );
}
