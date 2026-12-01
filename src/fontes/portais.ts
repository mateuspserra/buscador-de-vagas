/**
 * Fontes de nível B (páginas HTML): InfoJobs, Vagas.com e Catho.
 * A listagem traz título, empresa e local; a descrição completa vem do JSON-LD da página da vaga (detalhar).
 * Esses portais buscam por cidade: sem cidade nas preferências, a fonte não busca nada.
 */
import { parse, type HTMLElement } from 'node-html-parser';
import type { FiltrosBusca, Fonte, VagaColetada } from './fonte.ts';
import { siglaUf } from './fonte.ts';
import { detalharPorJsonLd, esperar, limparTexto, obterHtml, slug, tipoPorTexto } from './html.ts';

export interface Local {
  cidade: string;
  uf: string;
}

abstract class PortalHtml implements Fonte {
  abstract readonly nome: string;
  protected abstract readonly porPagina: number;
  protected abstract urlBusca(termo: string, local: Local, pagina: number): string;
  /** Busca de vagas remotas (home office) no Brasil todo, sem cidade. */
  protected abstract urlRemoto(termo: string, pagina: number): string;
  abstract extrair(html: string): VagaColetada[];
  locais: Local[] = [];
  esperaMs = 900;

  async buscar(f: FiltrosBusca): Promise<VagaColetada[]> {
    const porId = new Map<string, VagaColetada>();
    const paginas = Math.max(1, Math.min(3, Math.ceil(f.limite / this.porPagina)));
    for (const local of this.locais) {
      for (let p = 1; p <= paginas; p++) {
        const html = await obterHtml(this.urlBusca(f.termo, local, p));
        const vagas = html ? this.extrair(html) : [];
        const antes = porId.size;
        for (const v of vagas) porId.set(v.idExterno, v);
        await esperar(this.esperaMs);
        if (vagas.length < this.porPagina * 0.6 || porId.size === antes) break;
      }
    }
    // Vagas remotas do Brasil todo (você aceita remoto de qualquer lugar). A triagem ainda lê a descrição:
    // se ela revelar trabalho presencial/híbrido em outra cidade, a nota cai e a vaga não é enviada.
    if (f.modalidades.includes('remoto')) {
      for (let p = 1; p <= Math.min(2, paginas); p++) {
        const html = await obterHtml(this.urlRemoto(f.termo, p));
        const vagas = html ? this.extrair(html) : [];
        const antes = porId.size;
        for (const v of vagas) if (!porId.has(v.idExterno)) porId.set(v.idExterno, { ...v, modalidade: v.modalidade ?? 'remoto' });
        await esperar(this.esperaMs);
        if (vagas.length < this.porPagina * 0.6 || porId.size === antes) break;
      }
    }
    return [...porId.values()];
  }

  detalhar(v: VagaColetada): Promise<VagaColetada> {
    return detalharPorJsonLd(v, this.esperaMs);
  }
}

