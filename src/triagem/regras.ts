/** Regras locais de triagem (sem IA): dedupe, anti-golpe, filtros e pré-score. */
import crypto from 'node:crypto';
import type { Preferencias } from '../config.ts';
import type { VagaColetada } from '../fontes/fonte.ts';
import type { Perfil } from '../perfil/perfil.ts';
import { contemTermo, normalizar } from '../util/texto.ts';

// ------------------------------------------------------------------ dedupe

const RUIDO_TITULO = /\b(vaga|oportunidade|urgente|home ?office|remoto|hibrido|presencial|pcd|afirmativa)\b|[|()\[\]\-–—:\/]/g;

export function hashDedupe(v: Pick<VagaColetada, 'empresa' | 'titulo' | 'cidade' | 'modalidade'>): string {
  const titulo = normalizar(v.titulo).replace(RUIDO_TITULO, ' ').replace(/\s+/g, ' ').trim();
  const local = v.modalidade === 'remoto' ? 'remoto' : normalizar(v.cidade);
  return crypto.createHash('sha1').update(`${normalizar(v.empresa)}|${titulo}|${local}`).digest('hex');
}

// -------------------------------------------------------------- anti-golpe

const SINAIS_FORTES: [RegExp, string][] = [
  [/\btaxa (de )?(inscricao|cadastro|matricula|adesao|treinamento)\b/, 'cobra taxa para participar'],
  [/\b(pague|pagar|pagamento) (uma |a )?(taxa|antecipad)/, 'pede pagamento antecipado'],
  [/\b(fa[cç]a|envie|realize) (um |o )?pix\b|\bvia pix\b|\bchave pix\b/, 'pede PIX'],
  [/\b(compra|adquir\w+) (do |de um |o )?kit\b/, 'exige compra de kit'],
  [/\binvestimento inicial\b/, 'exige investimento inicial'],
  [/\bganhe (ate )?r\$ ?\d[\d.,]* (por|ao) (dia|hora)\b/, 'promessa de ganho fácil'],
  [/\brenda extra garantida\b/, 'promessa de ganho fácil'],
];
const SINAIS_FRACOS: [RegExp, string][] = [
  [/\bdados bancarios\b/, 'menciona dados bancários'],
  [/\bcartao de credito\b/, 'menciona cartão de crédito'],
  [/\bsomente (pelo |por )?whats ?app\b|\bchame no whats ?app\b/, 'contato só por WhatsApp'],
];

export interface ResultadoGolpe {
  golpe: boolean;
  motivo: string | null;
  alertas: string[];
}

export function verificarGolpe(v: Pick<VagaColetada, 'titulo' | 'descricao'>): ResultadoGolpe {
  const t = normalizar(`${v.titulo}\n${v.descricao}`);
  for (const [re, motivo] of SINAIS_FORTES) if (re.test(t)) return { golpe: true, motivo, alertas: [] };
  return { golpe: false, motivo: null, alertas: SINAIS_FRACOS.filter(([re]) => re.test(t)).map(([, m]) => m) };
}

// ----------------------------------------------------------------- filtros

/** O cargo é da área de TI? (olha só o título, porque quase toda descrição cita "sistemas"). */
export function ehVagaDeTi(titulo: string): boolean {
  return /\b(ti|t\.i\.?|tecnologia|informatica|sistemas?|suporte tecnico|help ?desk|service ?desk|desenvolv\w*|programador\w*|dev(ops|secops)?|dados|data|infraestrutura|redes?|software|seguranca da informacao|cyber|cloud|qa|analista de suporte|tecnico de informatica)\b/.test(normalizar(titulo));
}

export interface ResultadoFiltro {
  passa: boolean;
  motivo: string | null;
}

const REGIME_POR_TIPO: Record<string, string> = {
  efetiva: 'clt', temporaria: 'clt', terceirizada: 'clt', pj: 'pj', autonomo: 'pj',
  estagio: 'estagio', aprendiz: 'aprendiz', trainee: 'trainee',
};

