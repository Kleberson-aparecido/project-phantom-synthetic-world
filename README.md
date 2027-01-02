# DESATAR — Máquina de Reconstrução de Transformações de Dados

> Terceiro dos 10 PROJECT 2027 reconstruídos. Substitui localmente o antigo
> `project-phantom-synthetic-world` (demo superficial descartada; backup em
> `../_backup-phantom-original-2027-01-02/`).

## O problema

Alguém editou uma planilha/exportação manualmente e ninguém sabe o que foi
feito: linhas sumiram, valores mudaram de formato, colunas foram renomeadas.
Sem registro, a única pista são os dois estados do arquivo — **antes** e
**depois**.

O DESATAR recebe os dois estados e procura uma sequência de operações que
transforme o original no final, reproduzindo estrutura e valores célula a
célula. Se mais de uma sequência plausível chega ao mesmo resultado, todas são
apresentadas como **alternativas**. Se nenhuma sequência dentro da biblioteca
e dos limites reproduz o alvo, o motor declara **impossível** — não inventa
um caminho.

## Projetos parecidos e a diferença honesta

| Ferramenta | O que faz | Diferença do DESATAR |
|---|---|---|
| **OpenLineage** | Padrão de coleta de linhagem de pipelines instrumentados | Registra transformações *conhecidas*; não reconstrói edições manuais sem registro |
| **DataHub** | Catálogo de dados com linhagem e dependências | Mostra de onde o dado veio em sistemas conectados; não infere operações entre dois arquivos isolados |
| **dbt** | Transforma dados com modelos SQL versionados | A transformação é declarada pelo autor; aqui ela é *desconhecida* e precisa ser inferida |
| **Versionamento de dados (DVC, lakeFS)** | Guarda versões e diffs de arquivos | Mostra *que* mudou; não propõe a sequência de operações que explica a mudança |

**Originalidade:** investigação preliminar de anterioridade (não é busca
patentária exaustiva e não há promessa de novidade absoluta). O mecanismo
específico é: busca em grafo com custo sobre uma **biblioteca fechada e
auditável** de operações tabulares, candidatos gerados a partir da diferença
estado→alvo, coleta de **alternativas ambíguas** dentro de uma folga de custo
e **verificação por reaplicação** com diff final.

## Como funciona

1. **Parsers** — CSV (vírgula, ponto e vírgula, tab ou `|`, com aspas) e JSON
   (lista de objetos). Entradas inválidas são rejeitadas com erro claro.
2. **Estados com hash** — cada tabela intermediária vira um nó identificado
   por hash FNV-1a do conteúdo canônico (colunas, ordem, valores e tipos).
3. **Biblioteca fechada de operações** — renomear, remover e reordenar
   colunas; filtrar linhas (igual, diferente, contém, vazio, comparações
   numéricas); remover duplicados; ordenar; normalizar texto (espaços,
   maiúsculas/minúsculas, título, acentos, só dígitos); converter número
   brasileiro/moeda (`R$ 1.234,56` → `1234.56`) e formatar moeda; converter
   datas `DD/MM/AAAA` ⇄ `AAAA-MM-DD`; converter sim/não para
   verdadeiro/falso; mapear valores; adicionar coluna derivada simples
   (constante, cópia, texto derivado, multiplicação por fator, concatenação).
4. **Candidatos pela diferença** — transformações de valor só são propostas
   quando levam a coluna exatamente ao alvo; filtros só quando aproximam a
   contagem sem piorar a distância. Isso mantém a busca finita e cada passo
   explicável em português.
5. **Busca com custo** — custo uniforme guiado por distância heurística
   (colunas a mais/faltando, diferença de linhas, células divergentes), com
   limites configuráveis de etapas (padrão 7) e estados explorados (padrão
   4.000). Mapeamento genérico de valores custa mais que normalização, então
   a explicação mais simples aparece primeiro — sem esconder a alternativa.
6. **Verificação** — a sequência é reaplicada ao arquivo original e comparada
   célula a célula com o alvo; o diff final precisa ser zero.

## Como rodar

Sem dependências e sem build:

```bash
# opção 1: abrir direto no navegador
xdg-open index.html        # ou clique duas vezes no arquivo

# opção 2: servidor local simples
python3 -m http.server 8000
# depois acesse http://localhost:8000
```

Exemplos prontos na tela: pipeline de delivery (filtro + duplicado +
conversões de texto/moeda/data), caso ambíguo, coluna derivada com taxa e
caso impossível. Também dá para colar/editar CSV/JSON ou importar arquivo
(até 2 MB).

## Testes

```bash
npm test
# ou
node --test tests/engine.test.js
```

12 testes cobrindo: parsers CSV/JSON, entrada inválida, reconstrução simples
(renomear), pipeline de várias etapas de delivery, ambiguidade com
alternativas (normalizar × mapear), impossível dentro da biblioteca,
arquivos idênticos, limite de busca declarado, coluna derivada, ordenação +
remoção de coluna, hash de estado e diff de verificação.

## Arquitetura

```
index.html          interface (pt-BR, azul/roxo premium, responsiva)
styles.css          tema visual
src/engine.js       motor puro: parsers, operações, busca, verificação
src/app.js          ligação da interface com o motor (escape de HTML)
tests/engine.test.js testes automatizados (node:test)
```

O motor não conhece o DOM, não chama rede e é determinístico: mesma entrada,
mesma saída. Operações são objetos serializáveis `{type, ...params, cost}`,
então uma sequência reconstruída pode ser salva, auditada ou reaplicada em
outro arquivo do mesmo formato.

## Limites honestos

- Só reconstrói o que a **biblioteca fechada** expressa. Edição manual fora
  dela (valor digitado à mão, fórmula complexa, junção com outra tabela)
  resulta em "impossível" — que é a resposta correta, não um erro.
- Transformações de valor são inferidas posicionalmente; se linhas foram
  filtradas/ordenadas **e** valores alterados de forma inconsistente, pode
  ser preciso aumentar os limites ou recortar o problema.
- Sequências diferentes podem gerar o mesmo resultado (ambiguidade real):
  o DESATAR lista alternativas dentro da folga de custo, mas não sabe qual
  foi usada de verdade.
- Limites do protótipo: 5.000 linhas, 60 colunas, importação até 2 MB,
  busca padrão de 7 etapas / 4.000 estados. Arquivos grandes pedem recorte
  ou execução fora do navegador.
- Sem backend, login ou persistência: nada sai do navegador.

## Segurança

- Nenhum dado é enviado para servidor; tudo roda localmente.
- Conteúdo colado/importado é escapado antes de ir para a tela (sem HTML
  injetado).
- Sem chaves, segredos ou APIs pagas. Exemplos usam dados fictícios de loja.

## Roadmap

1. Operações de agrupamento/resumo (somar por categoria) e junção simples
   entre dois arquivos.
2. Exportar a sequência reconstruída como script reproduzível (JS/Python).
3. Modo lote: aplicar a sequência aprovada a vários arquivos do mesmo formato.
4. Busca com custo aprendido a partir de sequências confirmadas pelo usuário.

## Próximo da série

**BIFURCA** — Laboratório de Simulação de Correções Históricas, no
repositório `project-lingua-live-translation`.
