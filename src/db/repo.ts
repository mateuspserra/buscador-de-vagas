import type { DatabaseSync } from 'node:sqlite';
import type { VagaColetada } from '../fontes/fonte.ts';
import { normalizar } from '../util/texto.ts';

export type Decisao = 'aplicar' | 'revisar' | 'descartar' | 'aguardando_ia';

export interface VagaSalva {
  id: number;
  nova: boolean;
  duplicadaDe: number | null;
}

export function salvarVaga(db: DatabaseSync, v: VagaColetada, hash: string): VagaSalva {
  const existente = db.prepare('SELECT id, duplicada_de FROM vaga WHERE fonte = ? AND id_externo = ?').get(v.fonte, v.idExterno) as
    | { id: number; duplicada_de: number | null }
    | undefined;
  const local = [v.cidade, v.estado].filter(Boolean).join('/') || null;

  if (existente) {
    db.prepare(
      `UPDATE vaga SET url = ?, titulo = ?, empresa = ?, local = ?, modalidade = COALESCE(?, modalidade), regime = COALESCE(?, regime), tipo = ?,
         descricao = CASE WHEN length(?) > length(COALESCE(descricao, '')) THEN ? ELSE descricao END, prazo = COALESCE(?, prazo),
         contato_email = COALESCE(?, contato_email), contato_whatsapp = COALESCE(?, contato_whatsapp), link_candidatura = COALESCE(?, link_candidatura)
       WHERE id = ?`,
    ).run(v.url, v.titulo, v.empresa, local, v.modalidade, v.regime, v.tipo, v.descricao, v.descricao, v.prazo,
      v.contatoEmail ?? null, v.contatoWhatsapp ?? null, v.linkCandidatura ?? null, existente.id);
    return { id: existente.id, nova: false, duplicadaDe: existente.duplicada_de };
  }

  const original = db
    .prepare('SELECT id FROM vaga WHERE hash_dedupe = ? AND duplicada_de IS NULL ORDER BY id LIMIT 1')
    .get(hash) as { id: number } | undefined;

  const r = db
    .prepare(
      `INSERT INTO vaga (fonte, id_externo, url, titulo, empresa, local, modalidade, regime, salario, tipo, descricao, publicada_em, prazo, hash_dedupe, duplicada_de,
         contato_email, contato_whatsapp, link_candidatura)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      v.fonte, v.idExterno, v.url, v.titulo, v.empresa, local, v.modalidade, v.regime, v.salario, v.tipo, v.descricao,
      v.publicadaEm, v.prazo, hash, original?.id ?? null, v.contatoEmail ?? null, v.contatoWhatsapp ?? null, v.linkCandidatura ?? null,
    );
  return { id: Number(r.lastInsertRowid), nova: true, duplicadaDe: original?.id ?? null };
}

export interface DadosAvaliacao {
  preScore: number | null;
  score: number | null;
  motivos: string[];
  alertas: string[];
  golpe: boolean;
  golpeMotivo: string | null;
  resumo?: unknown;
  decisao: Decisao;
  motivoDecisao: string | null;
  modelo: string | null;
  promptVersao: string | null;
}

export function salvarAvaliacao(db: DatabaseSync, vagaId: number, a: DadosAvaliacao): void {
  db.prepare(
    `INSERT INTO avaliacao (vaga_id, pre_score, score, motivos, alertas, golpe, golpe_motivo, decisao, motivo_decisao, modelo, prompt_versao, resumo, avaliada_em)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(vaga_id) DO UPDATE SET
       pre_score = excluded.pre_score, score = excluded.score, motivos = excluded.motivos, alertas = excluded.alertas,
       golpe = excluded.golpe, golpe_motivo = excluded.golpe_motivo, decisao = excluded.decisao,
       motivo_decisao = excluded.motivo_decisao, modelo = excluded.modelo, prompt_versao = excluded.prompt_versao, resumo = excluded.resumo,
       avaliada_em = excluded.avaliada_em`,
  ).run(
    vagaId, a.preScore, a.score, JSON.stringify(a.motivos), JSON.stringify(a.alertas), a.golpe ? 1 : 0, a.golpeMotivo,
    a.decisao, a.motivoDecisao, a.modelo, a.promptVersao, a.resumo ? JSON.stringify(a.resumo) : null,
  );
}

export function avaliacaoAtual(db: DatabaseSync, vagaId: number): { score: number | null; prompt_versao: string | null; decisao: string } | undefined {
  return db.prepare('SELECT score, prompt_versao, decisao FROM avaliacao WHERE vaga_id = ?').get(vagaId) as any;
}

export function candidaturasRecentesDaEmpresa(db: DatabaseSync, empresa: string, janelaDias: number): number {
  // Filtro de empresa feito em JS para comparar nomes normalizados.
  const linhas = db
    .prepare(
      `SELECT v.empresa FROM candidatura c JOIN vaga v ON v.id = c.vaga_id
       WHERE c.status NOT IN ('NOVA', 'AVALIADA', 'DESCARTADA', 'AGUARDANDO_APROVACAO')
         AND c.criada_em >= datetime('now', ?)`,
    )
    .all(`-${janelaDias} days`) as { empresa: string }[];
  const alvo = normalizar(empresa);
  return linhas.filter((l) => normalizar(l.empresa) === alvo).length;
}

export interface LinhaVaga {
  id: number;
  fonte: string;
  titulo: string;
  empresa: string;
  local: string | null;
  modalidade: string | null;
  url: string;
  pre_score: number | null;
  score: number | null;
  decisao: string | null;
  motivo_decisao: string | null;
  motivos: string | null;
  alertas: string | null;
  resumo: string | null;
  descricao: string | null;
  coletada_em: string;
}

export function listarVagas(
  db: DatabaseSync,
  opts: { decisoes?: string[]; scoreMin?: number; limite?: number; ids?: number[] } = {},
): LinhaVaga[] {
  const cond: string[] = ['v.duplicada_de IS NULL'];
  const params: (string | number)[] = [];
  if (opts.decisoes?.length) {
    cond.push(`a.decisao IN (${opts.decisoes.map(() => '?').join(',')})`);
    params.push(...opts.decisoes);
  }
  if (opts.scoreMin != null) {
    cond.push('a.score >= ?');
    params.push(opts.scoreMin);
  }
  if (opts.ids) {
    if (!opts.ids.length) return [];
    cond.push(`v.id IN (${opts.ids.map(() => '?').join(',')})`);
    params.push(...opts.ids);
  }
  params.push(opts.limite ?? 50);
  return db
    .prepare(
      `SELECT v.id, v.fonte, v.titulo, v.empresa, v.local, v.modalidade, v.url, v.coletada_em,
              a.pre_score, a.score, a.decisao, a.motivo_decisao, a.motivos, a.alertas, a.resumo, v.descricao
       FROM vaga v LEFT JOIN avaliacao a ON a.vaga_id = v.id
       WHERE ${cond.join(' AND ')}
       ORDER BY COALESCE(a.score, -1) DESC, COALESCE(a.pre_score, -1) DESC, v.id DESC
       LIMIT ?`,
    )
    .all(...params) as unknown as LinhaVaga[];
}

/** Fim da rodada de uma fonte: quantas vagas trouxe. Zero vagas seguidas indica layout mudado ou bloqueio. */
export function registrarRodadaFonte(db: DatabaseSync, fonte: string, vagas: number): void {
  db.prepare(
    `INSERT INTO saude_fonte (fonte, vagas_ultima_rodada, rodadas_vazias, ultima_rodada, falhas_seguidas) VALUES (?, ?, ?, datetime('now'), 0)
     ON CONFLICT(fonte) DO UPDATE SET vagas_ultima_rodada = excluded.vagas_ultima_rodada, ultima_rodada = excluded.ultima_rodada,
       rodadas_vazias = CASE WHEN excluded.vagas_ultima_rodada > 0 THEN 0 ELSE rodadas_vazias + 1 END`,
  ).run(fonte, vagas, vagas > 0 ? 0 : 1);
}

export interface SaudeFonte {
  fonte: string;
  ligada: boolean;
  situacao: 'ok' | 'problema' | 'sem_dados' | 'desligada';
  vagasUltimaRodada: number | null;
  rodadasVazias: number;
  falhasSeguidas: number;
  ultimoSucesso: string | null;
  ultimaRodada: string | null;
  ultimoErro: string | null;
}

/** Saúde de cada fonte para o painel: "problema" com 3 rodadas seguidas sem vagas ou 3 erros seguidos. */
export function listarSaudeFontes(db: DatabaseSync, ligadas: string[]): SaudeFonte[] {
  const linhas = db.prepare('SELECT * FROM saude_fonte').all() as {
    fonte: string; ultimo_sucesso: string | null; falhas_seguidas: number; ultimo_erro: string | null;
    vagas_ultima_rodada: number | null; rodadas_vazias: number | null; ultima_rodada: string | null;
  }[];
  const porNome = new Map(linhas.map((l) => [l.fonte, l]));
  const nomes = [...new Set([...ligadas, ...linhas.map((l) => l.fonte)])];
  return nomes.map((fonte) => {
    const l = porNome.get(fonte);
    const ligada = ligadas.includes(fonte);
    const rodadasVazias = l?.rodadas_vazias ?? 0;
    const falhas = l?.falhas_seguidas ?? 0;
    const situacao: SaudeFonte['situacao'] = !ligada ? 'desligada' : !l || l.vagas_ultima_rodada == null ? 'sem_dados' : rodadasVazias >= 3 || falhas >= 3 ? 'problema' : 'ok';
    return {
      fonte, ligada, situacao,
      vagasUltimaRodada: l?.vagas_ultima_rodada ?? null, rodadasVazias, falhasSeguidas: falhas,
      ultimoSucesso: l?.ultimo_sucesso ?? null, ultimaRodada: l?.ultima_rodada ?? null, ultimoErro: l?.ultimo_erro ?? null,
    };
  }).sort((a, b) => Number(b.situacao === 'problema') - Number(a.situacao === 'problema') || a.fonte.localeCompare(b.fonte));
}

export function registrarSaudeFonte(db: DatabaseSync, fonte: string, erro: string | null): void {
  if (erro) {
    db.prepare(
      `INSERT INTO saude_fonte (fonte, falhas_seguidas, ultimo_erro) VALUES (?, 1, ?)
       ON CONFLICT(fonte) DO UPDATE SET falhas_seguidas = falhas_seguidas + 1, ultimo_erro = excluded.ultimo_erro`,
    ).run(fonte, erro);
  } else {
    db.prepare(
      `INSERT INTO saude_fonte (fonte, ultimo_sucesso, falhas_seguidas) VALUES (?, datetime('now'), 0)
       ON CONFLICT(fonte) DO UPDATE SET ultimo_sucesso = excluded.ultimo_sucesso, falhas_seguidas = 0`,
    ).run(fonte);
  }
}

// ------------------------------------------------------------ vagas excluídas por você

/** A vaga (ou a mesma vaga em outro site, pelo hash empresa|título|cidade) foi excluída por você? */
export function vagaExcluida(db: DatabaseSync, v: Pick<VagaColetada, 'fonte' | 'idExterno' | 'url'>, hash: string): boolean {
  return Boolean(
    db.prepare('SELECT 1 FROM vaga_excluida WHERE chave IN (?, ?, ?) LIMIT 1').get(`hash:${hash}`, `id:${v.fonte}:${v.idExterno}`, `url:${v.url}`),
  );
}

/** Exclui a vaga (e as cópias dela em outros sites): some do painel e não volta nas próximas buscas. */
export function excluirVaga(db: DatabaseSync, vagaId: number): boolean {
  const alvo = db.prepare('SELECT id, hash_dedupe, duplicada_de FROM vaga WHERE id = ?').get(vagaId) as { id: number; hash_dedupe: string; duplicada_de: number | null } | undefined;
  if (!alvo) return false;
  const original = alvo.duplicada_de ?? alvo.id;
  const copias = db
    .prepare('SELECT id, fonte, id_externo, url, titulo, empresa, hash_dedupe FROM vaga WHERE id = ? OR duplicada_de = ? OR hash_dedupe = ?')
    .all(original, original, alvo.hash_dedupe) as { id: number; fonte: string; id_externo: string; url: string; titulo: string; empresa: string; hash_dedupe: string }[];
  const bloquear = db.prepare('INSERT OR IGNORE INTO vaga_excluida (chave, vaga_id, titulo, empresa) VALUES (?, ?, ?, ?)');
  for (const c of copias) {
    for (const chave of [`hash:${c.hash_dedupe}`, `id:${c.fonte}:${c.id_externo}`, `url:${c.url}`]) bloquear.run(chave, c.id, c.titulo, c.empresa);
    db.prepare(
      `INSERT INTO avaliacao (vaga_id, decisao, motivo_decisao) VALUES (?, 'excluida', 'excluída por você no painel')
       ON CONFLICT(vaga_id) DO UPDATE SET decisao = 'excluida', motivo_decisao = 'excluída por você no painel'`,
    ).run(c.id);
    db.prepare('DELETE FROM fila_preparo WHERE vaga_id = ?').run(c.id);
    db.prepare(`UPDATE candidatura SET status = 'DESCARTADA', erro = 'Vaga excluída por você.', atualizada_em = datetime('now') WHERE vaga_id = ? AND status IN ('NA_FILA', 'FALHOU', 'PENDENTE_USUARIO', 'PREVIA_PRONTA')`).run(c.id);
  }
  return true;
}

// ------------------------------------------------------------ fila de preparo (painel)

export function filaPreparo(db: DatabaseSync): number[] {
  return (db.prepare('SELECT vaga_id FROM fila_preparo ORDER BY criada_em, rowid').all() as { vaga_id: number }[]).map((r) => r.vaga_id);
}

/** Põe a vaga no fim da fila (sem duplicar) e devolve a posição dela (1 = a próxima). */
export function entrarNaFilaPreparo(db: DatabaseSync, vagaId: number): number {
  db.prepare('INSERT OR IGNORE INTO fila_preparo (vaga_id) VALUES (?)').run(vagaId);
  return filaPreparo(db).indexOf(vagaId) + 1;
}

export function sairDaFilaPreparo(db: DatabaseSync, vagaId: number): boolean {
  return db.prepare('DELETE FROM fila_preparo WHERE vaga_id = ?').run(vagaId).changes > 0;
}
