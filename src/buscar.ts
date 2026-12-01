/**
 * Rodada de busca da Fase 1: coleta → dedupe → filtros → anti-golpe → não repetição → pré-score → score IA → decisão.
 * Nada é enviado a nenhuma empresa.
 */
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Preferencias } from './config.ts';
import {
  avaliacaoAtual,
  candidaturasRecentesDaEmpresa,
  type Decisao,
  registrarRodadaFonte,
  registrarSaudeFonte,
  salvarAvaliacao,
  salvarVaga,
  vagaExcluida,
} from './db/repo.ts';
import type { Fonte, VagaColetada } from './fontes/fonte.ts';
import { CotaEsgotada } from './llm/acp-client.ts';
import type { Llm } from './llm/provider.ts';
import type { Perfil } from './perfil/perfil.ts';
import { aplicarFiltros, hashDedupe, preScore, verificarGolpe } from './triagem/regras.ts';
import { avaliarLote, VERSAO_PROMPT_TRIAGEM } from './triagem/score.ts';

export interface OpcoesBusca {
  semIa?: boolean;
  maxIa?: number;
  aoProgredir?: (msg: string) => void;
}

export interface ResumoBusca {
  coletadas: number;
  novas: number;
  duplicadas: number;
  descartadasRegra: number;
  golpes: number;
  avaliadasIa: number;
  aguardandoIa: number;
  idsAvaliadas: number[];
  errosFontes: string[];
  avisoCota: string | null;
}

interface LinhaVaga {
  id: number; fonte: string; id_externo: string; url: string; titulo: string; empresa: string; local: string | null;
  modalidade: string | null; regime: string | null; salario: string | null; tipo: string | null; descricao: string | null;
  publicada_em: string | null; prazo: string | null; contato_email: string | null; contato_whatsapp: string | null;
  link_candidatura: string | null; pre_score: number | null; alertas_json: string | null;
}

/** Vaga guardada no banco → formato das fontes (para voltar à fila da IA). */
function vagaDaLinha(r: LinhaVaga): VagaColetada {
  const [cidade, estado] = (r.local ?? '').split('/');
  return {
    fonte: r.fonte, idExterno: r.id_externo, url: r.url, titulo: r.titulo, empresa: r.empresa,
    cidade: cidade || null, estado: estado || null, modalidade: (r.modalidade as VagaColetada['modalidade']) ?? null,
    tipo: (r.tipo as VagaColetada['tipo']) ?? 'outro', regime: r.regime, salario: r.salario, descricao: r.descricao ?? '',
    publicadaEm: r.publicada_em, prazo: r.prazo, contatoEmail: r.contato_email, contatoWhatsapp: r.contato_whatsapp, linkCandidatura: r.link_candidatura,
  };
}

