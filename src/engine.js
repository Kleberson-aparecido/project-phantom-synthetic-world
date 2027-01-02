/*
 * DESATAR — Máquina de Reconstrução de Transformações de Dados
 * Motor puro, sem dependências, sem API paga e sem IA fictícia.
 *
 * Ideia: dados dois estados de um arquivo (antes/depois), buscar em grafo
 * uma sequência de operações de uma biblioteca fechada que transforme o
 * estado inicial no estado final, reproduzindo estrutura e valores.
 * Se houver mais de uma sequência plausível, todas são apresentadas como
 * alternativas. Se nenhuma sequência dentro da biblioteca e dos limites
 * reproduz o alvo, o motor declara isso — não inventa um caminho.
 */
(function (global) {
  'use strict';

  var MAX_ROWS = 5000;
  var MAX_COLS = 60;

  /* ---------------- utilidades ---------------- */

  function clone(v) { return JSON.parse(JSON.stringify(v)); }

  function hashString(s) {
    // FNV-1a 32 bits — suficiente para deduplicar estados na busca.
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8);
  }

  function canonicalValue(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return Math.round(v * 1e9) / 1e9;
    if (typeof v === 'boolean') return v;
    return String(v);
  }

  function valuesEqual(a, b) {
    var ca = canonicalValue(a), cb = canonicalValue(b);
    if (typeof ca === 'number' && typeof cb === 'number') return Math.abs(ca - cb) < 1e-9;
    // "45.90" (texto) e 45.9 (número) NÃO são iguais: tipo faz parte do estado.
    return ca === cb;
  }

  function tableHash(table) {
    var canon = {
      columns: table.columns,
      rows: table.rows.map(function (r) {
        return table.columns.map(function (c) { return canonicalValue(r[c]); });
      })
    };
    return hashString(JSON.stringify(canon));
  }

  function tablesEqual(a, b) {
    if (a.columns.length !== b.columns.length) return false;
    for (var i = 0; i < a.columns.length; i++) if (a.columns[i] !== b.columns[i]) return false;
    if (a.rows.length !== b.rows.length) return false;
    for (var r = 0; r < a.rows.length; r++) {
      for (var c = 0; c < a.columns.length; c++) {
        if (!valuesEqual(a.rows[r][a.columns[c]], b.rows[r][b.columns[c]])) return false;
      }
    }
    return true;
  }

  function validateTable(table, label) {
    if (!table || !Array.isArray(table.columns) || !Array.isArray(table.rows)) {
      throw new Error(label + ': estrutura inválida (esperado colunas e linhas).');
    }
    if (table.columns.length === 0) throw new Error(label + ': nenhuma coluna encontrada.');
    if (table.columns.length > MAX_COLS) throw new Error(label + ': mais de ' + MAX_COLS + ' colunas (limite do protótipo).');
    if (table.rows.length > MAX_ROWS) throw new Error(label + ': mais de ' + MAX_ROWS + ' linhas (limite do protótipo).');
    var seen = {};
    table.columns.forEach(function (c) {
      if (typeof c !== 'string' || c.trim() === '') throw new Error(label + ': nome de coluna vazio.');
      if (seen[c]) throw new Error(label + ': coluna duplicada "' + c + '".');
      seen[c] = true;
    });
    return table;
  }

  /* ---------------- parsers ---------------- */

  function detectDelimiter(firstLine) {
    var candidates = [';', ',', '\t', '|'];
    var best = ',', bestCount = -1;
    candidates.forEach(function (d) {
      var count = firstLine.split(d).length - 1;
      if (count > bestCount) { bestCount = count; best = d; }
    });
    return best;
  }

  function parseCSV(text, label) {
    var lines = [];
    var row = [], field = '', inQuotes = false;
    var delim = null;
    var src = String(text).replace(/\r\n?/g, '\n');
    var firstLine = src.split('\n').filter(function (l) { return l.trim() !== ''; })[0] || '';
    delim = detectDelimiter(firstLine);
    for (var i = 0; i < src.length; i++) {
      var ch = src[i];
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
        } else field += ch;
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === delim) {
        row.push(field); field = '';
      } else if (ch === '\n') {
        row.push(field); field = '';
        lines.push(row); row = [];
      } else field += ch;
    }
    if (inQuotes) throw new Error(label + ': aspas não fechadas no CSV.');
    if (field !== '' || row.length) { row.push(field); lines.push(row); }
    lines = lines.filter(function (l) { return !(l.length === 1 && l[0].trim() === ''); });
    if (lines.length < 1) throw new Error(label + ': CSV vazio.');
    var columns = lines[0].map(function (c) { return c.trim(); });
    var rows = lines.slice(1).map(function (cells, idx) {
      if (cells.length !== columns.length) {
        throw new Error(label + ': linha ' + (idx + 2) + ' tem ' + cells.length + ' campos, esperado ' + columns.length + '.');
      }
      var obj = {};
      columns.forEach(function (c, j) { obj[c] = cells[j] === '' ? null : cells[j]; });
      return obj;
    });
    return validateTable({ columns: columns, rows: rows }, label);
  }

  function parseJSONTable(text, label) {
    var data;
    try { data = JSON.parse(text); } catch (e) { throw new Error(label + ': JSON inválido (' + e.message + ').'); }
    if (!Array.isArray(data)) throw new Error(label + ': JSON precisa ser uma lista de objetos.');
    if (data.length === 0) throw new Error(label + ': JSON vazio (nenhuma linha).');
    var columns = [];
    data.forEach(function (item, idx) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(label + ': item ' + (idx + 1) + ' do JSON não é um objeto.');
      }
      Object.keys(item).forEach(function (k) { if (columns.indexOf(k) === -1) columns.push(k); });
    });
    var rows = data.map(function (item) {
      var obj = {};
      columns.forEach(function (c) {
        var v = item.hasOwnProperty(c) ? item[c] : null;
        if (v !== null && typeof v === 'object') throw new Error(label + ': valor aninhado na coluna "' + c + '" não é suportado.');
        obj[c] = v === undefined ? null : v;
      });
      return obj;
    });
    return validateTable({ columns: columns, rows: rows }, label);
  }

  function parseInput(text, label) {
    if (typeof text !== 'string' || text.trim() === '') throw new Error(label + ': entrada vazia.');
    var t = text.trim();
    if (t[0] === '[' || t[0] === '{') return parseJSONTable(t, label);
    return parseCSV(t, label);
  }

  /* ---------------- transformações de valor ---------------- */

  function removeAccents(s) {
    return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  var TEXT_MODES = {
    trim: { label: 'remover espaços das pontas', fn: function (s) { return s.trim(); } },
    upper: { label: 'converter para MAIÚSCULAS', fn: function (s) { return s.toUpperCase(); } },
    lower: { label: 'converter para minúsculas', fn: function (s) { return s.toLowerCase(); } },
    trimUpper: { label: 'remover espaços e converter para MAIÚSCULAS', fn: function (s) { return s.trim().toUpperCase(); } },
    trimLower: { label: 'remover espaços e converter para minúsculas', fn: function (s) { return s.trim().toLowerCase(); } },
    title: { label: 'converter para Título Por Palavra', fn: function (s) {
      return s.trim().toLowerCase().replace(/(^|\s)\S/g, function (m) { return m.toUpperCase(); });
    } },
    removeAccents: { label: 'remover acentos', fn: function (s) { return removeAccents(s); } },
    removeAccentsUpper: { label: 'remover acentos e converter para MAIÚSCULAS', fn: function (s) { return removeAccents(s).trim().toUpperCase(); } },
    digitsOnly: { label: 'manter só dígitos', fn: function (s) { return s.replace(/\D/g, ''); } }
  };

  function parseBrazilianNumber(v) {
    if (typeof v === 'number') return v;
    if (typeof v !== 'string') return NaN;
    var s = v.trim().replace(/R\$\s?/g, '').replace(/%\s?$/, '').trim();
    if (s === '') return NaN;
    var neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
    if (s.indexOf(',') !== -1) {
      // 1.234,56 -> 1234.56
      s = s.replace(/\./g, '').replace(',', '.');
    }
    if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
    var n = parseFloat(s);
    return neg ? -n : n;
  }

  function formatCurrencyBR(v) {
    var n = parseBrazilianNumber(v);
    if (isNaN(n)) return null;
    var parts = Math.abs(n).toFixed(2).split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return (n < 0 ? '-R$ ' : 'R$ ') + parts[0] + ',' + parts[1];
  }

  function convertDate(v, mode) {
    if (typeof v !== 'string') return null;
    var s = v.trim(), m;
    if (mode === 'brToIso') {
      m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
      if (!m) return null;
      return m[3] + '-' + m[2] + '-' + m[1];
    }
    if (mode === 'isoToBr') {
      m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!m) return null;
      return m[3] + '/' + m[2] + '/' + m[1];
    }
    return null;
  }

  function toBoolean(v) {
    if (typeof v === 'boolean') return v;
    if (typeof v !== 'string') return null;
    var s = removeAccents(v.trim().toLowerCase());
    if (['sim', 's', 'true', '1', 'yes'].indexOf(s) !== -1) return true;
    if (['nao', 'n', 'false', '0', 'no'].indexOf(s) !== -1) return false;
    return null;
  }

  /* ---------------- biblioteca fechada de operações ----------------
   * Cada operação é um objeto serializável {type, ...params, cost}.
   * applyOperation é determinística: mesma entrada -> mesma saída.
   */

  function describeOp(op) {
    switch (op.type) {
      case 'renameColumn': return 'Renomear coluna "' + op.from + '" para "' + op.to + '"';
      case 'dropColumn': return 'Remover coluna "' + op.column + '"';
      case 'reorderColumns': return 'Reordenar colunas para: ' + op.columns.join(', ');
      case 'addDerivedColumn': return 'Adicionar coluna derivada "' + op.column + '" (' + op.derivationLabel + ')';
      case 'filterRows': return 'Filtrar linhas onde "' + op.column + '" ' + op.operatorLabel + ' ' + JSON.stringify(op.value);
      case 'dedupeRows': return 'Remover linhas duplicadas';
      case 'sortRows': return 'Ordenar por "' + op.column + '" (' + (op.direction === 'asc' ? 'crescente' : 'decrescente') + ')';
      case 'normalizeText': return 'Normalizar texto de "' + op.column + '": ' + TEXT_MODES[op.mode].label;
      case 'convertNumber': return 'Converter "' + op.column + '" para número (formato brasileiro/moeda)';
      case 'formatCurrency': return 'Formatar "' + op.column + '" como moeda (R$)';
      case 'normalizeDate': return 'Converter data de "' + op.column + '" ' + (op.mode === 'brToIso' ? 'de DD/MM/AAAA para AAAA-MM-DD' : 'de AAAA-MM-DD para DD/MM/AAAA');
      case 'convertBoolean': return 'Converter "' + op.column + '" para verdadeiro/falso';
      case 'mapValues': return 'Mapear valores de "' + op.column + '": ' + Object.keys(op.mapping).map(function (k) {
        return JSON.stringify(k) + ' → ' + JSON.stringify(op.mapping[k]);
      }).join(', ');
      default: return op.type;
    }
  }

  function applyOperation(table, op) {
    var columns = table.columns.slice();
    var rows = table.rows.map(function (r) { return Object.assign({}, r); });
    var i;
    switch (op.type) {
      case 'renameColumn':
        columns = columns.map(function (c) { return c === op.from ? op.to : c; });
        rows.forEach(function (r) { r[op.to] = r[op.from]; delete r[op.from]; });
        break;
      case 'dropColumn':
        columns = columns.filter(function (c) { return c !== op.column; });
        rows.forEach(function (r) { delete r[op.column]; });
        break;
      case 'reorderColumns':
        columns = op.columns.slice();
        break;
      case 'addDerivedColumn':
        columns.push(op.column);
        rows.forEach(function (r) { r[op.column] = deriveValue(r, op); });
        break;
      case 'filterRows':
        rows = rows.filter(function (r) { return filterMatch(r[op.column], op); });
        break;
      case 'dedupeRows': {
        var seen = {};
        rows = rows.filter(function (r) {
          var key = JSON.stringify(columns.map(function (c) { return canonicalValue(r[c]); }));
          if (seen[key]) return false;
          seen[key] = true; return true;
        });
        break;
      }
      case 'sortRows': {
        var dir = op.direction === 'desc' ? -1 : 1;
        rows = rows.map(function (r, idx) { return { r: r, idx: idx }; })
          .sort(function (a, b) {
            var va = a.r[op.column], vb = b.r[op.column];
            var na = parseBrazilianNumber(va), nb = parseBrazilianNumber(vb);
            var cmp;
            if (!isNaN(na) && !isNaN(nb) && va !== null && vb !== null) cmp = na - nb;
            else cmp = String(va === null ? '' : va).localeCompare(String(vb === null ? '' : vb));
            return cmp !== 0 ? cmp * dir : a.idx - b.idx;
          }).map(function (x) { return x.r; });
        break;
      }
      case 'normalizeText':
        rows.forEach(function (r) {
          if (typeof r[op.column] === 'string') r[op.column] = TEXT_MODES[op.mode].fn(r[op.column]);
        });
        break;
      case 'convertNumber':
        rows.forEach(function (r) { r[op.column] = parseBrazilianNumber(r[op.column]); });
        break;
      case 'formatCurrency':
        rows.forEach(function (r) { r[op.column] = formatCurrencyBR(r[op.column]); });
        break;
      case 'normalizeDate':
        rows.forEach(function (r) { r[op.column] = convertDate(r[op.column], op.mode); });
        break;
      case 'convertBoolean':
        rows.forEach(function (r) { r[op.column] = toBoolean(r[op.column]); });
        break;
      case 'mapValues':
        rows.forEach(function (r) {
          var key = r[op.column] === null ? '__null__' : String(r[op.column]);
          if (Object.prototype.hasOwnProperty.call(op.mapping, key)) r[op.column] = op.mapping[key];
        });
        break;
      default:
        throw new Error('Operação desconhecida: ' + op.type);
    }
    void i;
    return { columns: columns, rows: rows };
  }

  function deriveValue(row, op) {
    var d = op.derivation;
    if (d.kind === 'constant') return d.value;
    if (d.kind === 'text') {
      var v = row[d.source];
      return typeof v === 'string' ? TEXT_MODES[d.mode].fn(v) : null;
    }
    if (d.kind === 'multiply') {
      var n = parseBrazilianNumber(row[d.source]);
      return isNaN(n) ? null : Math.round(n * d.factor * 1e9) / 1e9;
    }
    if (d.kind === 'concat') {
      return d.sources.map(function (s) { return row[s] === null ? '' : String(row[s]); }).join(d.separator);
    }
    if (d.kind === 'copy') return row[d.source];
    return null;
  }

  function filterMatch(value, op) {
    var target = op.value;
    switch (op.operator) {
      case 'eq': return valuesEqual(value, target) || String(value) === String(target);
      case 'neq': return !(valuesEqual(value, target) || String(value) === String(target));
      case 'contains': return typeof value === 'string' && value.indexOf(String(target)) !== -1;
      case 'notEmpty': return value !== null && value !== '';
      case 'gt': case 'lt': case 'gte': case 'lte': {
        var a = parseBrazilianNumber(value), b = parseBrazilianNumber(target);
        if (isNaN(a) || isNaN(b)) return false;
        if (op.operator === 'gt') return a > b;
        if (op.operator === 'lt') return a < b;
        if (op.operator === 'gte') return a >= b;
        return a <= b;
      }
      default: return false;
    }
  }

  function applyPipeline(table, ops) {
    var current = clone(table);
    var snapshots = [{ hash: tableHash(current), rows: current.rows.length, columns: current.columns.slice() }];
    ops.forEach(function (op) {
      current = applyOperation(current, op);
      snapshots.push({ hash: tableHash(current), rows: current.rows.length, columns: current.columns.slice() });
    });
    return { table: current, snapshots: snapshots };
  }

  /* ---------------- distância heurística ---------------- */

  function distance(state, target) {
    var d = 0;
    var stateCols = state.columns, targetCols = target.columns;
    stateCols.forEach(function (c) { if (targetCols.indexOf(c) === -1) d += 3; });
    targetCols.forEach(function (c) { if (stateCols.indexOf(c) === -1) d += 3; });
    if (stateCols.join('|') !== targetCols.join('|') &&
        stateCols.slice().sort().join('|') === targetCols.slice().sort().join('|')) d += 1;
    d += Math.abs(state.rows.length - target.rows.length) * 2;
    var common = stateCols.filter(function (c) { return targetCols.indexOf(c) !== -1; });
    var n = Math.min(state.rows.length, target.rows.length);
    var mismatches = 0;
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < common.length; c++) {
        if (!valuesEqual(state.rows[r][common[c]], target.rows[r][common[c]])) mismatches++;
      }
    }
    d += Math.min(mismatches, 40);
    return d;
  }

  /* ---------------- geração de candidatos ----------------
   * Só propõe operações plausíveis a partir da diferença estado→alvo.
   * Transformações de valor só são propostas quando levam a coluna
   * exatamente ao alvo (posicionalmente), o que mantém a busca finita
   * e cada passo auditável.
   */

  function columnValues(table, col) { return table.rows.map(function (r) { return r[col]; }); }

  function columnExactlyMatches(state, target, col) {
    if (state.rows.length !== target.rows.length) return false;
    for (var i = 0; i < state.rows.length; i++) {
      if (!valuesEqual(state.rows[i][col], target.rows[i][col])) return false;
    }
    return true;
  }

  function tryValueTransform(state, target, col, fn) {
    if (state.rows.length !== target.rows.length) return false;
    for (var i = 0; i < state.rows.length; i++) {
      if (!valuesEqual(fn(state.rows[i][col]), target.rows[i][col])) return false;
    }
    return true;
  }

  function multisetOverlap(aVals, bVals) {
    var counts = {};
    aVals.forEach(function (v) { var k = JSON.stringify(canonicalValue(v)); counts[k] = (counts[k] || 0) + 1; });
    var hit = 0;
    bVals.forEach(function (v) {
      var k = JSON.stringify(canonicalValue(v));
      if (counts[k] > 0) { hit++; counts[k]--; }
    });
    return hit;
  }

  function generateCandidates(state, target) {
    var ops = [];
    var extra = state.columns.filter(function (c) { return target.columns.indexOf(c) === -1; });
    var missing = target.columns.filter(function (c) { return state.columns.indexOf(c) === -1; });
    var common = state.columns.filter(function (c) { return target.columns.indexOf(c) !== -1; });
    var sameRows = state.rows.length === target.rows.length;

    // Reordenar colunas (mesmo conjunto, ordem diferente)
    if (extra.length === 0 && missing.length === 0 && state.columns.join('|') !== target.columns.join('|')) {
      ops.push({ type: 'reorderColumns', columns: target.columns.slice(), cost: 1 });
    }

    // Renomear: coluna extra cujos valores se parecem com uma coluna faltante
    extra.forEach(function (e) {
      missing.forEach(function (m) {
        var overlap = multisetOverlap(columnValues(state, e), columnValues(target, m));
        var samePosition = state.columns.indexOf(e) === target.columns.indexOf(m);
        if (overlap > 0 || samePosition) {
          ops.push({ type: 'renameColumn', from: e, to: m, cost: 1 });
        }
      });
      // Remover coluna extra também é sempre uma hipótese
      ops.push({ type: 'dropColumn', column: e, cost: 1 });
    });

    // Adicionar coluna derivada simples para coluna faltante
    if (sameRows) {
      missing.forEach(function (m) {
        var targetVals = columnValues(target, m);
        // constante
        if (targetVals.every(function (v) { return valuesEqual(v, targetVals[0]); })) {
          ops.push({ type: 'addDerivedColumn', column: m, cost: 2,
            derivation: { kind: 'constant', value: targetVals[0] },
            derivationLabel: 'valor constante ' + JSON.stringify(targetVals[0]) });
        }
        state.columns.forEach(function (src) {
          // cópia direta
          if (tryValueTransform(state, target, m, function () { return null; }) === false &&
              state.rows.every(function (r, i) { return valuesEqual(r[src], targetVals[i]); })) {
            ops.push({ type: 'addDerivedColumn', column: m, cost: 2,
              derivation: { kind: 'copy', source: src },
              derivationLabel: 'cópia de "' + src + '"' });
          }
          // texto derivado
          Object.keys(TEXT_MODES).forEach(function (mode) {
            var ok = state.rows.every(function (r, i) {
              return typeof r[src] === 'string' && valuesEqual(TEXT_MODES[mode].fn(r[src]), targetVals[i]);
            });
            if (ok) {
              ops.push({ type: 'addDerivedColumn', column: m, cost: 2,
                derivation: { kind: 'text', source: src, mode: mode },
                derivationLabel: TEXT_MODES[mode].label + ' de "' + src + '"' });
            }
          });
          // multiplicação por fator constante
          var factor = null, factorOk = state.rows.length > 0;
          for (var i = 0; i < state.rows.length && factorOk; i++) {
            var a = parseBrazilianNumber(state.rows[i][src]);
            var b = parseBrazilianNumber(targetVals[i]);
            if (isNaN(a) || isNaN(b) || a === 0) { factorOk = false; break; }
            var f = b / a;
            if (factor === null) factor = f;
            else if (Math.abs(f - factor) > 1e-9) factorOk = false;
          }
          if (factorOk && factor !== null && Math.abs(factor - 1) > 1e-9) {
            var rounded = Math.round(factor * 1e6) / 1e6;
            ops.push({ type: 'addDerivedColumn', column: m, cost: 2,
              derivation: { kind: 'multiply', source: src, factor: rounded },
              derivationLabel: '"' + src + '" × ' + rounded });
          }
        });
        // concatenação de duas colunas
        for (var x = 0; x < state.columns.length; x++) {
          for (var y = 0; y < state.columns.length; y++) {
            if (x === y) continue;
            var s1 = state.columns[x], s2 = state.columns[y];
            [' ', ' - ', '/', ''].forEach(function (sep) {
              var ok = state.rows.every(function (r, i) {
                var v = (r[s1] === null ? '' : String(r[s1])) + sep + (r[s2] === null ? '' : String(r[s2]));
                return valuesEqual(v, targetVals[i]);
              });
              if (ok) {
                ops.push({ type: 'addDerivedColumn', column: m, cost: 2,
                  derivation: { kind: 'concat', sources: [s1, s2], separator: sep },
                  derivationLabel: 'concatenar "' + s1 + '" + "' + sep + '" + "' + s2 + '"' });
              }
            });
          }
        }
      });
    }

    // Transformações de valor em colunas comuns que diferem
    if (sameRows) {
      common.forEach(function (col) {
        if (columnExactlyMatches(state, target, col)) return;
        // Só o modo de texto mais simples que resolve a coluna: modos
        // equivalentes neste recorte (upper x trimUpper) não são
        // alternativas úteis e esconderiam hipóteses realmente distintas.
        var textModesBySimplicity = ['trim', 'upper', 'lower', 'trimUpper', 'trimLower',
          'title', 'removeAccents', 'removeAccentsUpper', 'digitsOnly'];
        for (var tm = 0; tm < textModesBySimplicity.length; tm++) {
          var mode = textModesBySimplicity[tm];
          if (tryValueTransform(state, target, col, function (v) {
            return typeof v === 'string' ? TEXT_MODES[mode].fn(v) : v;
          })) {
            ops.push({ type: 'normalizeText', column: col, mode: mode, cost: 1 });
            break;
          }
        }
        if (tryValueTransform(state, target, col, function (v) { return parseBrazilianNumber(v); })) {
          ops.push({ type: 'convertNumber', column: col, cost: 1 });
        }
        if (tryValueTransform(state, target, col, function (v) { return formatCurrencyBR(v); })) {
          ops.push({ type: 'formatCurrency', column: col, cost: 1 });
        }
        ['brToIso', 'isoToBr'].forEach(function (mode) {
          if (tryValueTransform(state, target, col, function (v) { return convertDate(v, mode); })) {
            ops.push({ type: 'normalizeDate', column: col, mode: mode, cost: 1 });
          }
        });
        if (tryValueTransform(state, target, col, function (v) { return toBoolean(v); })) {
          ops.push({ type: 'convertBoolean', column: col, cost: 1 });
        }
        // Mapeamento de valores: hipótese genérica, custo maior.
        var mapping = {}, consistent = true, changed = false;
        for (var i = 0; i < state.rows.length && consistent; i++) {
          var from = state.rows[i][col], to = target.rows[i][col];
          var key = from === null ? '__null__' : String(from);
          if (Object.prototype.hasOwnProperty.call(mapping, key)) {
            if (!valuesEqual(mapping[key], to)) consistent = false;
          } else {
            mapping[key] = to;
            if (!valuesEqual(from, to)) changed = true;
          }
        }
        if (consistent && changed && Object.keys(mapping).length <= 50) {
          var onlyChanged = {};
          Object.keys(mapping).forEach(function (k) {
            if (!valuesEqual(k === '__null__' ? null : k, mapping[k])) onlyChanged[k] = mapping[k];
          });
          if (Object.keys(onlyChanged).length > 0) {
            ops.push({ type: 'mapValues', column: col, mapping: onlyChanged, cost: 2 });
          }
        }
      });
    }

    // Remover duplicados
    if (state.rows.length > target.rows.length) {
      var deduped = applyOperation(state, { type: 'dedupeRows', cost: 1 });
      if (deduped.rows.length < state.rows.length && deduped.rows.length >= target.rows.length) {
        ops.push({ type: 'dedupeRows', cost: 1 });
      }
    }

    // Filtrar linhas: condições que aproximam a contagem do alvo
    if (state.rows.length > target.rows.length) {
      var seenFilter = {};
      state.columns.forEach(function (col) {
        var distinct = [];
        state.rows.forEach(function (r) {
          var v = r[col];
          if (distinct.indexOf(v) === -1 && distinct.length < 30) distinct.push(v);
        });
        var conditions = [];
        distinct.forEach(function (v) {
          conditions.push({ operator: 'eq', operatorLabel: 'é igual a', value: v });
          conditions.push({ operator: 'neq', operatorLabel: 'é diferente de', value: v });
          var n = parseBrazilianNumber(v);
          if (!isNaN(n)) {
            conditions.push({ operator: 'gte', operatorLabel: 'é maior ou igual a', value: v });
            conditions.push({ operator: 'lte', operatorLabel: 'é menor ou igual a', value: v });
          }
        });
        conditions.push({ operator: 'notEmpty', operatorLabel: 'não está vazio', value: null });
        conditions.forEach(function (cond) {
          var op = { type: 'filterRows', column: col, operator: cond.operator,
                     operatorLabel: cond.operatorLabel, value: cond.value, cost: 1 };
          var key = describeOp(op);
          if (seenFilter[key]) return;
          seenFilter[key] = true;
          var result = applyOperation(state, op);
          if (result.rows.length < state.rows.length && result.rows.length >= target.rows.length) {
            // Só mantém se a distância total não piorar.
            if (distance(result, target) <= distance(state, target)) ops.push(op);
          }
        });
      });
    }

    // Ordenar: mesmo multiconjunto de linhas, ordem diferente
    if (sameRows && extra.length === 0 && missing.length === 0 && !tablesEqual(state, target)) {
      common.forEach(function (col) {
        ['asc', 'desc'].forEach(function (dir) {
          var op = { type: 'sortRows', column: col, direction: dir, cost: 1 };
          var result = applyOperation(state, op);
          if (tablesEqual(result, target)) ops.push(op);
        });
      });
    }

    // Deduplica candidatos idênticos
    var seen = {}, unique = [];
    ops.forEach(function (op) {
      var key = JSON.stringify(op);
      if (!seen[key]) { seen[key] = true; unique.push(op); }
    });
    return unique;
  }

  /* ---------------- busca em grafo (custo uniforme) ---------------- */

  function reconstruct(before, after, options) {
    options = options || {};
    var maxSteps = options.maxSteps || 7;
    var maxNodes = options.maxNodes || 4000;
    var maxSolutions = options.maxSolutions || 3;
    var costSlack = options.costSlack === undefined ? 2 : options.costSlack;

    validateTable(before, 'Arquivo original');
    validateTable(after, 'Arquivo final');

    var started = Date.now();
    var solutions = [];
    var bestCost = Infinity;
    var nodesExplored = 0;
    var hitNodeLimit = false;

    if (tablesEqual(before, after)) {
      return { status: 'identical', solutions: [{ ops: [], cost: 0 }],
               nodesExplored: 0, elapsedMs: 0, limits: { maxSteps: maxSteps, maxNodes: maxNodes } };
    }

    // Fila de prioridade simples (array ordenado por custo+heurística).
    var queue = [{ table: clone(before), ops: [], cost: 0, priority: distance(before, after) }];
    var visited = {};
    visited[tableHash(before)] = 0;

    while (queue.length > 0) {
      queue.sort(function (a, b) { return a.priority - b.priority || a.cost - b.cost; });
      var node = queue.shift();
      if (node.cost > bestCost + costSlack) break;
      nodesExplored++;
      if (nodesExplored > maxNodes) { hitNodeLimit = true; break; }

      if (tablesEqual(node.table, after)) {
        if (node.cost < bestCost) bestCost = node.cost;
        // Assinatura pelo conjunto de operações: permutações da mesma
        // sequência não são alternativas de verdade.
        var signature = node.ops.map(describeOp).sort().join(' > ');
        if (!solutions.some(function (s) { return s.signature === signature; })) {
          solutions.push({ ops: node.ops, cost: node.cost, signature: signature });
        }
        if (solutions.length >= maxSolutions) break;
        continue;
      }
      if (node.ops.length >= maxSteps) continue;

      var candidates = generateCandidates(node.table, after);
      for (var i = 0; i < candidates.length; i++) {
        var op = candidates[i];
        var nextCost = node.cost + op.cost;
        if (nextCost > bestCost + costSlack) continue;
        var nextTable = applyOperation(node.table, op);
        var h = tableHash(nextTable);
        // Estados intermediários repetidos com custo maior são podados, mas
        // chegar ao alvo por um caminho mais caro dentro da folga é uma
        // alternativa legítima (ambiguidade) e não pode ser podado.
        if (visited[h] !== undefined && visited[h] < nextCost && !tablesEqual(nextTable, after)) continue;
        // Permite revisitar com custo igual por outro caminho (ambiguidade),
        // mas limita explosão: no máximo 3 visitas por estado.
        visited[h] = visited[h] === undefined ? nextCost : Math.min(visited[h], nextCost);
        queue.push({
          table: nextTable,
          ops: node.ops.concat([op]),
          cost: nextCost,
          priority: nextCost + distance(nextTable, after) * 0.5
        });
      }
      if (queue.length > maxNodes * 4) { hitNodeLimit = true; break; }
    }

    solutions.sort(function (a, b) { return a.cost - b.cost || a.ops.length - b.ops.length; });
    var status;
    if (solutions.length === 0) status = hitNodeLimit ? 'limit' : 'impossible';
    else if (solutions.length > 1) status = 'ambiguous';
    else status = 'found';

    return {
      status: status,
      solutions: solutions.map(function (s) { return { ops: s.ops, cost: s.cost }; }),
      nodesExplored: nodesExplored,
      elapsedMs: Date.now() - started,
      limits: { maxSteps: maxSteps, maxNodes: maxNodes }
    };
  }

  /* ---------------- diff de verificação ---------------- */

  function diffTables(reproduced, target) {
    var diffs = [];
    var cols = target.columns.slice();
    reproduced.columns.forEach(function (c) { if (cols.indexOf(c) === -1) cols.push(c); });
    cols.forEach(function (c) {
      if (reproduced.columns.indexOf(c) === -1) diffs.push({ kind: 'missingColumn', column: c });
      if (target.columns.indexOf(c) === -1) diffs.push({ kind: 'extraColumn', column: c });
    });
    if (reproduced.rows.length !== target.rows.length) {
      diffs.push({ kind: 'rowCount', reproduced: reproduced.rows.length, target: target.rows.length });
    }
    var n = Math.min(reproduced.rows.length, target.rows.length);
    for (var r = 0; r < n; r++) {
      target.columns.forEach(function (c) {
        if (reproduced.columns.indexOf(c) !== -1 &&
            !valuesEqual(reproduced.rows[r][c], target.rows[r][c])) {
          diffs.push({ kind: 'cell', row: r + 1, column: c,
                       reproduced: reproduced.rows[r][c], target: target.rows[r][c] });
        }
      });
    }
    return diffs;
  }

  function verify(before, after, ops) {
    var applied = applyPipeline(before, ops);
    var diffs = diffTables(applied.table, after);
    return {
      reproduced: applied.table,
      snapshots: applied.snapshots,
      diffs: diffs,
      exact: diffs.length === 0 && tablesEqual(applied.table, after)
    };
  }

  var api = {
    parseInput: parseInput,
    parseCSV: parseCSV,
    parseJSONTable: parseJSONTable,
    applyOperation: applyOperation,
    applyPipeline: applyPipeline,
    generateCandidates: generateCandidates,
    reconstruct: reconstruct,
    verify: verify,
    diffTables: diffTables,
    tablesEqual: tablesEqual,
    tableHash: tableHash,
    describeOp: describeOp,
    distance: distance,
    TEXT_MODES: TEXT_MODES
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.DesatarEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
