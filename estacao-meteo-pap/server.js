const express = require('express');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ==========================================
// CONFIGURAÇÃO DO SUPABASE
// ==========================================
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_KEY;
let supabase = null;

if (supabaseUrl && supabaseKey) {
  supabase = createClient(supabaseUrl, supabaseKey);
  console.log('✅ Cliente Supabase inicializado.');
} else {
  console.warn('⚠️ Variáveis SUPABASE_URL ou SUPABASE_KEY não configuradas.');
}

// ==========================================
// ESTADO EM MEMÓRIA DO SERVIDOR
// ==========================================
let localAtivo = null; // { id, nome, descricao }
let ultimaLeitura = null;
let historicoMemoria = []; // Últimas 120 leituras em tempo real
let ultimaGravacaoMedicao = 0;
const INTERVALO_GRAVACAO_MS = 30 * 1000; // Grava medições normais no Supabase a cada 30s

let ultimoAlerta = {
  ativo: false,
  motivo: 'Normal',
  timestamp: null
};

let ultimoEnvioAlertaDB = 0;

// Definições de Limites, Cores OLED e Buzzer
let definicoes = {
  tempMax: 35,
  humMax: 80,
  mq2Max: 300,
  mq4Max: 40,
  ldrMin: 50,
  senhaAdmin: (process.env.ADMIN_PASSWORD || 'admin123').trim(),
  corFundo: '000000',
  corTexto: 'FFFFFF',
  corTemp: '00FFFF',
  corHum: '3399FF',
  corGas: 'FF9900',
  corLuz: 'FFFF00',
  corAlerta: 'FF0000',
  buzzerAtivo: true,
  musicaAlerta: 1
};

// ==========================================
// FUNÇÕES AUXILIARES SUPABASE
// ==========================================
async function inicializarLocalAtivo() {
  if (!supabase) return;
  try {
    const { data, error } = await supabase
      .from('locais')
      .select('*')
      .order('id', { ascending: true })
      .limit(1);

    if (!error && data && data.length > 0 && !localAtivo) {
      localAtivo = data[0];
      console.log(`📍 Local ativo inicial definido: ${localAtivo.nome}`);
    }
  } catch (err) {
    console.error('Erro ao inicializar local ativo:', err.message);
  }
}

async function gravarMedicaoSupabase(leitura) {
  if (!supabase) return;
  try {
    const payload = {
      local_id: localAtivo ? localAtivo.id : null,
      temperatura: leitura.temperatura,
      humidade: leitura.humidade,
      mq2: leitura.mq2,
      mq4: leitura.mq4,
      ldr: leitura.ldr
    };
    const { error } = await supabase.from('medicoes').insert([payload]);
    if (error) console.error('Erro ao gravar medição no Supabase:', error.message);
  } catch (err) {
    console.error('Exceção ao gravar medição:', err.message);
  }
}

async function registarAlertaSupabase(motivos, leitura) {
  if (!supabase) return;
  const agora = Date.now();
  if (agora - ultimoEnvioAlertaDB < 15000) return; // Evita spam de alertas iguais em 15s
  ultimoEnvioAlertaDB = agora;

  try {
    const { error } = await supabase.from('historico_alertas').insert([{
      local_id: localAtivo ? localAtivo.id : null,
      motivo: motivos.join(' | '),
      temperatura: leitura.temperatura,
      humidade: leitura.humidade,
      mq2: leitura.mq2,
      mq4: leitura.mq4,
      ldr: leitura.ldr
    }]);
    if (error) console.error('Erro ao registar alerta no Supabase:', error.message);
  } catch (err) {
    console.error('Exceção ao registar alerta:', err.message);
  }
}

function verificarAlertas(leitura) {
  const motivos = [];
  if (leitura.temperatura > definicoes.tempMax) motivos.push(`Temp. Alta (${leitura.temperatura}°C)`);
  if (leitura.humidade > definicoes.humMax) motivos.push(`Humidade Alta (${leitura.humidade}%)`);
  if (leitura.mq2 > definicoes.mq2Max) motivos.push(`Gás/Fumo MQ-2 (${leitura.mq2})`);
  if (leitura.mq4 > definicoes.mq4Max) motivos.push(`Metano MQ-4 (${leitura.mq4}%)`);
  if (leitura.ldr < definicoes.ldrMin) motivos.push(`Pouca Luz LDR (${leitura.ldr})`);

  if (motivos.length > 0) {
    ultimoAlerta = {
      ativo: true,
      motivo: motivos.join(' | '),
      timestamp: new Date().toISOString()
    };
    registarAlertaSupabase(motivos, leitura);
  } else {
    ultimoAlerta = {
      ativo: false,
      motivo: 'Normal',
      timestamp: new Date().toISOString()
    };
  }
}

