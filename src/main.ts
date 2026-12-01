/**
 * Buscador de vagas: coleta vagas em vários sites, filtra, remove duplicadas,
 * dá uma nota para cada uma conforme o perfil e guarda tudo num banco SQLite.
 *
 * Uso:
 *   npm run buscar            busca, filtra e avalia (com IA, se configurada)
 *   npm run buscar -- --sem-ia  só coleta e aplica as regras, sem IA
 *   npm run vagas             lista as melhores vagas já avaliadas
 */
import { parseArgs } from 'node:util';
import { carregarPreferencias } from './config.ts';
import { abrirBanco } from './db/banco.ts';
import { listarVagas } from './db/repo.ts';
import { executarBusca } from './buscar.ts';
import { criarFontes } from './fontes/registro.ts';
import { Llm } from './llm/provider.ts';
import { carregarPerfil } from './perfil/perfil.ts';

type Linha = ReturnType<typeof listarVagas>[number];

function mostrar(v: Linha): string {
  const nota = v.score != null ? `nota ${v.score}` : v.pre_score != null ? `pré-nota ${v.pre_score}` : 'sem nota';
  return `#${v.id} [${v.fonte}] ${v.titulo} — ${v.empresa ?? 'empresa não informada'} (${v.local ?? 'local não informado'})\n   ${nota} · ${v.decisao ?? '-'} · ${v.url}`;
}

async function buscar(args: string[]) {
  const { values } = parseArgs({ args, options: { 'sem-ia': { type: 'boolean' }, 'max-ia': { type: 'string' } } });
  const pref = carregarPreferencias();
  const perfil = carregarPerfil();
  const db = abrirBanco();
  const llm = values['sem-ia'] ? null : new Llm(db, pref.llm);
  const inicio = Date.now();
  try {
    const r = await executarBusca(db, criarFontes(pref, perfil, llm ?? undefined, db), perfil, pref, llm, {
      semIa: values['sem-ia'],
      maxIa: values['max-ia'] ? Number(values['max-ia']) : undefined,
      aoProgredir: (m) => console.log(m),
    });
    console.log(`\nResumo (${Math.round((Date.now() - inicio) / 1000)}s)`);
    console.log(`  ${r.coletadas} coletadas · ${r.novas} novas · ${r.duplicadas} duplicadas`);
    console.log(`  ${r.descartadasRegra} descartadas pelos filtros · ${r.golpes} possíveis golpes`);
    console.log(`  ${r.avaliadasIa} avaliadas com IA · ${r.aguardandoIa} na fila para a próxima rodada`);
    for (const e of r.errosFontes) console.log(`! ${e}`);
    const melhores = listarVagas(db, { ids: r.idsAvaliadas, decisoes: ['aplicar', 'revisar'], limite: 20 });
    if (melhores.length) {
      console.log('\nMelhores vagas desta rodada\n');
      for (const v of melhores) console.log(mostrar(v) + '\n');
    }
  } finally {
    llm?.encerrar();
  }
}

function vagas() {
  const db = abrirBanco();
  const lista = listarVagas(db, { decisoes: ['aplicar', 'revisar'], limite: 30 });
  if (!lista.length) console.log('Nenhuma vaga avaliada ainda. Rode: npm run buscar');
  for (const v of lista) console.log(mostrar(v) + '\n');
}

const [cmd, ...resto] = process.argv.slice(2);
if (cmd === 'buscar') await buscar(resto);
else if (cmd === 'vagas') vagas();
else console.log('Uso: node src/main.ts buscar [--sem-ia] | vagas');
