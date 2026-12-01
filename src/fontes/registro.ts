import type { Preferencias } from '../config.ts';
import type { Llm } from '../llm/provider.ts';
import type { Perfil } from '../perfil/perfil.ts';
import type { Fonte } from './fonte.ts';
import { FonteGupy } from './gupy.ts';
import { FonteRecrutei, FonteSolides } from './brasileiras.ts';
import { FonteLinkedin } from './linkedin.ts';
import type { DatabaseSync } from 'node:sqlite';
import { FonteCatho, FonteInfoJobs, FonteVagasCom, locaisDasPreferencias } from './portais.ts';

export const NOMES_FONTES = ['gupy', 'linkedin', 'solides', 'recrutei', 'infojobs', 'vagascom', 'catho'] as const;
export type NomeFonte = (typeof NOMES_FONTES)[number];

/** As fontes ligadas em preferencias.yaml (campo "fontes"). Fontes que leem texto livre precisam da IA. */
export function criarFontes(pref: Preferencias, perfil: Perfil, llm?: Llm, db?: DatabaseSync): Fonte[] {
  const locais = locaisDasPreferencias(pref.localizacao.cidades, pref.localizacao.estados, perfil.estado);
  const cidade = { cidade: pref.localizacao.cidades[0] ?? perfil.cidade, uf: (pref.localizacao.estados[0] ?? perfil.estado ?? null) };
  const fontes: Fonte[] = [];
  for (const nome of pref.fontes) {
    if (nome === 'gupy') fontes.push(new FonteGupy());
    else if (nome === 'solides' || nome === 'recrutei') {
      const f = nome === 'solides' ? new FonteSolides() : new FonteRecrutei();
      f.locais = locais;
      fontes.push(f);
    } else if (nome === 'linkedin') {
      const f = new FonteLinkedin();
      f.locais = locais;
      fontes.push(f);
    }
    else {
      const f = nome === 'infojobs' ? new FonteInfoJobs() : nome === 'vagascom' ? new FonteVagasCom() : new FonteCatho();
      f.locais = locais;
      fontes.push(f);
    }
  }
  return fontes;
}