// ==========================================
// ENDPOINT DO ARDUINO (POST /api/dados)
// ==========================================
app.post('/api/dados', async (req, res) => {
  const { temperatura, humidade, mq2, mq4, ldr } = req.body;

  if (temperatura === undefined || humidade === undefined) {
    return res.status(400).json({ erro: 'Dados incompletos do Arduino.' });
  }

  const leitura = {
    temperatura: Number(temperatura),
    humidade: Number(humidade),
    mq2: Number(mq2 || 0),
    mq4: Number(mq4 || 0),
    ldr: Number(ldr || 0),
    local_id: localAtivo ? localAtivo.id : null,
    local_nome: localAtivo ? localAtivo.nome : 'Sem local',
    criado_em: new Date().toISOString()
  };

  ultimaLeitura = leitura;
  historicoMemoria.push(leitura);
  if (historicoMemoria.length > 120) historicoMemoria.shift();

  verificarAlertas(leitura);

  // Grava periodicamente todas as medições no Supabase (a cada 30s)
  const agora = Date.now();
  if (agora - ultimaGravacaoMedicao >= INTERVALO_GRAVACAO_MS) {
    ultimaGravacaoMedicao = agora;
    gravarMedicaoSupabase(leitura);
  }

  // Cabeçalhos de resposta para o Arduino Uno WiFi Rev2
  const strCores = `${definicoes.corFundo},${definicoes.corTexto},${definicoes.corTemp},${definicoes.corHum},${definicoes.corGas},${definicoes.corLuz},${definicoes.corAlerta}`;
  const strBuzzer = definicoes.buzzerAtivo ? `ON:${definicoes.musicaAlerta}` : 'OFF:0';

  res.setHeader('X-Alerta', ultimoAlerta.ativo ? '1' : '0');
  res.setHeader('X-Cores', strCores);
  res.setHeader('X-Buzzer', strBuzzer);

  return res.status(200).json({
    ok: true,
    alerta: ultimoAlerta.ativo,
    local: localAtivo ? localAtivo.nome : null
  });
});

// ==========================================
// ENDPOINTS DE LOCAIS (PÁGINA INICIAL)
// ==========================================
app.get('/api/locais', async (req, res) => {
  if (!supabase) {
    return res.json({ locais: [], localAtivo });
  }
  try {
    const { data, error } = await supabase
      .from('locais')
      .select('*')
      .order('id', { ascending: true });

    if (error) throw error;
    res.json({ locais: data || [], localAtivo });
  } catch (err) {
    res.status(500).json({ erro: err.message });
  }
});

app.post('/api/locais', async (req, res) => {
  const { nome, descricao } = req.body;
  if (!nome || !nome.trim()) {
    return res.status(400).json({ erro: 'O nome do local é obrigatório.' });
  }
  if (!supabase) {
    return res.status(500).json({ erro: 'Supabase não configurado.' });
  }

  try {
    const { data, error } = await supabase
      .from('locais')
      .insert([{ nome: nome.trim(), descricao: (descricao || '').trim() }])
      .select()
      .single();

    if (error) throw error;

    // Define automaticamente o novo local como ativo
    localAtivo = data;
    res.status(201).json({ ok: true, local: data });
  } catch (err) {
    res.status(500).json({ erro: err.message });
  }
});

app.post('/api/locais/selecionar', async (req, res) => {
  const { local_id } = req.body;
  if (!supabase) {
    return res.status(500).json({ erro: 'Supabase não configurado.' });
  }

  try {
    const { data, error } = await supabase
      .from('locais')
      .select('*')
      .eq('id', local_id)
      .single();

    if (error || !data) {
      return res.status(404).json({ erro: 'Local não encontrado.' });
    }

    localAtivo = data;
    // Força a próxima leitura a gravar imediatamente no novo local
    ultimaGravacaoMedicao = 0;
    res.json({ ok: true, localAtivo });
  } catch (err) {
    res.status(500).json({ erro: err.message });
  }
});

