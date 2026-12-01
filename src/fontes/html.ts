/** Utilidades para fontes que leem páginas HTML (InfoJobs, Vagas.com, Catho…). */
import { textoPlano } from '../util/texto.ts';
import type { TipoVaga, VagaColetada } from './fonte.ts';
import { siglaUf } from './fonte.ts';

export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function obterHtml(url: string): Promise<string> {
  for (let tentativa = 1; ; tentativa++) {
    try {
      const r = await fetch(url, {
        headers: { 'user-agent': UA, accept: 'text/html', 'accept-language': 'pt-BR,pt;q=0.9' },
        redirect: 'follow',
        signal: AbortSignal.timeout(25000),
      });
      if (r.status === 404) return '';
      if (r.status === 403) throw Object.assign(new Error(`acesso bloqueado (HTTP 403) em ${new URL(url).host}`), { definitivo: true });
      if (r.status === 429 || r.status >= 500) throw new Error(`HTTP ${r.status}`);
      return await r.text();
    } catch (e) {
      if ((e as { definitivo?: boolean }).definitivo || tentativa >= 3) throw e;
      await esperar(1500 * tentativa);
    }
  }
}

/** "Auxiliar Administrativo" → "auxiliar-administrativo" (sem acentos). */
export function slug(s: string, sep = '-'): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, sep)
    .replace(new RegExp(`^\\${sep}+|\\${sep}+$`, 'g'), '');
}

export function decodificarEntidades(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

export function limparTexto(s: string | null | undefined): string {
  return decodificarEntidades(s ?? '').replace(/\s+/g, ' ').trim();
}

export function tipoPorTexto(t: string | null | undefined): TipoVaga {
  const n = (t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  if (/aprendiz/.test(n)) return 'aprendiz';
  if (/estagi/.test(n)) return 'estagio';
  if (/trainee/.test(n)) return 'trainee';
  if (/\bpj\b|pessoa juridica/.test(n)) return 'pj';
  if (/autonomo|freela/.test(n)) return 'autonomo';
  if (/temporari/.test(n)) return 'temporaria';
  if (/clt|efetiv/.test(n)) return 'efetiva';
  return 'outro';
}

interface JobPosting {
  title?: string;
  description?: string;
  datePosted?: string;
  validThrough?: string;
  employmentType?: string | string[];
  jobLocationType?: string;
  hiringOrganization?: { name?: string };
  jobLocation?: unknown;
  baseSalary?: { currency?: string; value?: { value?: number; minValue?: number; maxValue?: number; unitText?: string } };
}

export function jobPostingDe(html: string): JobPosting | null {
  for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const dado = JSON.parse(m[1]!);
      const lista = Array.isArray(dado) ? dado : dado['@graph'] ?? [dado];
      const jp = lista.find((x: { '@type'?: string }) => x?.['@type'] === 'JobPosting');
      if (jp) return jp;
    } catch {
      /* JSON-LD malformado: tenta o próximo */
    }
  }
  return null;
}

function salarioDe(jp: JobPosting): string | null {
  const v = jp.baseSalary?.value;
  if (!v) return null;
  const fmt = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: jp.baseSalary?.currency ?? 'BRL', maximumFractionDigits: 0 });
  const unidade = v.unitText === 'MONTH' ? '/mês' : v.unitText === 'HOUR' ? '/hora' : v.unitText === 'YEAR' ? '/ano' : '';
  if (v.minValue && v.maxValue && v.minValue !== v.maxValue) return `${fmt(v.minValue)} a ${fmt(v.maxValue)}${unidade}`;
  const unico = v.value ?? v.minValue ?? v.maxValue;
  return unico ? `${fmt(unico)}${unidade}` : null;
}

/** Completa a vaga com o JSON-LD da página de detalhe (descrição completa, empresa, local, salário, regime). */
export async function detalharPorJsonLd(vaga: VagaColetada, esperaMs = 700): Promise<VagaColetada> {
  const html = await obterHtml(vaga.url);
  await esperar(esperaMs);
  const jp = html ? jobPostingDe(html) : null;
  if (!jp) return vaga;
  const locais = (Array.isArray(jp.jobLocation) ? jp.jobLocation : [jp.jobLocation]).filter(Boolean) as { address?: { addressLocality?: string; addressRegion?: string } }[];
  const end = locais[0]?.address;
  const regime = Array.isArray(jp.employmentType) ? jp.employmentType.join(', ') : jp.employmentType ?? null;
  const remoto = /telecommute/i.test(jp.jobLocationType ?? '');
  const tipo = tipoPorTexto(`${regime ?? ''} ${vaga.titulo}`);
  const salario = salarioDe(jp);
  const partes = [
    textoPlano(jp.description ?? ''),
    regime ? `Regime: ${regime}` : '',
    salario ? `Salário: ${salario}` : '',
  ].filter(Boolean);
  return {
    ...vaga,
    descricao: partes.join('\n\n') || vaga.descricao,
    empresa: limparTexto(jp.hiringOrganization?.name) || vaga.empresa,
    cidade: vaga.cidade ?? (end?.addressLocality ? limparTexto(end.addressLocality) : null),
    estado: vaga.estado ?? siglaUf(end?.addressRegion),
    modalidade: remoto ? 'remoto' : vaga.modalidade,
    tipo: tipo !== 'outro' ? tipo : vaga.tipo,
    regime: regime ?? vaga.regime,
    salario: salario ?? vaga.salario,
    publicadaEm: jp.datePosted ?? vaga.publicadaEm,
    prazo: jp.validThrough ?? vaga.prazo,
  };
}
