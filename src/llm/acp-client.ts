/**
 * Cliente mínimo do Agent Client Protocol (ACP v1) sobre stdio, falando com `antigravity.exe acp`.
 *
 * Isolamento: o agente do Antigravity tem ferramentas (arquivos, terminal). Este cliente
 * - não anuncia capacidades de fs/terminal no initialize;
 * - recusa toda `session/request_permission`;
 * - responde erro para qualquer outra requisição vinda do agente.
 * Assim ele funciona só como modelo de linguagem.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Pendente = { resolver: (v: any) => void; rejeitar: (e: Error) => void };
type Coletor = { texto: string };

export class ErroAcp extends Error {
  codigo?: number;
  constructor(mensagem: string, codigo?: number) {
    super(mensagem);
    this.name = 'ErroAcp';
    this.codigo = codigo;
  }
}

export class CotaEsgotada extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = 'CotaEsgotada';
  }
}

const PADRAO_COTA = /quota|resource[_ ]exhausted|rate[ -]?limit|429|too many requests|limite de uso/i;

export function localizarExecutavelAcp(configurado: string): string {
  if (configurado && configurado !== 'auto') {
    if (!fs.existsSync(configurado)) throw new Error(`Executável ACP não encontrado: ${configurado}`);
    return configurado;
  }
  const doAmbiente = process.env.JOB_AGENT_ACP_EXE;
  if (doAmbiente && fs.existsSync(doAmbiente)) return doAmbiente;

  const appData = process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
  const base = path.join(appData, 'OpenBot', 'provider-runtimes', 'antigravity', 'win32-x64');
  if (fs.existsSync(base)) {
    const versoes = fs
      .readdirSync(base)
      .filter((v) => fs.existsSync(path.join(base, v, 'bin', 'antigravity.exe')))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const ultima = versoes.at(-1);
    if (ultima) return path.join(base, ultima, 'bin', 'antigravity.exe');
  }
  throw new Error(
    'Não encontrei o Antigravity com suporte a ACP. Defina llm.executavel em config/preferencias.yaml ' +
      'ou a variável JOB_AGENT_ACP_EXE apontando para antigravity.exe.',
  );
}

export interface OpcoesSessao {
  modelo?: string;
  nivel?: string;
}

export interface RespostaPrompt {
  texto: string;
  tokens: number;
  stopReason: string;
}

/** PNG, JPEG, WebP ou GIF, pelos primeiros bytes. */
export function tipoImagem(b: Buffer): string {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (b.subarray(0, 3).toString() === 'GIF') return 'image/gif';
  return 'image/png';
}

export class ClienteAcp {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private proximoId = 0;
  private pendentes = new Map<number, Pendente>();
  private coletores = new Map<string, Coletor>();
  private stderrRecente: string[] = [];
  private iniciando: Promise<void> | null = null;
  private suportaFechar = false;
  private executavel: string;
  private cwd: string;

  constructor(executavel: string, cwd: string) {
    this.executavel = executavel;
    this.cwd = cwd;
  }

  async iniciar(): Promise<void> {
    if (this.proc) return;
    if (this.iniciando) return this.iniciando;
    this.iniciando = this.iniciarInterno();
    try {
      await this.iniciando;
    } finally {
      this.iniciando = null;
    }
  }

  private async iniciarInterno(): Promise<void> {
    fs.mkdirSync(this.cwd, { recursive: true });
    const proc = spawn(this.executavel, ['acp'], { cwd: this.cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.proc = proc;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d: string) => this.aoReceber(d));
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (d: string) => {
      this.stderrRecente.push(d);
      if (this.stderrRecente.length > 20) this.stderrRecente.shift();
    });
    proc.on('exit', (codigo) => {
      const erro = new ErroAcp(`Processo ACP terminou (código ${codigo}). ${this.stderrRecente.join('').slice(-500)}`);
      for (const p of this.pendentes.values()) p.rejeitar(erro);
      this.pendentes.clear();
      this.proc = null;
    });
    proc.on('error', (e) => {
      for (const p of this.pendentes.values()) p.rejeitar(e);
      this.pendentes.clear();
      this.proc = null;
    });

