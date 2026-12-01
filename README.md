# Buscador de vagas

Projeto pessoal para organizar a busca de emprego. Ele coleta vagas em vários sites, guarda tudo num banco SQLite, remove as repetidas, aplica filtros e dá uma nota para cada vaga conforme o perfil do candidato.

## Como funciona

1. **Coleta**: busca os cargos de interesse em Gupy, LinkedIn, InfoJobs, Vagas.com, Catho e Recrutei (`src/fontes/`).
2. **Duplicadas**: a mesma vaga aparece em vários sites com títulos e links diferentes. Cada vaga ganha uma chave feita de título, empresa e cidade normalizados (minúsculas, sem acento), e o sistema confere a chave antes de salvar (`src/triagem/regras.ts`).
3. **Filtros**: descarta vagas fora da região ou da modalidade, com palavras excluídas, de empresas bloqueadas ou com sinais de golpe.
4. **Nota**: calcula uma pré-nota por regras (cargo, palavras-chave, localização) e, se houver IA configurada, uma nota de 0 a 100 com o motivo (`src/triagem/score.ts`).
5. **Banco de dados**: tabelas separadas para vagas, avaliações e andamento, ligadas pelo código da vaga (`src/db/schema.sql`).

## Tecnologias

- Node.js 24 com TypeScript
- SQLite (`node:sqlite`)
- zod para validar configurações e respostas da IA
- node-html-parser para ler as páginas

## Como usar

```bash
npm install
cp config/perfil.exemplo.json config/perfil.json
cp config/preferencias.exemplo.yaml config/preferencias.yaml
npm run buscar -- --sem-ia   # coleta e filtra, sem IA
npm run vagas                # lista as melhores vagas
```

Os arquivos `config/perfil.json`, `config/preferencias.yaml` e a pasta `data/` ficam fora do repositório, porque guardam dados pessoais.
