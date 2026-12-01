import fs from 'node:fs';
import { z } from 'zod';
import { ARQUIVOS } from '../config.ts';

export const Senioridade = z.enum(['estagio', 'junior', 'pleno', 'senior', 'especialista', 'gestao']);

export const Perfil = z.object({
  nome: z.string(),
  email: z.string().nullable(),
  telefone: z.string().nullable(),
  cidade: z.string().nullable(),
  estado: z.string().nullable().describe('Sigla da UF, ex.: SP'),
  links: z.array(z.object({ tipo: z.string(), url: z.string() })).describe('LinkedIn, GitHub, portfólio…'),
  resumo: z.string().describe('2 a 4 frases, na terceira pessoa, só com fatos do currículo'),
  cargo_atual: z.string().nullable(),
  senioridade: Senioridade,
  anos_experiencia: z.number().describe('Anos de experiência profissional na área principal'),
  experiencias: z.array(
    z.object({
      empresa: z.string(),
      cargo: z.string(),
      inicio: z.string().nullable().describe('AAAA-MM ou AAAA'),
      fim: z.string().nullable().describe('AAAA-MM, AAAA ou null se atual'),
      descricao: z.string(),
      tecnologias: z.array(z.string()),
    }),
  ),
  formacao: z.array(
    z.object({
      instituicao: z.string(),
      curso: z.string(),
      nivel: z.string().describe('técnico, graduação, pós, MBA, mestrado…'),
      inicio: z.string().nullable(),
      fim: z.string().nullable(),
      status: z.enum(['concluido', 'cursando', 'trancado', 'desconhecido']),
    }),
  ),
  certificacoes: z.array(z.object({ nome: z.string(), emissor: z.string().nullable(), ano: z.string().nullable() })),
  habilidades: z.object({ tecnicas: z.array(z.string()), comportamentais: z.array(z.string()) }),
  idiomas: z.array(z.object({ idioma: z.string(), nivel: z.string() })),
  cargos_sugeridos: z
    .array(z.string())
    .describe('3 a 5 termos de busca curtos (2 a 3 palavras), sem senioridade nem tecnologia, como aparecem em títulos de vaga. Ex.: "Desenvolvedor Full Stack", "Analista de Dados"'),
});
export type Perfil = z.infer<typeof Perfil>;

export function carregarPerfil(): Perfil {
  if (!fs.existsSync(ARQUIVOS.perfil)) {
    throw new Error('Perfil não encontrado. Copie config/perfil.exemplo.json para config/perfil.json e preencha.');
  }
  const r = Perfil.safeParse(JSON.parse(fs.readFileSync(ARQUIVOS.perfil, 'utf8')));
  if (!r.success) throw new Error(`config/perfil.json inválido:\n${z.prettifyError(r.error)}`);
  return r.data;
}

/** Versão compacta do perfil para prompts (sem contato). */
export function perfilParaPrompt(p: Perfil): string {
  const exp = p.experiencias
    .slice(0, 6)
    .map((e) => `- ${e.cargo} @ ${e.empresa} (${e.inicio ?? '?'} → ${e.fim ?? 'atual'}): ${e.tecnologias.join(', ')}`)
    .join('\n');
  const form = p.formacao.map((f) => `- ${f.nivel} em ${f.curso} (${f.instituicao}, ${f.status})`).join('\n');
  return [
    `Cargo atual: ${p.cargo_atual ?? 'não informado'} · Senioridade: ${p.senioridade} · ${p.anos_experiencia} anos de experiência`,
    `Local: ${[p.cidade, p.estado].filter(Boolean).join('/') || 'não informado'}`,
    `Resumo: ${p.resumo}`,
    `Habilidades técnicas: ${p.habilidades.tecnicas.join(', ')}`,
    `Idiomas: ${p.idiomas.map((i) => `${i.idioma} (${i.nivel})`).join(', ') || 'não informado'}`,
    `Experiências:\n${exp || '- nenhuma'}`,
    `Formação:\n${form || '- nenhuma'}`,
    p.certificacoes.length ? `Certificações: ${p.certificacoes.map((c) => c.nome).join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