    const init = await this.requisitar('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'job-agent', version: '0.1.0' },
    });
    this.suportaFechar = Boolean(init?.agentCapabilities?.sessionCapabilities?.close);
  }

  async novaSessao(opcoes: OpcoesSessao = {}): Promise<string> {
    await this.iniciar();
    const s = await this.requisitar('session/new', { cwd: this.cwd, mcpServers: [] });
    const id: string = s.sessionId;
    const opcoesDisponiveis: any[] = s.configOptions ?? [];
    const definir = async (configId: string, valor?: string) => {
      if (!valor) return;
      const opt = opcoesDisponiveis.find((o) => o.id === configId);
      if (!opt || opt.currentValue === valor) return;
      if (opt.options && !opt.options.some((o: any) => o.value === valor)) {
        const validos = opt.options.map((o: any) => o.value).join(', ');
        throw new Error(`Valor "${valor}" inválido para ${configId}. Opções: ${validos}`);
      }
      await this.requisitar('session/set_config_option', { sessionId: id, configId, value: valor });
    };
    await definir('model', opcoes.modelo);
    await definir('thought_level', opcoes.nivel);
    return id;
  }

  async prompt(sessaoId: string, texto: string, timeoutMs: number, imagens: Buffer[] = []): Promise<RespostaPrompt> {
    const blocos: any[] = [{ type: 'text', text: texto }];
    for (const img of imagens) blocos.push({ type: 'image', mimeType: tipoImagem(img), data: img.toString('base64') });
    const coletor: Coletor = { texto: '' };
    this.coletores.set(sessaoId, coletor);
    let timer: NodeJS.Timeout | undefined;
    try {
      const resultado = await Promise.race([
        this.requisitar('session/prompt', { sessionId: sessaoId, prompt: blocos }),
        new Promise<never>((_, rej) => {
          timer = setTimeout(() => {
            this.notificar('session/cancel', { sessionId: sessaoId });
            rej(new ErroAcp(`Tempo esgotado após ${Math.round(timeoutMs / 1000)}s esperando o modelo.`));
          }, timeoutMs);
        }),
      ]);
      return { texto: coletor.texto, tokens: resultado?.usage?.totalTokens ?? 0, stopReason: resultado?.stopReason ?? '' };
    } finally {
      clearTimeout(timer);
      this.coletores.delete(sessaoId);
    }
  }

  async listarModelos(): Promise<{ modelos: { id: string; nome: string }[]; niveis: string[] }> {
    await this.iniciar();
    const s = await this.requisitar('session/new', { cwd: this.cwd, mcpServers: [] });
    const opts: any[] = s.configOptions ?? [];
    const modelo = opts.find((o) => o.id === 'model');
    const nivel = opts.find((o) => o.id === 'thought_level');
    await this.fecharSessao(s.sessionId);
    return {
      modelos: (modelo?.options ?? []).map((o: any) => ({ id: o.value, nome: o.name })),
      niveis: (nivel?.options ?? []).map((o: any) => o.value),
    };
  }

  async fecharSessao(sessaoId: string): Promise<void> {
    if (!this.suportaFechar || !this.proc) return;
    try {
      await this.requisitar('session/close', { sessionId: sessaoId });
    } catch {
      /* fechar é só limpeza */
    }
  }

  encerrar(): void {
    if (this.proc) {
      this.proc.stdin.end();
      this.proc.kill();
      this.proc = null;
    }
  }

  // ---------------------------------------------------------------- JSON-RPC

  private requisitar(metodo: string, params: unknown): Promise<any> {
    if (!this.proc) return Promise.reject(new ErroAcp('Processo ACP não está em execução.'));
    const id = ++this.proximoId;
    return new Promise((resolver, rejeitar) => {
      this.pendentes.set(id, { resolver, rejeitar });
      this.escrever({ jsonrpc: '2.0', id, method: metodo, params });
    });
  }

  private notificar(metodo: string, params: unknown): void {
    if (this.proc) this.escrever({ jsonrpc: '2.0', method: metodo, params });
  }

  private escrever(msg: unknown): void {
    this.proc?.stdin.write(JSON.stringify(msg) + '\n');
  }

  private aoReceber(dados: string): void {
    this.buffer += dados;
    let i: number;
    while ((i = this.buffer.indexOf('\n')) >= 0) {
      const linha = this.buffer.slice(0, i).trim();
      this.buffer = this.buffer.slice(i + 1);
      if (!linha) continue;
      let msg: any;
      try {
        msg = JSON.parse(linha);
      } catch {
        continue; // linha de log fora do protocolo
      }
      this.tratar(msg);
    }
  }

  private tratar(msg: any): void {
    // Resposta a uma requisição nossa
    if (msg.id != null && msg.method === undefined) {
      const p = this.pendentes.get(msg.id);
      if (!p) return;
      this.pendentes.delete(msg.id);
      if (msg.error) {
        const texto = `${msg.error.message ?? 'erro'}${msg.error.data ? ` (${JSON.stringify(msg.error.data).slice(0, 300)})` : ''}`;
        p.rejeitar(PADRAO_COTA.test(texto) ? new CotaEsgotada(texto) : new ErroAcp(texto, msg.error.code));
      } else {
        p.resolver(msg.result);
      }
      return;
    }

    // Notificação do agente
    if (msg.method === 'session/update') {
      const u = msg.params?.update;
      const c = this.coletores.get(msg.params?.sessionId);
      if (c && u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') c.texto += u.content.text;
      return;
    }

    // Requisição do agente para nós
    if (msg.method && msg.id != null) {
      if (msg.method === 'session/request_permission') {
        const opcoes: any[] = msg.params?.options ?? [];
        const recusa = opcoes.find((o) => o.kind === 'reject_once') ?? opcoes.find((o) => o.kind === 'reject_always');
        const outcome = recusa ? { outcome: 'selected', optionId: recusa.optionId } : { outcome: 'cancelled' };
        this.escrever({ jsonrpc: '2.0', id: msg.id, result: { outcome } });
      } else {
        this.escrever({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Não suportado por este cliente.' } });
      }
    }
  }
}
