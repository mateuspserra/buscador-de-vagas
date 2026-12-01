/** Minúsculas, sem acentos e com espaços simples. */
export function normalizar(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Remove HTML e espaços excessivos. */
export function textoPlano(html: string | null | undefined): string {
  return (html ?? '')
    .replace(/<\s*(br|\/p|\/li|\/h\d)\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

export function cortar(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

/** Remove documentos de identificação antes de enviar texto à IA. */
export function redigirDadosSensiveis(texto: string): string {
  return texto
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[CPF REMOVIDO]')
    .replace(/\b\d{1,2}\.?\d{3}\.?\d{3}-?[\dxX]\b/g, '[RG REMOVIDO]')
    .replace(/\b\d{5}-?\d{3}\b/g, '[CEP REMOVIDO]')
    .replace(/\b(cpf|rg)\s*[:nº°]*\s*[\d.\-xX\/]{6,}/gi, '$1: [REMOVIDO]');
}

/** Contém o termo como palavra (ou expressão) inteira, ignorando acentos e caixa. */
export function contemTermo(textoNormalizado: string, termo: string): boolean {
  const t = normalizar(termo);
  if (!t) return false;
  const escapado = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escapado}($|[^a-z0-9])`).test(textoNormalizado);
}