// ==========================================
// ENDPOINTS DE MEDIÇÕES (GRÁFICOS & HISTÓRICO)
// ==========================================
app.get('/api/estado', async (req, res) => {
  const periodo = req.query.periodo || 'realtime'; // 'realtime', '1h', '24h'

  // Se pediu 1h ou 24h, ou se o servidor acabou de acordar e a memória está vazia
  if (supabase && (periodo !== 'realtime' || historicoMemoria.length === 0)) {
    try {
      let query = supabase
        .from('medicoes')
        .select('*, locais(nome)')
        .order('criado_em', { ascending: false });

      if (periodo === '1h') {
        const ha1h = new Date(Date.now() - 60 * 60 * 1000).toISOString();
        query = query.gte('criado_em', ha1h).limit(200);
      } else if (periodo === '24h') {
        const ha24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        query = query.gte('criado_em', ha24h).limit(500);
      } else {
        // Recuperação após repouso do Render (últimas 40 medições)
        query = query.limit(40);
      }

      const { data, error } = await query;
      if (!error && data && data.length > 0) {
        const formatados = data.reverse().map(m => ({
          id: m.id,
          temperatura: m.temperatura,
          humidade: m.humidade,
          mq2: m.mq2,
          mq4: m.mq4,
          ldr: m.ldr,
          local_id: m.local_id,
          local_nome: m.locais ? m.locais.nome : 'Geral',
          criado_em: m.criado_em
        }));

        if (historicoMemoria.length === 0) {
          historicoMemoria = formatados;
          if (!ultimaLeitura) {
            ultimaLeitura = formatados[formatados.length - 1];
          }
        }

        if (periodo !== 'realtime') {
          return res.json({
            ultimaLeitura,
            historico: formatados,
            alerta: ultimoAlerta,
            definicoes: { ...definicoes, senhaAdmin: undefined },
            localAtivo
          });
        }
      }
    } catch (err) {
      console.error('Erro ao carregar medições do Supabase:', err.message);
    }
  }

  res.json({
    ultimaLeitura,
    historico: historicoMemoria,
    alerta: ultimoAlerta,
    definicoes: { ...definicoes, senhaAdmin: undefined },
    localAtivo
  });
});

// Consultar histórico de medições filtrado por local
app.get('/api/medicoes', async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ erro: 'Supabase não configurado.' });
  }

  const localId = req.query.local_id;
  const limite = Number(req.query.limite) || 100;

  try {
    let query = supabase
      .from('medicoes')
      .select('*, locais(nome)')
      .order('criado_em', { ascending: false })
      .limit(limite);

    if (localId && localId !== 'todos') {
      query = query.eq('local_id', localId);
    }

    const { data, error } = await query;
    if (error) throw error;

    res.json({ medicoes: data || [] });
  } catch (err) {
    res.status(500).json({ erro: err.message });
  }
});

// ==========================================
// ENDPOINTS DE ALERTAS & DEFINIÇÕES
// ==========================================
app.get('/api/alertas', async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ erro: 'Supabase não configurado no servidor.' });
  }

  try {
    const { data, error } = await supabase
      .from('historico_alertas')
      .select('*, locais(nome)')
      .order('criado_em', { ascending: false })
      .limit(50);

    if (error) throw error;
    res.json({ alertas: data || [] });
  } catch (err) {
    res.status(500).json({ erro: err.message });
  }
});

app.post('/api/definicoes', (req, res) => {
  const { senha, ...novas } = req.body;
  if (senha !== definicoes.senhaAdmin) {
    return res.status(401).json({ erro: 'Palavra-passe de administrador incorreta.' });
  }

  definicoes = {
    ...definicoes,
    tempMax: Number(novas.tempMax ?? definicoes.tempMax),
    humMax: Number(novas.humMax ?? definicoes.humMax),
    mq2Max: Number(novas.mq2Max ?? definicoes.mq2Max),
    mq4Max: Number(novas.mq4Max ?? definicoes.mq4Max),
    ldrMin: Number(novas.ldrMin ?? definicoes.ldrMin),
    corFundo: (novas.corFundo || definicoes.corFundo).replace('#', ''),
    corTexto: (novas.corTexto || definicoes.corTexto).replace('#', ''),
    corTemp: (novas.corTemp || definicoes.corTemp).replace('#', ''),
    corHum: (novas.corHum || definicoes.corHum).replace('#', ''),
    corGas: (novas.corGas || definicoes.corGas).replace('#', ''),
    corLuz: (novas.corLuz || definicoes.corLuz).replace('#', ''),
    corAlerta: (novas.corAlerta || definicoes.corAlerta).replace('#', ''),
    buzzerAtivo: novas.buzzerAtivo !== undefined ? Boolean(novas.buzzerAtivo) : definicoes.buzzerAtivo,
    musicaAlerta: Number(novas.musicaAlerta ?? definicoes.musicaAlerta)
  };

  if (ultimaLeitura) verificarAlertas(ultimaLeitura);
  res.json({ ok: true, definicoes: { ...definicoes, senhaAdmin: undefined } });
});

app.delete('/api/alertas', async (req, res) => {
  const { senha } = req.body;
  if (senha !== definicoes.senhaAdmin) {
    return res.status(401).json({ erro: 'Palavra-passe incorreta.' });
  }
  if (!supabase) {
    return res.status(500).json({ erro: 'Supabase não configurado.' });
  }

  try {
    const { error } = await supabase
      .from('historico_alertas')
      .delete()
      .neq('id', 0);

    if (error) throw error;
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ erro: err.message });
  }
});

// ==========================================
// INICIAR SERVIDOR
// ==========================================
app.listen(PORT, async () => {
  console.log(`🚀 Servidor Estação Meteo PAP a correr na porta ${PORT}`);
  await inicializarLocalAtivo();
});
