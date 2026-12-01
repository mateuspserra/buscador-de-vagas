import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { PASTAS, type Preferencias } from '../config.ts';
import { hojeLocal } from '../db/banco.ts';
import { ClienteAcp, CotaEsgotada, localizarExecutavelAcp } from './acp-client.ts';

export type Tarefa =
  | 'extrair_perfil'
  | 'triagem'
  | 'mapear_formulario'
  | 'responder_pergunta'
  | 'gerar_documento'
  | 'classificar_etapa'
  | 'classificar_email'
  | 'anti_golpe'
  | 'prep_entrevista';

export interface PedidoLlm<T> {
  tarefa: Tarefa;
  /** Versão do prompt; mudar invalida o cache dessa tarefa. */
  versao: string;
  instrucoes: string;
  schema: z.ZodType<T>;
  /** Usa o modelo forte em vez do rápido. */
  forte?: boolean;
  cache?: boolean;
  /** Imagens anexadas (ex.: flyers de vagas). Entram na chave do cache pelo conteúdo. */
  imagens?: Buffer[];
}

const PREAMBULO = [
  'Você é um componente de um sistema que ajuda uma pessoa a procurar emprego.',
  'NÃO use ferramentas, NÃO leia nem escreva arquivos, NÃO execute comandos e NÃO pesquise na web.',
  'Responda em português do Brasil. Nunca invente fatos sobre a pessoa: use só os dados fornecidos.',
].join('\n');

export class Llm {
  private cliente: ClienteAcp | null = null;
  private db: DatabaseSync;
  private cfg: Preferencias['llm'];
  chamadas = 0;
  tokens = 0;
  acertosCache = 0;

  constructor(db: DatabaseSync, cfg: Preferencias['llm']) {
    this.db = db;
    this.cfg = cfg;
  }

  modeloDe(forte?: boolean): string {
    return forte ? this.cfg.modelo_forte : this.cfg.modelo_rapido;
  }

  usoHoje(): { chamadas: number; tokens: number; orcamento: number } {
    const r = this.db.prepare('SELECT chamadas, tokens FROM uso_llm WHERE dia = ?').get(hojeLocal()) as
      | { chamadas: number; tokens: number }
      | undefined;
    return { chamadas: r?.chamadas ?? 0, tokens: r?.tokens ?? 0, orcamento: this.cfg.orcamento_diario };
  }

  async completar<T>(pedido: PedidoLlm<T>): Promise<T> {
    const modelo = this.modeloDe(pedido.forte);
    const usarCache = pedido.cache !== false;
    const chave = crypto
      .createHash('sha256')
      .update([pedido.tarefa, pedido.versao, modelo, pedido.instrucoes, ...(pedido.imagens ?? []).map((i) => crypto.createHash('sha256').update(i).digest('hex'))].join('\u0000'))
      .digest('hex');

    if (usarCache) {
      const c = this.db.prepare('SELECT resposta_json FROM cache_llm WHERE hash = ?').get(chave) as
        | { resposta_json: string }
        | undefined;
      if (c) {
        const r = pedido.schema.safeParse(JSON.parse(c.resposta_json));
        if (r.success) {
          this.acertosCache++;
          return r.data;
        }
      }
    }

    const jsonSchema = JSON.stringify(z.toJSONSchema(pedido.schema));
    let prompt = `${PREAMBULO}\n\n${pedido.instrucoes}\n\nResponda SOMENTE com um JSON válido (sem markdown, sem comentários) que siga este JSON Schema:\n${jsonSchema}`;

    let ultimoErro = '';
    for (let tentativa = 1; tentativa <= 2; tentativa++) {
      if (tentativa === 2) {
        prompt += `\n\nSua resposta anterior foi rejeitada: ${ultimoErro}\nCorrija e responda apenas com o JSON.`;
      }
      const texto = await this.chamar(prompt, modelo, pedido);
      let bruto: unknown;
      try {
        bruto = extrairJson(texto);
      } catch (e) {
        ultimoErro = `não é JSON válido (${(e as Error).message}).`;
        continue;
      }
      const r = pedido.schema.safeParse(bruto);
      if (r.success) {
        if (usarCache) {
          this.db
            .prepare('INSERT OR REPLACE INTO cache_llm (hash, tarefa, resposta_json) VALUES (?, ?, ?)')
            .run(chave, pedido.tarefa, JSON.stringify(r.data));
        }
        return r.data;
      }
      ultimoErro = z.prettifyError(r.error).slice(0, 1500);
    }
    throw new Error(`O modelo não devolveu um JSON válido para "${pedido.tarefa}": ${ultimoErro}`);
  }

  private async chamar(prompt: string, modelo: string, pedido: PedidoLlm<unknown>): Promise<string> {
    const uso = this.usoHoje();
    if (uso.chamadas >= uso.orcamento) {
      throw new CotaEsgotada(
        `Orçamento diário de ${uso.orcamento} chamadas ao modelo atingido. Aumente llm.orcamento_diario ou continue amanhã.`,
      );
    }
    if (!this.cliente) {
      this.cliente = new ClienteAcp(localizarExecutavelAcp(this.cfg.executavel), PASTAS.sandboxLlm);
    }
    const sessao = await this.cliente.novaSessao({
      modelo,
      nivel: pedido.forte ? this.cfg.nivel_forte : this.cfg.nivel_rapido,
    });
    try {
      const r = await this.cliente.prompt(sessao, prompt, this.cfg.timeout_segundos * 1000, pedido.imagens);
      this.registrarUso(r.tokens);
      if (!r.texto.trim()) throw new Error(`O modelo não respondeu (stopReason: ${r.stopReason || 'desconhecido'}).`);
      return r.texto;
    } finally {
      await this.cliente.fecharSessao(sessao);
    }
  }

  private registrarUso(tokens: number): void {
    this.chamadas++;
    this.tokens += tokens;
    this.db
      .prepare(
        `INSERT INTO uso_llm (dia, chamadas, tokens) VALUES (?, 1, ?)
         ON CONFLICT(dia) DO UPDATE SET chamadas = chamadas + 1, tokens = tokens + excluded.tokens`,
      )
      .run(hojeLocal(), tokens);
  }

  async listarModelos() {
    if (!this.cliente) this.cliente = new ClienteAcp(localizarExecutavelAcp(this.cfg.executavel), PASTAS.sandboxLlm);
    return this.cliente.listarModelos();
  }

  encerrar(): void {
    this.cliente?.encerrar();
    this.cliente = null;
  }
}

/** Extrai o primeiro valor JSON de um texto (tolera cercas de markdown e texto em volta). */
export function extrairJson(texto: string): unknown {
  let t = texto.trim();
  const cerca = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (cerca) t = cerca[1]!.trim();
  try {
    return JSON.parse(t);
  } catch {
    /* tenta recortar */
  }
  const inicio = t.search(/[[{]/);
  if (inicio < 0) throw new Error('nenhum objeto JSON encontrado');
  const abre = t[inicio]!;
  const fecha = abre === '{' ? '}' : ']';
  let nivel = 0;
  let emString = false;
  let escape = false;
  for (let i = inicio; i < t.length; i++) {
    const ch = t[i]!;
    if (emString) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') emString = false;
      continue;
    }
    if (ch === '"') emString = true;
    else if (ch === abre) nivel++;
    else if (ch === fecha && --nivel === 0) return JSON.parse(t.slice(inicio, i + 1));
  }
  throw new Error('JSON incompleto');
}
