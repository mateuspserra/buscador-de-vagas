/**
 * Plataformas brasileiras de recrutamento (Fase 3d), escolhidas no levantamento de 28/11/2026:
 *  - Sólides: API JSON pública da busca (a mesma que a página usa), sem bloqueio. Termo + local, e remoto no Brasil todo.
 *  - Recrutei: páginas públicas por cidade e de vagas remotas (HTML). A busca por palavra (?keyword=) é proibida
 *    a robôs no robots.txt, então o sistema baixa as páginas por local e filtra o título aqui.
 * Ficaram de fora: InHire (não tem busca geral, só página por empresa) e Abler (a busca tem proteção anti-robô).
 */
import { parse } from 'node-html-parser';
import type { FiltrosBusca, Fonte, VagaColetada } from './fonte.ts';
import { siglaUf } from './fonte.ts';
import { decodificarEntidades, detalharPorJsonLd, esperar, limparTexto, obterHtml, slug, tipoPorTexto, UA } from './html.ts';
import type { Local } from './portais.ts';
import { normalizar } from '../util/texto.ts';

/** O título tem alguma palavra importante do termo buscado? (as duas buscas são "soltas" e trazem muita coisa sem relação) */
export function tituloCombina(titulo: string, termo: string): boolean {
  const t = normalizar(titulo);
  const palavras = normalizar(termo).split(/[^a-z0-9]+/).filter((p) => p.length >= 4 || p === 'ti');
  return palavras.some((p) => (p === 'ti' ? /\bti\b/.test(t) : t.includes(p)));
}

const modalidadeDe = (s: string | null | undefined): VagaColetada['modalidade'] =>
  /remot|home ?office/i.test(s ?? '') ? 'remoto' : /h[ií]brid/i.test(s ?? '') ? 'hibrido' : /presencial/i.test(s ?? '') ? 'presencial' : null;

const textoDeHtml = (html: string) =>
  decodificarEntidades(html.replace(/<br\s*\/?>|<\/(p|li|div|h\d)>/gi, '\n').replace(/<li[^>]*>/gi, '• ').replace(/<[^>]+>/g, ''))
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');

// ------------------------------------------------------------------ Sólides

interface VagaSolides {
  id: number | string;
  title: string;
  companyName?: string;
  city?: { name?: string } | null;
  state?: { code?: string } | null;
  jobType?: string;
  createdAt?: string;
  description?: string;
  slug?: string | null;
  publishers?: { rhgestor?: { redirectUrl?: string } } | null;
}

export function vagaDeSolides(v: VagaSolides): VagaColetada | null {
  const titulo = limparTexto(v.title);
  if (!v.id || !titulo) return null;
  const numerico = /^\d+$/.test(String(v.id));
  // O campo redirectLink vem quebrado; o endereço da vaga é montado assim (levantamento de 28/11/2026).
  const url = numerico
    ? v.slug ? `https://${v.slug}.vagas.solides.com.br/vaga/${v.id}` : `https://vagas.solides.com.br/vaga/${v.id}`
    : v.publishers?.rhgestor?.redirectUrl ?? null;
  if (!url) return null;
  return {
    fonte: 'solides',
    idExterno: String(v.id),
    url,
    titulo,
    empresa: limparTexto(v.companyName) || 'Empresa confidencial',
    cidade: limparTexto(v.city?.name) || null,
    estado: siglaUf(v.state?.code) ?? null,
    modalidade: modalidadeDe(v.jobType),
    tipo: tipoPorTexto(titulo),
    regime: null,
    salario: null,
    descricao: textoDeHtml(v.description ?? ''),
    publicadaEm: v.createdAt ?? null,
    prazo: null,
  };
}

export class FonteSolides implements Fonte {
  readonly nome = 'solides';
  locais: Local[] = [];
  esperaMs = 1500;

  private async pagina(params: Record<string, string>): Promise<VagaSolides[]> {
    const r = await fetch(`https://vagas.solides.com.br/api/vacancies?${new URLSearchParams(params)}`, {
      headers: { 'user-agent': UA, accept: 'application/json' },
      signal: AbortSignal.timeout(25000),
    }).catch(() => null);
    await esperar(this.esperaMs);
    if (!r?.ok) return [];
    const j = (await r.json().catch(() => null)) as { data?: VagaSolides[] } | null;
    return j?.data ?? [];
  }