export async function executarBusca(
  db: DatabaseSync,
  fontes: Fonte[],
  perfil: Perfil,
  pref: Preferencias,
  llm: Llm | null,
  opts: OpcoesBusca = {},
): Promise<ResumoBusca> {
  const log = opts.aoProgredir ?? (() => {});
  const execId = Number(db.prepare('INSERT INTO execucao DEFAULT VALUES').run().lastInsertRowid);
  const resumo: ResumoBusca = {
    coletadas: 0, novas: 0, duplicadas: 0, descartadasRegra: 0, golpes: 0, avaliadasIa: 0, aguardandoIa: 0,
    idsAvaliadas: [], errosFontes: [], avisoCota: null,
  };
  const versaoIa = `${VERSAO_PROMPT_TRIAGEM}:${crypto.createHash('sha1').update(JSON.stringify([perfil, pref.cargos_alvo, pref.regime, pref.localizacao.modalidades])).digest('hex').slice(0, 8)}`;

  // 1. Coleta
  const coletadas = new Map<string, VagaColetada>();
  for (const fonte of fontes) {
    let daFonte = 0;
    for (const cargo of pref.cargos_alvo) {
      try {
        log(`Buscando "${cargo}" em ${fonte.nome}…`);
        const vagas = await fonte.buscar({
          termo: cargo,
          modalidades: pref.localizacao.modalidades,
          estados: pref.localizacao.estados,
          limite: pref.triagem.vagas_por_cargo,
          recentesDias: pref.triagem.recentes_dias,
        });
        for (const v of vagas) coletadas.set(`${v.fonte}:${v.idExterno}`, v);
        daFonte += vagas.length;
        registrarSaudeFonte(db, fonte.nome, null);
      } catch (e) {
        const msg = `${fonte.nome} ("${cargo}"): ${(e as Error).message}`;
        resumo.errosFontes.push(msg);
        registrarSaudeFonte(db, fonte.nome, msg);
      }
    }
    registrarRodadaFonte(db, fonte.nome, daFonte);
  }
  resumo.coletadas = coletadas.size;
  log(`${coletadas.size} vagas coletadas. Aplicando regras…`);

  // 2. Persistência, dedupe e regras locais
  const paraIa: { id: number; vaga: VagaColetada; pre: number; alertas: string[] }[] = [];
  for (const v of coletadas.values()) {
    // Vaga que você excluiu no painel (neste ou em outro site) não volta.
    if (vagaExcluida(db, v, hashDedupe(v))) continue;
    const salva = salvarVaga(db, v, hashDedupe(v));
    if (salva.nova) resumo.novas++;
    if (salva.duplicadaDe) {
      resumo.duplicadas++;
      continue;
    }
    const atual = avaliacaoAtual(db, salva.id);
    const base = { score: null, motivos: [], alertas: [], modelo: null, promptVersao: null };
    // Os filtros valem sempre com as preferências de agora (mesmo para vagas já avaliadas antes).
    const filtro = aplicarFiltros(v, pref);
    if (filtro.passa && atual?.score != null && atual.prompt_versao === versaoIa) continue; // já avaliada com o perfil atual
    if (!filtro.passa) {
      resumo.descartadasRegra++;
      salvarAvaliacao(db, salva.id, { ...base, preScore: null, golpe: false, golpeMotivo: null, decisao: 'descartar', motivoDecisao: filtro.motivo });
      continue;
    }
    const golpe = verificarGolpe(v);
    if (golpe.golpe) {
      resumo.golpes++;
      salvarAvaliacao(db, salva.id, { ...base, preScore: null, golpe: true, golpeMotivo: golpe.motivo, decisao: 'descartar', motivoDecisao: `possível golpe: ${golpe.motivo}` });
      continue;
    }
    const recentes = candidaturasRecentesDaEmpresa(db, v.empresa, pref.triagem.repeticao.janela_dias);
    if (recentes >= pref.triagem.repeticao.max_por_empresa) {
      resumo.descartadasRegra++;
      salvarAvaliacao(db, salva.id, { ...base, preScore: null, golpe: false, golpeMotivo: null, decisao: 'descartar', motivoDecisao: `já são ${recentes} candidaturas nesta empresa nos últimos ${pref.triagem.repeticao.janela_dias} dias` });
      continue;
    }
    const pre = preScore(v, perfil, pref);
    salvarAvaliacao(db, salva.id, {
      ...base, alertas: golpe.alertas, preScore: pre, golpe: false, golpeMotivo: null,
      decisao: pre > 0 ? 'aguardando_ia' : 'descartar', motivoDecisao: pre > 0 ? null : 'nenhuma palavra-chave do perfil na vaga',
    });
    if (pre > 0) paraIa.push({ id: salva.id, vaga: v, pre, alertas: golpe.alertas });
    else resumo.descartadasRegra++;
  }

  // 2b. Fila de espera: vagas de rodadas anteriores que ainda esperam a IA (posts do Instagram e do WhatsApp são lidos
  //     uma vez só; sem isto ficavam esperando para sempre). As que esperam há mais de 30 dias saem.
  const descartadasVelhas = db.prepare(
    `UPDATE avaliacao SET decisao = 'descartar', motivo_decisao = 'esperou a avaliação da IA por mais de 30 dias'
     WHERE decisao = 'aguardando_ia' AND vaga_id IN (SELECT id FROM vaga WHERE coletada_em < datetime('now', '-30 days'))`,
  ).run().changes;
  if (descartadasVelhas) log(`${descartadasVelhas} vagas antigas saíram da fila da IA.`);
  const naRodada = new Set(paraIa.map((x) => x.id));
  for (const r of db.prepare(
    `SELECT v.*, a.pre_score, a.alertas AS alertas_json FROM vaga v JOIN avaliacao a ON a.vaga_id = v.id
     WHERE a.decisao = 'aguardando_ia' AND v.duplicada_de IS NULL`,
  ).all() as unknown as LinhaVaga[]) {
    if (!naRodada.has(r.id)) paraIa.push({ id: r.id, vaga: vagaDaLinha(r), pre: r.pre_score ?? 0, alertas: JSON.parse(r.alertas_json ?? '[]') });
  }

  // 3. Score com IA. Revezamento entre fontes (a melhor de cada fonte, depois a segunda…), para o Instagram e o
  //    WhatsApp não ficarem sempre por último. Quantas por ciclo: até o teto, enquanto houver cota de IA no dia.
  const porFonte = new Map<string, typeof paraIa>();
  // Vagas publicadas nos últimos dias (triagem.recentes_dias) vão na frente; depois, a nota prévia.
  const corte = pref.triagem.recentes_dias ? new Date(Date.now() - pref.triagem.recentes_dias * 86400000).toISOString().slice(0, 10) : null;
  const recente = (x: (typeof paraIa)[number]) => (corte && x.vaga.publicadaEm && x.vaga.publicadaEm.slice(0, 10) >= corte ? 1 : 0);
  for (const x of [...paraIa].sort((a, b) => recente(b) - recente(a) || b.pre - a.pre)) {
    if (!porFonte.has(x.vaga.fonte)) porFonte.set(x.vaga.fonte, []);
    porFonte.get(x.vaga.fonte)!.push(x);
  }
  const ordenadas: typeof paraIa = [];
  for (let i = 0; ordenadas.length < paraIa.length; i++) for (const lista of porFonte.values()) if (lista[i]) ordenadas.push(lista[i]!);
  paraIa.splice(0, paraIa.length, ...ordenadas);
  let maxIa = opts.maxIa ?? pref.triagem.max_avaliar_ia;
  if (opts.maxIa == null && llm) {
    // Usa no máximo metade da cota que sobra no dia (o resto fica para formulários, e-mails e redes).
    const uso = llm.usoHoje();
    const chamadasLivres = Math.max(0, Math.floor((uso.orcamento - uso.chamadas) * 0.5));
    maxIa = Math.min(maxIa, chamadasLivres * pref.triagem.lote_ia);
  }
  const fila = opts.semIa || !llm ? [] : paraIa.slice(0, maxIa);
  resumo.aguardandoIa = paraIa.length - fila.length;

  // Descrição completa só para as vagas que vão para a IA.
  if (fila.length) log(`Lendo a descrição completa de ${fila.length} vagas…`);
  for (const x of fila) {
    const fonte = fontes.find((f) => f.nome === x.vaga.fonte);
    if (!fonte?.detalhar) continue;
    try {
      x.vaga = await fonte.detalhar(x.vaga);
      db.prepare('UPDATE vaga SET descricao = ?, prazo = ? WHERE id = ?').run(x.vaga.descricao, x.vaga.prazo, x.id);
    } catch {
      /* segue com o trecho da listagem */
    }
  }

  for (let i = 0; i < fila.length; i += pref.triagem.lote_ia) {
    const lote = fila.slice(i, i + pref.triagem.lote_ia);
    log(`Avaliando com IA: ${i + 1}–${i + lote.length} de ${fila.length}…`);
    let resultados;
    try {
      resultados = await avaliarLote(lote.map((x) => ({ ...x.vaga, ref: String(x.id) })), perfil, pref, llm!);
    } catch (e) {
      if (e instanceof CotaEsgotada) {
        resumo.avisoCota = e.message;
        resumo.aguardandoIa += fila.length - i;
        break;
      }
      resumo.errosFontes.push(`IA (lote ${i / pref.triagem.lote_ia + 1}): ${(e as Error).message}`);
      resumo.aguardandoIa += lote.length;
      continue;
    }
    for (const x of lote) {
      const r = resultados.get(String(x.id));
      if (!r) {
        resumo.aguardandoIa++;
        continue;
      }
      let decisao: Decisao;
      let motivoDecisao: string | null = null;
      if (r.golpe) {
        decisao = 'descartar';
        motivoDecisao = `possível golpe: ${r.golpe_motivo ?? 'sinais na descrição'}`;
        resumo.golpes++;
      } else if (r.score >= pref.triagem.score_aplicar) decisao = 'aplicar';
      else if (r.score >= pref.triagem.score_revisar) decisao = 'revisar';
      else {
        decisao = 'descartar';
        motivoDecisao = `score ${r.score} abaixo de ${pref.triagem.score_revisar}`;
      }
      salvarAvaliacao(db, x.id, {
        preScore: x.pre, score: r.score, motivos: r.motivos, alertas: [...x.alertas, ...r.alertas], golpe: r.golpe,
        golpeMotivo: r.golpe_motivo, decisao, motivoDecisao, modelo: llm!.modeloDe(false), promptVersao: versaoIa, resumo: r.resumo,
      });
      resumo.avaliadasIa++;
      resumo.idsAvaliadas.push(x.id);
    }
  }

  db.prepare(
    `UPDATE execucao SET fim = datetime('now'), vagas_coletadas = ?, vagas_novas = ?, avaliadas_ia = ?, erros = ?, chamadas_llm = ? WHERE id = ?`,
  ).run(resumo.coletadas, resumo.novas, resumo.avaliadasIa, resumo.errosFontes.length ? JSON.stringify(resumo.errosFontes) : null, llm?.chamadas ?? 0, execId);
  return resumo;
}
