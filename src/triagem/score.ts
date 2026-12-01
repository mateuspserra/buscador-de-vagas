/** Score de compatibilidade com IA, em lotes, com cache por vaga. */
import { z } from 'zod';
import type { Preferencias } from '../config.ts';
import type { VagaColetada } from '../fontes/fonte.ts';
import type { Llm } from '../llm/provider.ts';
import { type Perfil, perfilParaPrompt } from '../perfil/perfil.ts';
import { cortar } from '../util/texto.ts';

export const VERSAO_PROMPT_TRIAGEM = 'triagem-v4';

export const ResumoVaga = z.object({
  o_que_faz: z.array(z.string()).max(5).describe('Principais atividades do dia a dia, frases curtas'),
  requisitos: z.array(z.string()).max(6).describe('Requisitos obrigatórios (escolaridade, experiência, conhecimentos)'),
  diferenciais: z.array(z.string()).max(4).describe('Itens desejáveis, não obrigatórios'),
  beneficios: z.array(z.string()).max(8).describe('Benefícios citados; lista vazia se a vaga não informar'),
  salario: z.string().nullable().describe('Salário ou bolsa, se a vaga informar'),
  local_e_jornada: z.string().nullable().describe('Cidade, modalidade real (pela descrição), horário/escala, se informados'),
});
export type ResumoVaga = z.infer<typeof ResumoVaga>;

export const AvaliacaoIa = z.object({
  ref: z.string().describe('O mesmo "ref" recebido'),
  score: z.number().int().min(0).max(100).describe('Compatibilidade da pessoa com a vaga'),
  motivos: z.array(z.string()).max(3).describe('Até 3 razões curtas para o score'),
  alertas: z.array(z.string()).max(3).describe('Requisitos que a pessoa não cumpre ou riscos, curtos'),
  golpe: z.boolean().describe('true só se houver sinais claros de golpe (cobrança, PIX, kit, promessa de ganho fácil)'),
  golpe_motivo: z.string().nullable(),
  resumo: ResumoVaga.describe('Resumo fiel da vaga, só com o que está escrito nela'),
});
export type AvaliacaoIa = z.infer<typeof AvaliacaoIa>;
const RespostaLote = z.object({ avaliacoes: z.array(AvaliacaoIa) });

export async function avaliarLote(
  vagas: (VagaColetada & { ref: string })[],
  perfil: Perfil,
  pref: Preferencias,
  llm: Llm,
): Promise<Map<string, AvaliacaoIa>> {
  const blocoVagas = vagas
    .map((v) =>
      [
        `<vaga ref="${v.ref}">`,
        `Título: ${v.titulo}`,
        `Empresa: ${v.empresa}`,
        `Modalidade/local: ${v.modalidade ?? '?'} · ${[v.cidade, v.estado].filter(Boolean).join('/') || 'não informado'}`,
        `Tipo: ${v.tipo}`,
        `Descrição: ${cortar(v.descricao, 4500)}`,
        '</vaga>',
      ].join('\n'),
    )
    .join('\n\n');

  const resposta = await llm.completar({
    tarefa: 'triagem',
    versao: VERSAO_PROMPT_TRIAGEM,
    schema: RespostaLote,
    instrucoes: [
      'Avalie a compatibilidade da pessoa abaixo com cada vaga.',
      'Critérios, em ordem de peso: (1) cargo e senioridade; (2) requisitos obrigatórios atendidos;',
      '(3) tecnologias e domínio; (4) idioma exigido; (5) preferências de modalidade e regime.',
      'Escala: 90+ encaixe quase perfeito · 75–89 forte · 60–74 razoável, com lacunas · 40–59 fraco · <40 não combina.',
      'Requisito obrigatório claramente não atendido limita o score a 59. Senioridade dois níveis acima ou abaixo limita a 49.',
      'LOCAL: a modalidade informada pelo site pode estar errada. Leia a descrição: se ela indicar trabalho híbrido ou presencial',
      '(ex.: "trabalho híbrido", endereço do escritório, "dias no escritório") numa cidade fora das cidades aceitas pela pessoa,',
      'trate como incompatível de local: inclua um alerta citando a cidade e limite o score a 55.',
      'Seja objetivo; não exagere a compatibilidade.',
      'Em "resumo", descreva a vaga para a pessoa decidir se quer se candidatar: copie só o que a vaga diz, sem completar com suposições.',
      '',
      '<pessoa>',
      perfilParaPrompt(perfil),
      `Cargos que busca: ${pref.cargos_alvo.join(', ')}`,
      `Regimes aceitos: ${pref.regime.join(', ') || 'qualquer'} · Modalidades: ${pref.localizacao.modalidades.join(', ')}`,
      `Cidades aceitas (híbrido/presencial): ${pref.localizacao.cidades.join(', ') || 'qualquer uma do estado'}`,
      '</pessoa>',
      '',
      blocoVagas,
      '',
      `Devolva exatamente ${vagas.length} avaliações, uma por "ref".`,
    ].join('\n'),
  });

  const porRef = new Map<string, AvaliacaoIa>();
  for (const a of resposta.avaliacoes) porRef.set(a.ref, a);
  return porRef;
}
