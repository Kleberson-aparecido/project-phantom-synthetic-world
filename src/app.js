(function () {
  'use strict';
  var E = window.DesatarEngine;

  var EXAMPLES = {
    delivery: {
      before: [
        'pedido;cliente;status;valor;data',
        '101; ana souza ;pago;R$ 45,90;02/01/2027',
        '102;BRUNO LIMA;cancelado;R$ 30,00;02/01/2027',
        '103;carla mendes;pago;R$ 62,50;03/01/2027',
        '103;carla mendes;pago;R$ 62,50;03/01/2027'
      ].join('\n'),
      after: JSON.stringify([
        { pedido: '101', cliente: 'ANA SOUZA', status: 'PAGO', valor: 45.9, data: '2027-01-02' },
        { pedido: '103', cliente: 'CARLA MENDES', status: 'PAGO', valor: 62.5, data: '2027-01-03' }
      ], null, 2)
    },
    ambiguous: {
      before: 'pedido,status\n1,pago\n2,pendente\n3,pago',
      after: 'pedido,status\n1,PAGO\n2,PENDENTE\n3,PAGO'
    },
    derived: {
      before: 'produto,preco\nPizza família,50\nSuco natural,10\nCombo casal,80',
      after: JSON.stringify([
        { produto: 'Pizza família', preco: '50', preco_com_taxa: 55 },
        { produto: 'Suco natural', preco: '10', preco_com_taxa: 11 },
        { produto: 'Combo casal', preco: '80', preco_com_taxa: 88 }
      ], null, 2)
    },
    impossible: {
      before: 'pedido,cliente\n1,Ana\n2,Bruno',
      after: 'pedido,cliente\n1,Ana\n1,Bruno\n1,Ana'
    }
  };

  var beforeInput = document.getElementById('beforeInput');
  var afterInput = document.getElementById('afterInput');
  var beforeMeta = document.getElementById('beforeMeta');
  var afterMeta = document.getElementById('afterMeta');
  var resultCard = document.getElementById('resultCard');
  var statusBox = document.getElementById('statusBox');
  var solutionsBox = document.getElementById('solutionsBox');
  var verifyBox = document.getElementById('verifyBox');

  function esc(v) {
    return String(v === null || v === undefined ? '∅' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function metaFor(text, label) {
    try {
      var t = E.parseInput(text, label);
      return t.rows.length + ' linha(s) · ' + t.columns.length + ' coluna(s) · hash ' + E.tableHash(t);
    } catch (e) {
      return '⚠ ' + e.message;
    }
  }

  function refreshMeta() {
    beforeMeta.textContent = metaFor(beforeInput.value, 'Arquivo original');
    afterMeta.textContent = metaFor(afterInput.value, 'Arquivo final');
  }

  function loadExample(name) {
    var ex = EXAMPLES[name];
    if (!ex) return;
    beforeInput.value = ex.before;
    afterInput.value = ex.after;
    refreshMeta();
    resultCard.hidden = true;
  }

  document.querySelectorAll('[data-example]').forEach(function (btn) {
    btn.addEventListener('click', function () { loadExample(btn.getAttribute('data-example')); });
  });

  function bindFile(inputId, textarea) {
    document.getElementById(inputId).addEventListener('change', function (ev) {
      var file = ev.target.files[0];
      if (!file) return;
      if (file.size > 2 * 1024 * 1024) { alert('Arquivo maior que 2 MB (limite do protótipo).'); return; }
      var reader = new FileReader();
      reader.onload = function () { textarea.value = String(reader.result); refreshMeta(); };
      reader.readAsText(file);
    });
  }
  bindFile('beforeFile', beforeInput);
  bindFile('afterFile', afterInput);
  beforeInput.addEventListener('input', refreshMeta);
  afterInput.addEventListener('input', refreshMeta);

  function renderTable(table) {
    var html = '<div class="table-wrap"><table><thead><tr>' +
      table.columns.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') +
      '</tr></thead><tbody>';
    table.rows.slice(0, 50).forEach(function (r) {
      html += '<tr>' + table.columns.map(function (c) { return '<td>' + esc(r[c]) + '</td>'; }).join('') + '</tr>';
    });
    html += '</tbody></table></div>';
    if (table.rows.length > 50) html += '<p class="hint">Mostrando 50 de ' + table.rows.length + ' linhas.</p>';
    return html;
  }

  var STATUS_TEXT = {
    identical: ['ok', 'Arquivos idênticos', 'Nenhuma transformação é necessária: antes e depois já são iguais.'],
    found: ['ok', 'Sequência reconstruída', 'Uma sequência da biblioteca fechada reproduz o arquivo final exatamente.'],
    ambiguous: ['warn', 'Ambíguo: mais de um caminho reproduz o resultado', 'Todas as alternativas abaixo chegam ao mesmo arquivo. Sem registro externo, não dá para saber qual foi realmente usada — e o DESATAR não finge saber.'],
    impossible: ['bad', 'Impossível dentro da biblioteca fechada', 'Nenhuma sequência das operações declaradas, dentro dos limites, transforma o original no final. Pode ter havido edição manual fora da biblioteca, outra fonte de dados ou erro no arquivo.'],
    limit: ['warn', 'Limite de busca atingido', 'A busca parou pelo limite de estados/etapas antes de concluir. Aumente os limites ou reduza o recorte e tente de novo.']
  };

  document.getElementById('runBtn').addEventListener('click', function () {
    resultCard.hidden = false;
    solutionsBox.innerHTML = '';
    verifyBox.innerHTML = '';
    var before, after;
    try {
      before = E.parseInput(beforeInput.value, 'Arquivo original');
      after = E.parseInput(afterInput.value, 'Arquivo final');
    } catch (e) {
      statusBox.innerHTML = '<div class="status bad"><strong>Entrada inválida</strong><p>' + esc(e.message) + '</p></div>';
      return;
    }
    var maxSteps = Math.max(1, Math.min(10, parseInt(document.getElementById('maxSteps').value, 10) || 7));
    var maxNodes = Math.max(10, Math.min(50000, parseInt(document.getElementById('maxNodes').value, 10) || 4000));
    var result = E.reconstruct(before, after, { maxSteps: maxSteps, maxNodes: maxNodes });
    var st = STATUS_TEXT[result.status];
    statusBox.innerHTML = '<div class="status ' + st[0] + '"><strong>' + esc(st[1]) + '</strong><p>' + esc(st[2]) +
      '</p><p>Estados explorados: ' + result.nodesExplored + ' · tempo: ' + result.elapsedMs + ' ms · limites: ' +
      result.limits.maxSteps + ' etapas / ' + result.limits.maxNodes + ' estados.</p></div>';

    if (result.solutions.length === 0) return;

    solutionsBox.innerHTML = result.solutions.map(function (sol, idx) {
      var items = sol.ops.length === 0
        ? '<li>Nenhuma operação.</li>'
        : sol.ops.map(function (op) {
            return '<li>' + esc(E.describeOp(op)) + ' <code>custo ' + op.cost + '</code></li>';
          }).join('');
      return '<div class="solution"><h3>' + (result.solutions.length > 1 ? 'Alternativa ' + (idx + 1) : 'Sequência') +
        '</h3><p class="cost">' + sol.ops.length + ' etapa(s) · custo total ' + sol.cost + '</p><ol>' + items + '</ol></div>';
    }).join('');

    var best = result.solutions[0];
    var v = E.verify(before, after, best.ops);
    var diffHtml = v.exact
      ? '<p class="diff-ok">✓ Reprodução idêntica: reaplicar a sequência ao original gera exatamente o arquivo final (0 diferenças).</p>'
      : '<p class="diff-bad">✗ ' + v.diffs.length + ' diferença(s) na reprodução.</p>';
    verifyBox.innerHTML = '<h3>Verificação da ' + (result.solutions.length > 1 ? 'alternativa 1' : 'sequência') + '</h3>' +
      diffHtml + renderTable(v.reproduced);
    resultCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  loadExample('delivery');
})();