function localDeTexto(t: string): { cidade: string | null; estado: string | null } {
  const limpo = limparTexto(t).replace(/^\d+\s+vagas?\s*-\s*/i, '');
  const m = limpo.match(/^([^,/\-–]+?)\s*[-/–]\s*([A-Za-z]{2})\b/);
  if (m) return { cidade: m[1]!.trim(), estado: siglaUf(m[2]) };
  return { cidade: limpo.split(/[,(]/)[0]!.trim() || null, estado: null };
}

const base = (v: Partial<VagaColetada> & Pick<VagaColetada, 'fonte' | 'idExterno' | 'url' | 'titulo'>): VagaColetada => ({
  empresa: 'Empresa confidencial', cidade: null, estado: null, modalidade: null, tipo: tipoPorTexto(v.titulo), regime: null,
  salario: null, descricao: '', publicadaEm: null, prazo: null, ...v,
});

// ------------------------------------------------------------------ InfoJobs

export class FonteInfoJobs extends PortalHtml {
  readonly nome = 'infojobs';
  protected readonly porPagina = 20;

  protected urlBusca(termo: string, l: Local, pagina: number): string {
    const u = `https://www.infojobs.com.br/vagas-de-emprego-${slug(termo, '+')}-em-${slug(l.cidade)},-${l.uf.toLowerCase()}.aspx`;
    return pagina > 1 ? `${u}?page=${pagina}` : u;
  }

  protected urlRemoto(termo: string, pagina: number): string {
    const u = `https://www.infojobs.com.br/vagas-de-emprego-${slug(termo, '+')}-trabalho-home-office.aspx`;
    return pagina > 1 ? `${u}?page=${pagina}` : u;
  }

  extrair(html: string): VagaColetada[] {
    const raiz = parse(html);
    return raiz.querySelectorAll('div.js_vacancyLoad[data-id]').map((card) => {
      const id = card.getAttribute('data-id')!;
      const href = card.getAttribute('data-href') ?? card.querySelector('a[href*="vaga-de-"]')?.getAttribute('href') ?? '';
      const empresa = limparTexto(card.querySelector('a[href*="/empresa-"]')?.text) || 'Empresa confidencial';
      const localEl = card.querySelectorAll('div.mb-8').find((d) => /\s-\s[A-Z]{2}/.test(d.text));
      const { cidade, estado } = localDeTexto((localEl?.text ?? '').split(',')[0] ?? '');
      return base({
        fonte: this.nome, idExterno: id, url: new URL(href, 'https://www.infojobs.com.br').toString(),
        titulo: limparTexto(card.querySelector('.js_vacancyTitle')?.text), empresa, cidade, estado,
        publicadaEm: card.querySelector('.js_date')?.getAttribute('data-value')?.replace(/\//g, '-') ?? null,
      });
    }).filter((v) => v.titulo);
  }
}

// ----------------------------------------------------------------- Vagas.com

export class FonteVagasCom extends PortalHtml {
  readonly nome = 'vagascom';
  protected readonly porPagina = 40;

  protected urlBusca(termo: string, l: Local, pagina: number): string {
    const u = `https://www.vagas.com.br/vagas-de-${slug(termo)}-em-${slug(l.cidade)}`;
    return pagina > 1 ? `${u}?pagina=${pagina}` : u;
  }

  protected urlRemoto(termo: string, pagina: number): string {
    const u = `https://www.vagas.com.br/vagas-de-${slug(termo)}-home-office`;
    return pagina > 1 ? `${u}?pagina=${pagina}` : u;
  }

  extrair(html: string): VagaColetada[] {
    const raiz = parse(html);
    return raiz.querySelectorAll('li.vaga').map((li) => {
      const a = li.querySelector('a.link-detalhes-vaga');
      const localTxt = (li.querySelector('.vaga-local')?.childNodes ?? []).map((n) => (n as HTMLElement).tagName ? '' : n.text).join(' ');
      const { cidade, estado } = localDeTexto(localTxt);
      return base({
        fonte: this.nome, idExterno: a?.getAttribute('data-id-vaga') ?? a?.getAttribute('id') ?? '',
        url: new URL(a?.getAttribute('href') ?? '', 'https://www.vagas.com.br').toString(),
        titulo: limparTexto(a?.getAttribute('title') ?? a?.text), empresa: limparTexto(li.querySelector('.emprVaga')?.text) || 'Empresa confidencial',
        cidade, estado, descricao: limparTexto(li.querySelector('.detalhes')?.text),
      });
    }).filter((v) => v.titulo && v.idExterno);
  }
}

// --------------------------------------------------------------------- Catho

export class FonteCatho extends PortalHtml {
  readonly nome = 'catho';
  protected readonly porPagina = 20;

  protected urlBusca(termo: string, l: Local, pagina: number): string {
    const u = `https://www.catho.com.br/vagas/${slug(termo)}/${slug(l.cidade)}-${l.uf.toLowerCase()}/`;
    return pagina > 1 ? `${u}?page=${pagina}` : u;
  }

  protected urlRemoto(termo: string, pagina: number): string {
    const u = `https://www.catho.com.br/vagas/${slug(termo)}/home-office/`;
    return pagina > 1 ? `${u}?page=${pagina}` : u;
  }

  extrair(html: string): VagaColetada[] {
    const raiz = parse(html);
    return raiz.querySelectorAll('li[data-offer-item]').map((li) => {
      const a = li.querySelector('h2.title_offer a');
      const paragrafos = li.querySelectorAll('article p');
      const pLocal = paragrafos.find((p) => p.querySelector('.i_job_location'));
      const pSalario = paragrafos.find((p) => p.querySelector('.i_salary'));
      const { cidade, estado } = localDeTexto(pLocal?.text ?? '');
      const salario = limparTexto(pSalario?.text);
      return base({
        fonte: this.nome, idExterno: li.getAttribute('data-offer-item') ?? '',
        url: new URL(a?.getAttribute('href') ?? '', 'https://www.catho.com.br').toString(),
        titulo: limparTexto(a?.getAttribute('title') ?? a?.text),
        empresa: limparTexto(paragrafos[0]?.querySelector('span')?.text) || 'Empresa confidencial',
        cidade, estado, salario: salario && !/a combinar/i.test(salario) ? salario : null,
      });
    }).filter((v) => v.titulo && v.idExterno);
  }
}

/** Monta as fontes ativas a partir das preferências. */
export function locaisDasPreferencias(cidades: string[], estados: string[], ufPerfil: string | null): Local[] {
  const uf = (estados[0] ?? ufPerfil ?? '').toUpperCase();
  if (!uf) return [];
  return cidades.map((cidade) => ({ cidade, uf }));
}