  async buscar(f: FiltrosBusca): Promise<VagaColetada[]> {
    const consultas: Record<string, string>[] = [];
    const local = this.locais[0];
    if (local) consultas.push({ title: f.termo, locations: `${local.cidade} - ${local.uf}` });
    if (f.modalidades.includes('remoto')) consultas.push({ title: f.termo, jobsType: 'remoto' }); // remoto no Brasil todo
    const porId = new Map<string, VagaColetada>();
    for (const c of consultas) {
      for (let page = 1; page <= 2; page++) {
        // take acima de 20 faz a API responder 500.
        const itens = await this.pagina({ page: String(page), take: '20', ...c });
        for (const it of itens) {
          const v = vagaDeSolides(it);
          if (v && tituloCombina(v.titulo, f.termo) && !porId.has(v.idExterno)) porId.set(v.idExterno, v);
        }
        if (itens.length < 20) break;
      }
    }
    return [...porId.values()];
  }
}

// ------------------------------------------------------------------ Recrutei

export function extrairVagasRecrutei(html: string): VagaColetada[] {
  return parse(html)
    .querySelectorAll('article.d2-jobrow')
    .map((card) => {
      const a = card.querySelector('h3.d2-jobrow__title a');
      const href = (a?.getAttribute('href') ?? '').replace(/\?.*$/, '');
      const id = href.match(/\/vaga\/[^/]+\/(\d+)-/)?.[1] ?? '';
      const titulo = limparTexto(a?.text);
      const meta = limparTexto(card.querySelector('p.d2-jobrow__meta')?.text);
      const [empresa, onde] = meta.split(' · ');
      const [cidade, uf] = (onde ?? '').split(',').map((s) => s.trim());
      const badges = card.querySelectorAll('.d2-badge').map((b) => limparTexto(b.text));
      const remoto = badges.some((b) => /remoto/i.test(b)) || /^brasil$/i.test(onde ?? '');
      const vaga: VagaColetada = {
        fonte: 'recrutei',
        idExterno: id,
        url: href,
        titulo,
        empresa: limparTexto(empresa) || 'Empresa confidencial',
        cidade: remoto && /^brasil$/i.test(cidade ?? '') ? null : cidade || null,
        estado: siglaUf(uf) ?? null,
        modalidade: remoto ? 'remoto' : badges.some((b) => /h[ií]brid/i.test(b)) ? 'hibrido' : badges.some((b) => /presencial/i.test(b)) ? 'presencial' : null,
        tipo: badges.some((b) => /est[aá]gio/i.test(b)) ? 'estagio' : tipoPorTexto(titulo),
        regime: badges.filter((b) => /clt|pj|est[aá]gio|tempor|freela|aprendiz/i.test(b)).join(', ') || null,
        salario: limparTexto(card.querySelector('.d2-jobrow__salary')?.text) || null,
        descricao: '',
        publicadaEm: null,
        prazo: null,
      };
      return vaga;
    })
    .filter((v) => v.idExterno && v.titulo && v.url);
}

export class FonteRecrutei implements Fonte {
  readonly nome = 'recrutei';
  locais: Local[] = [];
  esperaMs = 1500;
  /** As páginas não dependem do termo: baixa uma vez por rodada e filtra o título para cada cargo. */
  private cache: { em: number; vagas: VagaColetada[] } | null = null;

  private async todas(remoto: boolean): Promise<VagaColetada[]> {
    if (this.cache && Date.now() - this.cache.em < 30 * 60_000) return this.cache.vagas;
    const bases: string[] = [];
    const local = this.locais[0];
    if (local) bases.push(`https://empregos.recrutei.com.br/vagas/em/${slug(local.cidade)}-${local.uf.toLowerCase()}`);
    if (remoto) bases.push('https://empregos.recrutei.com.br/vagas-de-trabalho-remoto-home-office');
    const porId = new Map<string, VagaColetada>();
    for (const base of bases) {
      for (let page = 1; page <= 4; page++) {
        const html = await obterHtml(page > 1 ? `${base}?page=${page}` : base).catch(() => '');
        await esperar(this.esperaMs);
        const vagas = html ? extrairVagasRecrutei(html) : [];
        const antes = porId.size;
        for (const v of vagas) if (!porId.has(v.idExterno)) porId.set(v.idExterno, v);
        if (vagas.length < 8 || porId.size === antes) break;
      }
    }
    this.cache = { em: Date.now(), vagas: [...porId.values()] };
    return this.cache.vagas;
  }

  async buscar(f: FiltrosBusca): Promise<VagaColetada[]> {
    return (await this.todas(f.modalidades.includes('remoto'))).filter((v) => tituloCombina(v.titulo, f.termo));
  }

  /** A página da vaga tem JSON-LD JobPosting (descrição completa e data). */
  detalhar(v: VagaColetada): Promise<VagaColetada> {
    return detalharPorJsonLd(v, this.esperaMs);
  }
}
