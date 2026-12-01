import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { z } from 'zod';

/** Pasta do código. */
export const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Pasta de config/ e data/ (JOB_AGENT_HOME permite rodar com outro conjunto de dados, ex.: testes). */
const BASE = process.env.JOB_AGENT_HOME ? path.resolve(process.env.JOB_AGENT_HOME) : RAIZ;
export const PASTAS = {
  config: path.join(BASE, 'config'),
  data: path.join(BASE, 'data'),
  sandboxLlm: path.join(BASE, 'data', 'llm-sandbox'),
  auditoria: path.join(BASE, 'data', 'auditoria'),
};
export const ARQUIVOS = {
  perfil: path.join(PASTAS.config, 'perfil.json'),
  preferencias: path.join(PASTAS.config, 'preferencias.yaml'),
  db: path.join(PASTAS.data, 'jobs.db'),
  pausa: path.join(PASTAS.data, 'PAUSADO'),
  buscaPausada: path.join(PASTAS.data, 'BUSCA_PAUSADA'),
};

export function estaPausado(): boolean {
  return fs.existsSync(ARQUIVOS.pausa);
}

/** Busca pausada: o agendamento não roda novas buscas. */
export function buscaPausada(): boolean {
  return fs.existsSync(ARQUIVOS.buscaPausada);
}

export function definirBuscaPausada(pausar: boolean): void {
  if (pausar) {
    fs.mkdirSync(PASTAS.data, { recursive: true });
    fs.writeFileSync(ARQUIVOS.buscaPausada, new Date().toISOString());
  } else if (fs.existsSync(ARQUIVOS.buscaPausada)) {
    fs.unlinkSync(ARQUIVOS.buscaPausada);
  }
}

export function definirPausa(pausar: boolean): void {
  if (pausar) {
    fs.mkdirSync(PASTAS.data, { recursive: true });
    fs.writeFileSync(ARQUIVOS.pausa, new Date().toISOString());
  } else if (fs.existsSync(ARQUIVOS.pausa)) {
    fs.unlinkSync(ARQUIVOS.pausa);
  }
}

export const Modalidade = z.enum(['remoto', 'hibrido', 'presencial']);
export type Modalidade = z.infer<typeof Modalidade>;

export const Preferencias = z.object({
  cargos_alvo: z.array(z.string()).min(1),
  palavras_chave: z.array(z.string()).default([]),
  palavras_excluir: z.array(z.string()).default([]),
  localizacao: z
    .object({
      modalidades: z.array(Modalidade).default(['remoto', 'hibrido', 'presencial']),
      estados: z.array(z.string()).default([]),
      cidades: z.array(z.string()).default([]),
    })
    .default({ modalidades: ['remoto', 'hibrido', 'presencial'], estados: [], cidades: [] }),
  regime: z.array(z.string()).default([]),
  salario_minimo: z.number().nullable().default(null),
  empresas_bloqueadas: z.array(z.string()).default([]),
  /** Empresas em que só interessam vagas da área de TI. */
  empresas_somente_ti: z.array(z.string()).default([]),
  incluir_banco_de_talentos: z.boolean().default(false),
  fontes: z.array(z.enum(['gupy', 'linkedin', 'infojobs', 'vagascom', 'catho', 'solides', 'recrutei'])).default(['gupy', 'linkedin', 'infojobs', 'vagascom', 'catho', 'recrutei']),
  triagem: z
    .object({
      vagas_por_cargo: z.number().int().positive().default(60),
      /** Busca extra só com as vagas publicadas nos últimos N dias (mais novas primeiro); elas vão antes para a IA. */
      recentes_dias: z.number().int().min(0).default(3),
      max_avaliar_ia: z.number().int().nonnegative().default(30),
      lote_ia: z.number().int().positive().default(6),
      score_revisar: z.number().min(0).max(100).default(60),
      score_aplicar: z.number().min(0).max(100).default(80),
      repeticao: z
        .object({ max_por_empresa: z.number().int().positive().default(2), janela_dias: z.number().int().positive().default(30) })
        .default({ max_por_empresa: 2, janela_dias: 30 }),
    })
    .default({ vagas_por_cargo: 60, recentes_dias: 3, max_avaliar_ia: 30, lote_ia: 6, score_revisar: 60, score_aplicar: 80, repeticao: { max_por_empresa: 2, janela_dias: 30 } }),
  llm: z
    .object({
      executavel: z.string().default('auto'),
      modelo_rapido: z.string().default('gemini-4-hydrogen'),
      nivel_rapido: z.string().default('low'),
      modelo_forte: z.string().default('gemini-4-neon'),
      nivel_forte: z.string().default('medium'),
      orcamento_diario: z.number().int().positive().default(150),
      timeout_segundos: z.number().int().positive().default(180),
    })
    .default({
      executavel: 'auto', modelo_rapido: 'gemini-4-hydrogen', nivel_rapido: 'low', modelo_forte: 'gemini-4-neon',
      nivel_forte: 'medium', orcamento_diario: 150, timeout_segundos: 180,
    }),
});
export type Preferencias = z.infer<typeof Preferencias>;

export function garantirPastas(): void {
  for (const p of [PASTAS.config, PASTAS.data, PASTAS.sandboxLlm, PASTAS.auditoria]) fs.mkdirSync(p, { recursive: true });
}

export function carregarPreferencias(): Preferencias {
  if (!fs.existsSync(ARQUIVOS.preferencias)) {
    throw new Error(
      `Arquivo ${path.relative(RAIZ, ARQUIVOS.preferencias)} não encontrado. Copie config/preferencias.exemplo.yaml para config/preferencias.yaml.`,
    );
  }
  const bruto = YAML.parse(fs.readFileSync(ARQUIVOS.preferencias, 'utf8')) ?? {};
  const r = Preferencias.safeParse(bruto);
  if (!r.success) throw new Error(`preferencias.yaml inválido:\n${z.prettifyError(r.error)}`);
  return r.data;
}

/** Valores padrão do LLM quando ainda não existe preferencias.yaml (ex.: na importação do perfil). */
export function preferenciasLlm(): Preferencias['llm'] {
  try {
    return carregarPreferencias().llm;
  } catch {
    return Preferencias.shape.llm.parse(undefined);
  }
}