export function aplicarFiltros(v: VagaColetada, pref: Preferencias, agora = new Date()): ResultadoFiltro {
  const titulo = normalizar(v.titulo);
  for (const p of pref.palavras_excluir) if (contemTermo(titulo, p)) return { passa: false, motivo: `título contém "${p}"` };

  for (const e of pref.empresas_bloqueadas) {
    if (normalizar(v.empresa).includes(normalizar(e))) return { passa: false, motivo: `empresa bloqueada (${e})` };
  }

  // Empresas em que só vale vaga de TI (a empresa pode aparecer no nome, no título ou no início da descrição).
  const ondeProcurar = normalizar(`${v.empresa} ${v.titulo} ${(v.descricao ?? '').slice(0, 400)}`);
  for (const e of pref.empresas_somente_ti) {
    if (contemTermo(ondeProcurar, e) && !ehVagaDeTi(v.titulo)) return { passa: false, motivo: `${e}: só vagas de TI` };
  }

  if (v.tipo === 'banco_de_talentos' && !pref.incluir_banco_de_talentos) return { passa: false, motivo: 'banco de talentos' };

  const regimes = pref.regime.map(normalizar);
  const regimeVaga = REGIME_POR_TIPO[v.tipo];
  if (regimes.length && regimeVaga && !regimes.includes(regimeVaga)) {
    return { passa: false, motivo: `regime ${regimeVaga.toUpperCase()} fora das preferências` };
  }

  if (v.prazo && new Date(v.prazo) < agora) return { passa: false, motivo: 'prazo de inscrição encerrado' };

  const loc = pref.localizacao;
  if (v.modalidade && !loc.modalidades.includes(v.modalidade)) return { passa: false, motivo: `modalidade ${v.modalidade}` };
  if (v.modalidade !== 'remoto' && (loc.estados.length || loc.cidades.length)) {
    const okEstado = v.estado ? loc.estados.map((e) => e.toUpperCase()).includes(v.estado) : false;
    const okCidade = v.cidade ? loc.cidades.some((c) => normalizar(c) === normalizar(v.cidade)) : false;
    // Com cidades definidas, exige a cidade; sem cidades, basta o estado.
    const ok = loc.cidades.length ? okCidade : okEstado;
    if (!ok) return { passa: false, motivo: `local ${[v.cidade, v.estado].filter(Boolean).join('/') || 'não informado'} fora das preferências` };
  }
  return { passa: true, motivo: null };
}

// --------------------------------------------------------------- pré-score

/** Pontuação por palavras-chave (0–100), usada para decidir quais vagas vão para a IA. */
export function preScore(v: VagaColetada, perfil: Perfil, pref: Preferencias): number {
  const titulo = normalizar(v.titulo);
  const desc = normalizar(v.descricao);

  const termosCargo = new Set<string>();
  for (const c of [...pref.cargos_alvo, ...perfil.cargos_sugeridos]) {
    for (const w of normalizar(c).split(' ')) if (w.length >= 4) termosCargo.add(w);
  }
  const cargoHits = [...termosCargo].filter((w) => contemTermo(titulo, w)).length;
  const scoreCargo = termosCargo.size ? Math.min(1, cargoHits / Math.min(3, termosCargo.size)) : 0;

  const skills = [
    ...new Set(
      [...pref.palavras_chave, ...perfil.habilidades.tecnicas]
        .map((s) => s.replace(/\s*\([^)]*\)\s*/g, ' ').trim())
        .filter(Boolean),
    ),
  ];
  const skillHits = skills.filter((s) => contemTermo(titulo, s) || contemTermo(desc, s)).length;
  const scoreSkills = skills.length ? Math.min(1, skillHits / Math.min(6, skills.length)) : 0;

  return Math.round(100 * (0.55 * scoreCargo + 0.45 * scoreSkills));
}
