/**
 * Fonte Gupy — nível A (JSON público do portal).
 * Endpoint: https://portal.gupy.io/api/job-search/jobs?jobName=&limit=&offset=&workplaceType=&state=
 * O portal devolve no máximo 100 resultados por consulta; por isso a busca é fatiada
 * por modalidade remota e por estado.
 */
import type { Modalidade } from '../config.ts';
import { textoPlano } from '../util/texto.ts';
import { type FiltrosBusca, type Fonte, type TipoVaga, type VagaColetada, siglaUf, UFS } from './fonte.ts';

const BASE = 'https://portal.gupy.io/api/job-search/jobs';
const MAX_POR_CONSULTA = 100;

interface VagaGupy {
  id: number;
  name: string;
  description?: string;
  careerPageName?: string;
  type?: string;
  publishedDate?: string;
  applicationDeadline?: string | null;
  workplaceType?: string;
  city?: string;
  state?: string;
  jobUrl: string;
  disabilities?: boolean;
}

const TIPOS: Record<string, TipoVaga> = {
  vacancy_type_effective: 'efetiva',
  vacancy_legal_entity: 'pj',
  vacancy_type_temporary: 'temporaria',
  vacancy_type_outsource: 'terceirizada',
  vacancy_type_autonomous: 'autonomo',
  vacancy_type_associate: 'outro',
  vacancy_type_talent_pool: 'banco_de_talentos',
  vacancy_type_internship: 'estagio',
  vacancy_type_apprentice: 'aprendiz',
  vacancy_type_young_apprentice: 'aprendiz',
  vacancy_type_trainee: 'trainee',
};

const MODALIDADES: Record<string, Modalidade> = { remote: 'remoto', hybrid: 'hibrido', 'on-site': 'presencial' };

export function normalizarVagaGupy(v: VagaGupy): VagaColetada {
  const tipo = TIPOS[v.type ?? ''] ?? 'outro';
  return {
    fonte: 'gupy',
    idExterno: String(v.id),
    url: v.jobUrl,
    titulo: v.name.trim(),
    empresa: (v.careerPageName ?? '').trim() || 'Empresa confidencial',
    cidade: v.city?.trim() || null,
    estado: siglaUf(v.state),
    modalidade: MODALIDADES[v.workplaceType ?? ''] ?? null,
    tipo,
    regime: tipo === 'pj' || tipo === 'autonomo' ? 'PJ' : tipo === 'efetiva' || tipo === 'temporaria' || tipo === 'terceirizada' ? 'CLT' : null,
    salario: null,
    descricao: textoPlano(v.description),
    publicadaEm: v.publishedDate ?? null,
    prazo: v.applicationDeadline ?? null,
    aceitaPcd: v.disabilities,
  };
}

export class FonteGupy implements Fonte {
  readonly nome = 'gupy';
  private esperaMs: number;

  constructor(esperaMs = 600) {
    this.esperaMs = esperaMs;
  }

  async buscar(f: FiltrosBusca): Promise<VagaColetada[]> {
    const consultas: Record<string, string>[] = [];
    const querPresencialOuHibrido = f.modalidades.some((m) => m !== 'remoto');
    if (f.modalidades.includes('remoto')) consultas.push({ workplaceType: 'remote' });
    if (querPresencialOuHibrido) {
      if (f.estados.length) for (const uf of f.estados) consultas.push({ state: UFS[uf.toUpperCase()] ?? uf });
      else consultas.push({});
    }

    const porId = new Map<string, VagaColetada>();
    for (const extra of consultas) {
      for (let offset = 0; offset < Math.min(f.limite, MAX_POR_CONSULTA); offset += 50) {
        const limite = Math.min(50, f.limite - offset);
        const params = new URLSearchParams({ jobName: f.termo, limit: String(limite), offset: String(offset), ...extra });
        const dados = await this.obter(`${BASE}?${params}`);
        for (const v of dados.data) {
          // Páginas de empresas desativadas vêm com endereço inválido (ex.: "spark&984&inactive.gupy.io").
          if (!/^https:\/\/[a-z0-9-]+\.gupy\.io\//i.test(v.jobUrl ?? '')) continue;
          const n = normalizarVagaGupy(v);
          porId.set(n.idExterno, n);
        }
        if (dados.data.length < limite || offset + limite >= dados.pagination.total) break;
        await esperar(this.esperaMs);
      }
      await esperar(this.esperaMs);
    }
    return [...porId.values()];
  }

  /** Lê a página da vaga (__NEXT_DATA__) e junta descrição, atribuições, requisitos, informações adicionais e etapas. */
  async detalhar(vaga: VagaColetada): Promise<VagaColetada> {
    const r = await fetch(vaga.url, { headers: { 'user-agent': 'Mozilla/5.0 (job-agent)', accept: 'text/html' } });
    if (!r.ok) throw new Error(`HTTP ${r.status} ao abrir a vaga`);
    const html = await r.text();
    const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    const job = m ? JSON.parse(m[1]!)?.props?.pageProps?.job : null;
    if (!job) return vaga;
    const secoes: [string, unknown][] = [
      ['Descrição', job.description],
      ['Responsabilidades e atribuições', job.responsibilities],
      ['Requisitos e qualificações', job.prerequisites],
      ['Informações adicionais', job.relevantExperiences],
    ];
    const etapas = Array.isArray(job.jobSteps)
      ? job.jobSteps.map((s: any) => s?.name ?? s?.title ?? s?.type).filter(Boolean).join(', ')
      : '';
    const descricao = [
      ...secoes.filter(([, v]) => typeof v === 'string' && v.trim()).map(([t, v]) => `${t}:\n${textoPlano(v as string)}`),
      etapas ? `Etapas do processo: ${etapas}` : '',
      job.addressCity ? `Endereço: ${[job.addressLine, job.addressCity, job.addressState].filter(Boolean).join(', ')}` : '',
    ].filter(Boolean).join('\n\n');
    await esperar(this.esperaMs);
    return { ...vaga, descricao: descricao || vaga.descricao, prazo: job.registerEndDate ?? vaga.prazo };
  }

  private async obter(url: string): Promise<{ data: VagaGupy[]; pagination: { total: number } }> {
    for (let tentativa = 1; ; tentativa++) {
      try {
        const r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (job-agent)' } });
        if (r.status === 429 || r.status >= 500) throw new Error(`HTTP ${r.status}`);
        if (!r.ok) throw Object.assign(new Error(`Gupy respondeu HTTP ${r.status} para ${url}`), { definitivo: true });
        const j = (await r.json()) as { data?: VagaGupy[]; pagination?: { total: number } };
        return { data: j.data ?? [], pagination: j.pagination ?? { total: 0 } };
      } catch (e) {
        if ((e as { definitivo?: boolean }).definitivo || tentativa >= 3) throw e;
        await esperar(1500 * tentativa);
      }
    }
  }
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));
