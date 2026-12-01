/**
 * LinkedIn: busca pela listagem pública de vagas (sem login, sem usar a sua conta).
 * - Listagem: /jobs-guest/jobs/api/seeMoreJobPostings/search (HTML com cartões de vaga).
 * - Detalhe: página pública da vaga (descrição, nível e tipo de emprego).
 * O LinkedIn limita acessos (HTTP 429): com isso, a fonte para de pedir detalhes até a próxima rodada.
 * A busca já cobre um raio em volta da cidade, então só a primeira cidade das preferências é usada.
 */
import { parse } from 'node-html-parser';
import type { FiltrosBusca, Fonte, VagaColetada } from './fonte.ts';
import { UFS, siglaUf } from './fonte.ts';
import { decodificarEntidades, esperar, limparTexto, tipoPorTexto, UA } from './html.ts';
import type { Local } from './portais.ts';

const BASE = 'https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search';

export function extrairVagasLinkedin(html: string): VagaColetada[] {
  return parse(html)
    .querySelectorAll('[data-entity-urn^="urn:li:jobPosting:"]')
    .map((card) => {
      const id = card.getAttribute('data-entity-urn')!.split(':').pop()!;
      const local = limparTexto(card.querySelector('.job-search-card__location')?.text);
      const [cidade, uf] = local.split(',').map((s) => s.trim());
      const titulo = limparTexto(card.querySelector('.base-search-card__title')?.text);
      const vaga: VagaColetada = {
        fonte: 'linkedin',
        idExterno: id,
        url: `https://br.linkedin.com/jobs/view/${id}`,
        titulo,
        empresa: limparTexto(card.querySelector('.base-search-card__subtitle')?.text) || 'Empresa confidencial',
        cidade: cidade || null,
        estado: siglaUf(uf) ?? null,
        modalidade: /remot/i.test(local) ? 'remoto' : null,
        tipo: tipoPorTexto(titulo),
        regime: null,
        salario: limparTexto(card.querySelector('.job-search-card__salary-info')?.text) || null,
        descricao: '',
        publicadaEm: card.querySelector('time')?.getAttribute('datetime') ?? null,
        prazo: null,
      };
      return vaga;
    })
    .filter((v) => v.titulo && v.idExterno);
}

/** HTML de descrição → texto, mantendo as quebras de linha. */
export function textoComParagrafos(html: string): string {
  return decodificarEntidades(html.replace(/<br\s*\/?>|<\/(p|li|div|h\d)>/gi, '\n').replace(/<li[^>]*>/gi, '• ').replace(/<[^>]+>/g, ''))
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

/** Descrição e critérios da página pública da vaga. */
export function detalheLinkedin(html: string): { descricao: string; criterios: Record<string, string> } {
  const raiz = parse(html);
  const marcacao = raiz.querySelector('.show-more-less-html__markup');
  const descricao = marcacao ? textoComParagrafos(marcacao.innerHTML) : '';
  const criterios: Record<string, string> = {};
  for (const item of raiz.querySelectorAll('.description__job-criteria-item')) {
    const k = limparTexto(item.querySelector('.description__job-criteria-subheader')?.text);
    const v = limparTexto(item.querySelector('.description__job-criteria-text')?.text);
    if (k && v) criterios[k] = v;
  }
  return { descricao, criterios };
}

export class FonteLinkedin implements Fonte {
  readonly nome = 'linkedin';
  locais: Local[] = [];
  esperaMs = 2500;
  /** Depois de um HTTP 429, não pede mais nada ao LinkedIn até este horário. */
  private bloqueadoAte = 0;

  private async obter(url: string): Promise<string | null> {
    if (Date.now() < this.bloqueadoAte) return null;
    const r = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'pt-BR,pt;q=0.9' }, signal: AbortSignal.timeout(25000) }).catch(() => null);
    await esperar(this.esperaMs);
    if (!r) return null;
    if (r.status === 429 || r.status === 999) {
      this.bloqueadoAte = Date.now() + 30 * 60_000;
      return null;
    }
    return r.ok ? r.text() : null;
  }

  async buscar(f: FiltrosBusca): Promise<VagaColetada[]> {
    const local = this.locais[0];
    if (!local) return [];
    const onde = `${local.cidade}, ${UFS[local.uf] ?? local.uf}, Brasil`;
    const porId = new Map<string, VagaColetada>();
    // Região configurada (qualquer modalidade) e, se você aceita remoto, vagas remotas do Brasil todo (f_WT=2).
    const base = [{ onde, extra: '', remoto: false }];
    if (f.modalidades.includes('remoto')) base.push({ onde: 'Brazil', extra: '&geoId=106057199&f_WT=2', remoto: true }); // geoId do Brasil
    // f_TPR=r2592000: últimos 30 dias. Antes, as dos últimos dias (recentesDias), mais novas primeiro (sortBy=DD).
    const consultas = [
      ...(f.recentesDias ? base.map((c) => ({ ...c, tpr: `r${f.recentesDias! * 86400}&sortBy=DD`, max: 30 })) : []),
      ...base.map((c) => ({ ...c, tpr: 'r2592000', max: c.remoto ? 30 : 50 })),
    ];
    for (const c of consultas) {
      for (let inicio = 0; inicio < Math.min(f.limite, c.max); inicio += 10) {
        const url = `${BASE}?keywords=${encodeURIComponent(f.termo)}&location=${encodeURIComponent(c.onde)}&f_TPR=${c.tpr}${c.extra}&start=${inicio}`;
        const html = await this.obter(url);
        const vagas = html ? extrairVagasLinkedin(html) : [];
        const antes = porId.size;
        for (const v of vagas) if (!porId.has(v.idExterno)) porId.set(v.idExterno, c.remoto ? { ...v, modalidade: 'remoto' } : v);
        if (vagas.length < 10 || porId.size === antes) break;
      }
    }
    return [...porId.values()];
  }

  async detalhar(v: VagaColetada): Promise<VagaColetada> {
    const html = await this.obter(v.url);
    if (!html) return v;
    const { descricao, criterios } = detalheLinkedin(html);
    const tipoEmprego = criterios['Tipo de emprego'] ?? criterios['Employment type'] ?? null;
    const nivel = criterios['Nível de experiência'] ?? criterios['Seniority level'] ?? null;
    const extra = [nivel && `Nível: ${nivel}`, tipoEmprego && `Tipo de emprego: ${tipoEmprego}`].filter(Boolean).join('\n');
    return {
      ...v,
      descricao: [descricao, extra].filter(Boolean).join('\n\n') || v.descricao,
      regime: tipoEmprego ?? v.regime,
      tipo: /est[aá]gio|internship/i.test(tipoEmprego ?? '') ? 'estagio' : /tempor/i.test(tipoEmprego ?? '') ? 'temporaria' : v.tipo,
    };
  }
}
