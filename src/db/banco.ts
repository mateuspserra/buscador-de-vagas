import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ARQUIVOS, garantirPastas } from '../config.ts';

let instancia: DatabaseSync | null = null;

export function abrirBanco(arquivo: string = ARQUIVOS.db): DatabaseSync {
  if (instancia) return instancia;
  garantirPastas();
  const db = new DatabaseSync(arquivo);
  const schema = fs.readFileSync(path.join(import.meta.dirname, 'schema.sql'), 'utf8');
  db.exec(schema);
  migrar(db);
  instancia = db;
  return db;
}

/** Migrações simples para bancos criados por versões anteriores. */
function migrar(db: DatabaseSync): void {
  const colunas = (db.prepare('PRAGMA table_info(avaliacao)').all() as { name: string }[]).map((c) => c.name);
  if (!colunas.includes('resumo')) db.exec('ALTER TABLE avaliacao ADD COLUMN resumo TEXT');
  const colCand = (db.prepare('PRAGMA table_info(candidatura)').all() as { name: string }[]).map((c) => c.name);
  if (!colCand.includes('aprovacoes')) db.exec('ALTER TABLE candidatura ADD COLUMN aprovacoes TEXT');
  const colVaga = (db.prepare('PRAGMA table_info(vaga)').all() as { name: string }[]).map((c) => c.name);
  for (const c of ['contato_email', 'contato_whatsapp', 'link_candidatura']) if (!colVaga.includes(c)) db.exec(`ALTER TABLE vaga ADD COLUMN ${c} TEXT`);
  const colSaude = (db.prepare('PRAGMA table_info(saude_fonte)').all() as { name: string }[]).map((c) => c.name);
  if (colSaude.length && !colSaude.includes('vagas_ultima_rodada')) db.exec('ALTER TABLE saude_fonte ADD COLUMN vagas_ultima_rodada INTEGER');
  if (colSaude.length && !colSaude.includes('rodadas_vazias')) db.exec('ALTER TABLE saude_fonte ADD COLUMN rodadas_vazias INTEGER NOT NULL DEFAULT 0');
  if (colSaude.length && !colSaude.includes('ultima_rodada')) db.exec('ALTER TABLE saude_fonte ADD COLUMN ultima_rodada TEXT');
  const colSocial = (db.prepare('PRAGMA table_info(fonte_social)').all() as { name: string }[]).map((c) => c.name);
  if (colSocial.length && !colSocial.includes('seguido')) db.exec('ALTER TABLE fonte_social ADD COLUMN seguido INTEGER NOT NULL DEFAULT 1');
  if (colSocial.length && !colSocial.includes('seguidores')) db.exec('ALTER TABLE fonte_social ADD COLUMN seguidores TEXT');
  for (const c of ['amostra', 'avaliado_em']) if (colSocial.length && !colSocial.includes(c)) db.exec(`ALTER TABLE fonte_social ADD COLUMN ${c} TEXT`);
}

/** Banco em memória para testes. */
export function bancoEmMemoria(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(path.join(import.meta.dirname, 'schema.sql'), 'utf8'));
  return db;
}

export function hojeLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
