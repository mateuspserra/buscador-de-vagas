-- Modelo de dados do Job Agent (ver ARQUITETURA.html, seção 7)
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS vaga (
  id            INTEGER PRIMARY KEY,
  fonte         TEXT NOT NULL,
  id_externo    TEXT NOT NULL,
  url           TEXT NOT NULL,
  titulo        TEXT NOT NULL,
  empresa       TEXT NOT NULL,
  local         TEXT,
  modalidade    TEXT,             -- remoto | hibrido | presencial
  regime        TEXT,
  salario       TEXT,
  tipo          TEXT,             -- efetiva | banco_de_talentos | estagio | aprendiz | outro
  descricao     TEXT,
  publicada_em  TEXT,
  prazo         TEXT,
  hash_dedupe   TEXT NOT NULL,
  contato_email    TEXT,
  contato_whatsapp TEXT,
  link_candidatura TEXT,
  duplicada_de  INTEGER REFERENCES vaga(id),
  coletada_em   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (fonte, id_externo)
);
CREATE INDEX IF NOT EXISTS idx_vaga_hash ON vaga(hash_dedupe);

CREATE TABLE IF NOT EXISTS avaliacao (
  vaga_id        INTEGER PRIMARY KEY REFERENCES vaga(id) ON DELETE CASCADE,
  pre_score      REAL,
  score          INTEGER,
  motivos        TEXT,           -- JSON array
  alertas        TEXT,           -- JSON array
  golpe          INTEGER NOT NULL DEFAULT 0,
  golpe_motivo   TEXT,
  decisao        TEXT NOT NULL,  -- aplicar | revisar | descartar
  motivo_decisao TEXT,
  modelo         TEXT,
  prompt_versao  TEXT,
  resumo         TEXT,           -- JSON: o que faz, requisitos, benefícios…
  avaliada_em    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS candidatura (
  id          INTEGER PRIMARY KEY,
  vaga_id     INTEGER NOT NULL UNIQUE REFERENCES vaga(id),
  status      TEXT NOT NULL DEFAULT 'NOVA',
  modo        TEXT NOT NULL DEFAULT 'revisao',
  tentativas  INTEGER NOT NULL DEFAULT 0,
  enviada_em  TEXT,
  erro        TEXT,
  aprovacoes  TEXT,             -- JSON: botões que você já aprovou para esta vaga
  criada_em   TEXT NOT NULL DEFAULT (datetime('now')),
  atualizada_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS email_candidatura (
  vaga_id       INTEGER PRIMARY KEY REFERENCES vaga(id),
  para          TEXT,
  assunto       TEXT,
  corpo         TEXT,
  status        TEXT NOT NULL,  -- nao_se_aplica | pendente | rascunho | enviado | erro | login
  detalhe       TEXT,
  screenshot    TEXT,
  enviado_em    TEXT,
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS contato_whatsapp (
  vaga_id       INTEGER PRIMARY KEY REFERENCES vaga(id),
  numero        TEXT NOT NULL,
  mensagem      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pendente',  -- pendente | enviado | ignorado
  criado_em     TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS fonte_social (
  plataforma    TEXT NOT NULL,   -- instagram | whatsapp
  identificador TEXT NOT NULL,   -- @perfil do Instagram ou nome do canal
  nome          TEXT,
  status        TEXT NOT NULL DEFAULT 'sugerida',  -- sugerida | aprovada | recusada | sem_vagas (lido, sem vagas recentes)
  seguido       INTEGER NOT NULL DEFAULT 1,        -- WhatsApp: 0 = encontrado no diretório, você ainda não segue
  seguidores    TEXT,
  amostra       TEXT,            -- resultado da última leitura de conteúdo (ex.: "3 vagas em 10 mensagens recentes")
  avaliado_em   TEXT,
  criado_em     TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (plataforma, identificador)
);

CREATE TABLE IF NOT EXISTS post_lido (
  chave      TEXT PRIMARY KEY,
  plataforma TEXT NOT NULL,
  lido_em    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS pergunta (
  id             INTEGER PRIMARY KEY,
  candidatura_id INTEGER NOT NULL REFERENCES candidatura(id) ON DELETE CASCADE,
  texto          TEXT NOT NULL,
  tipo_campo     TEXT,
  opcoes         TEXT,
  resposta       TEXT,
  confianca      REAL,
  origem         TEXT           -- perfil | banco | ia | usuario
);

CREATE TABLE IF NOT EXISTS resposta_padrao (
  pergunta_normalizada TEXT PRIMARY KEY,
  resposta      TEXT NOT NULL,
  origem        TEXT NOT NULL,
  vezes_usada   INTEGER NOT NULL DEFAULT 0,
  atualizada_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS documento (
  id             INTEGER PRIMARY KEY,
  candidatura_id INTEGER NOT NULL REFERENCES candidatura(id) ON DELETE CASCADE,
  tipo           TEXT NOT NULL,  -- curriculo | carta
  caminho_pdf    TEXT,
  conteudo_json  TEXT
);

CREATE TABLE IF NOT EXISTS auditoria (
  candidatura_id       INTEGER PRIMARY KEY REFERENCES candidatura(id) ON DELETE CASCADE,
  screenshot_pre_envio TEXT,
  payload_json         TEXT,
  screenshot_pos_envio TEXT
);

CREATE TABLE IF NOT EXISTS etapa (
  id             INTEGER PRIMARY KEY,
  candidatura_id INTEGER NOT NULL REFERENCES candidatura(id) ON DELETE CASCADE,
  tipo           TEXT NOT NULL,
  link           TEXT,
  prazo          TEXT,
  status         TEXT NOT NULL DEFAULT 'pendente',
  origem         TEXT
);

CREATE TABLE IF NOT EXISTS contato (
  id             INTEGER PRIMARY KEY,
  candidatura_id INTEGER REFERENCES candidatura(id),
  canal          TEXT NOT NULL,
  remetente      TEXT,
  assunto        TEXT,
  resumo         TEXT,
  classificacao  TEXT,
  recebido_em    TEXT
);

CREATE TABLE IF NOT EXISTS empresa (
  nome_normalizado   TEXT PRIMARY KEY,
  ultima_candidatura TEXT,
  total_candidaturas INTEGER NOT NULL DEFAULT 0,
  bloqueada          INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS saude_fonte (
  fonte           TEXT PRIMARY KEY,
  ultimo_sucesso  TEXT,
  falhas_seguidas INTEGER NOT NULL DEFAULT 0,
  ultimo_erro     TEXT,
  vagas_ultima_rodada INTEGER,                 -- quantas vagas a fonte trouxe na última busca
  rodadas_vazias  INTEGER NOT NULL DEFAULT 0,  -- buscas seguidas sem nenhuma vaga (3 = fonte com problema)
  ultima_rodada   TEXT
);

CREATE TABLE IF NOT EXISTS cache_llm (
  hash          TEXT PRIMARY KEY,
  tarefa        TEXT NOT NULL,
  resposta_json TEXT NOT NULL,
  criado_em     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS uso_llm (
  dia      TEXT PRIMARY KEY,     -- AAAA-MM-DD (horário local)
  chamadas INTEGER NOT NULL DEFAULT 0,
  tokens   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS execucao (
  id              INTEGER PRIMARY KEY,
  inicio          TEXT NOT NULL DEFAULT (datetime('now')),
  fim             TEXT,
  vagas_coletadas INTEGER NOT NULL DEFAULT 0,
  vagas_novas     INTEGER NOT NULL DEFAULT 0,
  avaliadas_ia    INTEGER NOT NULL DEFAULT 0,
  enviadas        INTEGER NOT NULL DEFAULT 0,
  erros           TEXT,
  chamadas_llm    INTEGER NOT NULL DEFAULT 0
);

-- Vagas que você excluiu no painel: nunca voltam numa nova busca ou importação.
-- Uma linha por chave: "hash:<empresa|título|cidade>", "id:<fonte>:<id externo>" e "url:<endereço>".
CREATE TABLE IF NOT EXISTS vaga_excluida (
  chave       TEXT PRIMARY KEY,
  vaga_id     INTEGER,
  titulo      TEXT,
  empresa     TEXT,
  excluida_em TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Fila de preparo: vagas que você mandou preparar enquanto o robô estava ocupado.
-- Começam uma por vez, na ordem, quando a candidatura anterior termina. Sobrevive a reinícios.
CREATE TABLE IF NOT EXISTS fila_preparo (
  vaga_id   INTEGER PRIMARY KEY,
  criada_em TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Monitor de e-mail (Fase 3a): respostas das empresas lidas da LISTA do Gmail (nada é aberto, respondido ou apagado).
CREATE TABLE IF NOT EXISTS email_recebido (
  gmail_id       TEXT PRIMARY KEY,
  vaga_id        INTEGER REFERENCES vaga(id),
  candidatura_id INTEGER,
  tipo           TEXT NOT NULL,   -- confirmacao | teste | entrevista | rejeicao | proposta | outro
  remetente      TEXT,
  assunto        TEXT,
  resumo         TEXT,
  prazo          TEXT,
  recebido_em    TEXT,            -- como o Gmail mostra
  lido_em        TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Cartas de apresentação adaptadas por vaga (Fase 3c), só com fatos do perfil.
CREATE TABLE IF NOT EXISTS carta_vaga (
  vaga_id   INTEGER PRIMARY KEY REFERENCES vaga(id),
  texto     TEXT NOT NULL,
  criada_em TEXT NOT NULL DEFAULT (datetime('now'))
);
