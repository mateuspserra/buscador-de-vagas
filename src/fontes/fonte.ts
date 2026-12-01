import type { Modalidade } from '../config.ts';

export type TipoVaga =
  | 'efetiva'
  | 'pj'
  | 'temporaria'
  | 'terceirizada'
  | 'autonomo'
  | 'banco_de_talentos'
  | 'estagio'
  | 'aprendiz'
  | 'trainee'
  | 'outro';

/** Vaga normalizada, igual para todas as fontes. */
export interface VagaColetada {
  fonte: string;
  idExterno: string;
  url: string;
  titulo: string;
  empresa: string;
  cidade: string | null;
  estado: string | null; // sigla da UF quando conhecida
  modalidade: Modalidade | null;
  tipo: TipoVaga;
  regime: string | null;
  salario: string | null;
  descricao: string;
  publicadaEm: string | null;
  prazo: string | null;
  aceitaPcd?: boolean;
  /** Contatos de candidatura fora do site (notícias, Instagram, WhatsApp, BNE). */
  contatoEmail?: string | null;
  contatoWhatsapp?: string | null;
  /** Link para se candidatar quando a página da vaga não é o formulário (ex.: notícia que aponta para a Gupy). */
  linkCandidatura?: string | null;
}

export interface FiltrosBusca {
  termo: string;
  modalidades: Modalidade[];
  estados: string[]; // siglas
  limite: number;
  /** Também busca à parte as vagas publicadas nos últimos N dias, mais novas primeiro (0 = não). */
  recentesDias?: number;
}

export interface Fonte {
  readonly nome: string;
  buscar(filtros: FiltrosBusca): Promise<VagaColetada[]>;
  /** Busca a descrição completa da vaga (a listagem costuma trazer só um trecho). */
  detalhar?(vaga: VagaColetada): Promise<VagaColetada>;
}

export const UFS: Record<string, string> = {
  AC: 'Acre', AL: 'Alagoas', AP: 'Amapá', AM: 'Amazonas', BA: 'Bahia', CE: 'Ceará', DF: 'Distrito Federal',
  ES: 'Espírito Santo', GO: 'Goiás', MA: 'Maranhão', MT: 'Mato Grosso', MS: 'Mato Grosso do Sul', MG: 'Minas Gerais',
  PA: 'Pará', PB: 'Paraíba', PR: 'Paraná', PE: 'Pernambuco', PI: 'Piauí', RJ: 'Rio de Janeiro', RN: 'Rio Grande do Norte',
  RS: 'Rio Grande do Sul', RO: 'Rondônia', RR: 'Roraima', SC: 'Santa Catarina', SP: 'São Paulo', SE: 'Sergipe', TO: 'Tocantins',
};

export function siglaUf(nomeOuSigla: string | null | undefined): string | null {
  if (!nomeOuSigla) return null;
  const s = nomeOuSigla.trim();
  if (s.toUpperCase() in UFS) return s.toUpperCase();
  const n = s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  for (const [sigla, nome] of Object.entries(UFS)) {
    if (nome.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase() === n) return sigla;
  }
  return null;
}
