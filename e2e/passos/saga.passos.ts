import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as esperar } from 'node:timers/promises'
import { Given, Then, When, type DataTable } from '@cucumber/cucumber'
import {
  aguardar,
  compose,
  espia,
  mensagensNaFila,
  reentregar,
  SEGREDO_DA_SIMULACAO,
  URLS,
} from '../suporte/ambiente.js'
import { cpfAleatorio, placaAleatoria, type MundoDaSaga } from '../suporte/mundo.js'

const COMPENSACOES = new Set([
  'CancelarDiagnostico',
  'CancelarOrcamento',
  'EstornarPagamento',
  'LiberarReservas',
])

/** Sufixo que separa o catálogo de cada cenário (o ambiente é compartilhado). */
const unico = () => randomUUID().slice(0, 8)

// ---------------------------------------------------------------------------
// Contexto
// ---------------------------------------------------------------------------

Given('que o atendente está autenticado', function (this: MundoDaSaga) {
  this.autenticar()
})

Given(
  'que o Execução oferece o serviço {string} por R$ {int}',
  async function (this: MundoDaSaga, nome: string, preco: number) {
    const servico = await this.execucao.exigir('POST', '/services', {
      nome: `${nome} ${unico()}`,
      descricao: 'Cadastrado pelo cenário BDD',
      preco,
      tempoEstimadoMinutos: 30,
    })
    this.catalogo.set(nome, { tipo: 'SERVICO', id: servico.id, preco })
  }
)

Given(
  /^que o estoque tem a peça "([^"]+)" por R\$ (\d+) com (\d+) unidades?$/,
  async function (this: MundoDaSaga, nome: string, preco: string, quantidade: string) {
    const peca = await this.execucao.exigir('POST', '/parts', {
      nome: `${nome} ${unico()}`,
      descricao: 'Cadastrada pelo cenário BDD',
      preco: Number(preco),
      quantidadeEstoque: Number(quantidade),
      estoqueMinimo: 0,
    })
    this.catalogo.set(nome, { tipo: 'PECA', id: peca.id, preco: Number(preco) })
  }
)

Given('uma OS aberta para um novo cliente', async function (this: MundoDaSaga) {
  const cliente = await this.os.exigir('POST', '/customers', {
    nome: 'Cliente do cenário BDD',
    documento: cpfAleatorio(),
    email: 'cliente.bdd@exemplo.com',
  })
  const veiculo = await this.os.exigir('POST', '/vehicles', {
    clienteId: cliente.id,
    placa: placaAleatoria(),
    marca: 'Fiat',
    modelo: 'Argo',
    ano: 2022,
  })
  const ordem = await this.os.exigir('POST', '/work-orders', {
    clienteId: cliente.id,
    veiculoId: veiculo.id,
    descricaoDoProblema: 'Revisão pedida pelo cenário BDD',
    prioridade: 'NORMAL',
  })
  this.ordemId = ordem.id
})

// ---------------------------------------------------------------------------
// Diagnóstico (Execução Service)
// ---------------------------------------------------------------------------

When(
  'o mecânico conclui o diagnóstico com os itens:',
  async function (this: MundoDaSaga, tabela: DataTable) {
    const caminho = `/work-orders/${this.ordemId}/diagnosis`
    // O diagnóstico nasce no Execução quando chega o IniciarDiagnostico.
    await aguardar('o Execução receber o IniciarDiagnostico', async () => {
      const resposta = await this.execucao.chamar('GET', caminho)
      return resposta.status === 200
    })
    await this.execucao.exigir('POST', `${caminho}/start`)
    for (const linha of tabela.hashes()) {
      const item = this.item(linha.item)
      await this.execucao.exigir('POST', `${caminho}/items`, {
        tipo: item.tipo,
        referenciaId: item.id,
        quantidade: Number(linha.quantidade),
      })
    }
    await this.execucao.exigir('POST', `${caminho}/completion`, {})
  }
)

Then('o diagnóstico fica {string} no Execução', async function (this: MundoDaSaga, status: string) {
  await aguardar(`o diagnóstico ficar ${status}`, async () => {
    const diagnostico = await this.execucao.exigir('GET', `/work-orders/${this.ordemId}/diagnosis`)
    assert.equal(diagnostico.status, status)
    return true
  })
})

// ---------------------------------------------------------------------------
// Orçamento e pagamento (Billing Service)
// ---------------------------------------------------------------------------

Then('o Billing gera o orçamento de R$ {int}', async function (this: MundoDaSaga, total: number) {
  this.orcamentoId = await aguardar(
    'o orçamento chegar à OS',
    async () => (await this.ordem()).saga?.orcamentoId as string | undefined,
    90_000
  )
  const orcamento = await this.billing.exigir('GET', `/budgets/${this.orcamentoId}`)
  assert.equal(orcamento.totalCentavos, total * 100)
  assert.equal(orcamento.status, 'AGUARDANDO_APROVACAO')
})

When('o cliente aprova o orçamento', async function (this: MundoDaSaga) {
  const aprovado = await this.billing.exigir('POST', `/budgets/${this.orcamentoId}/approval`)
  this.pagamentoId = aprovado.cobranca.pagamentoId
})

When('o cliente recusa o orçamento', async function (this: MundoDaSaga) {
  await this.billing.exigir('POST', `/budgets/${this.orcamentoId}/refusal`, {
    motivo: 'Cliente vai pensar melhor',
  })
})

When('o Mercado Pago confirma o pagamento', async function (this: MundoDaSaga) {
  // Sem token do Mercado Pago, o Billing usa o gateway simulado: esta rota faz
  // o papel do webhook de pagamento aprovado.
  await this.billing.exigir(
    'POST',
    '/webhooks/mercado-pago/simulation',
    { pagamentoId: this.pagamentoId, situacao: 'APROVADO' },
    { 'x-simulacao-segredo': SEGREDO_DA_SIMULACAO }
  )
})

Then('o pagamento fica {string} no Billing', async function (this: MundoDaSaga, status: string) {
  await aguardar(`o pagamento ficar ${status}`, async () => {
    const pagamento = await this.billing.exigir('GET', `/payments/${this.pagamentoId}`)
    assert.equal(pagamento.status, status)
    return true
  })
})

// ---------------------------------------------------------------------------
// Fila e execução (Execução Service)
// ---------------------------------------------------------------------------

Then('a OS entra na fila de execução', async function (this: MundoDaSaga) {
  await aguardar('a OS entrar na fila', async () => {
    const execucao = await this.execucao.exigir('GET', `/work-orders/${this.ordemId}/execution`)
    assert.equal(execucao.status, 'NA_FILA')
    assert.equal((await this.ordem()).status, 'EM_EXECUCAO')
    return true
  })
})

Then(
  /^(\d+|nenhuma) unidades? de "([^"]+)" fica(?:m)? reservadas? no estoque$/,
  async function (this: MundoDaSaga, quantidade: string, nome: string) {
    const esperado = quantidade === 'nenhuma' ? 0 : Number(quantidade)
    const peca = await this.execucao.exigir('GET', `/parts/${this.item(nome).id}`)
    assert.equal(peca.quantidadeReservada, esperado)
  }
)

When('o mecânico executa o serviço', async function (this: MundoDaSaga) {
  const caminho = `/work-orders/${this.ordemId}/execution`
  await this.execucao.exigir('POST', `${caminho}/start`)
  await this.execucao.exigir('POST', `${caminho}/completion`)
})

Then('o Execução responde {string}', async function (this: MundoDaSaga, tipo: string) {
  await aguardar(
    `o Execução publicar ${tipo}`,
    async () => espia.daOrdem(this.ordemId, tipo).length > 0
  )
})

// ---------------------------------------------------------------------------
// OS e Saga (OS Service)
// ---------------------------------------------------------------------------

Then('a OS fica {string}', async function (this: MundoDaSaga, status: string) {
  await aguardar(`a OS ficar ${status}`, async () => {
    assert.equal((await this.ordem()).status, status)
    return true
  })
})

Then(
  'a OS fica {string} e a Saga {string}',
  async function (this: MundoDaSaga, status: string, estado: string) {
    await aguardar(`a OS ficar ${status} com a Saga ${estado}`, async () => {
      const ordem = await this.ordem()
      assert.equal(ordem.status, status)
      assert.equal(ordem.saga.estado, estado)
      return true
    })
  }
)

When('o atendente entrega o veículo', async function (this: MundoDaSaga) {
  await this.os.exigir('POST', `/work-orders/${this.ordemId}/delivery`)
})

Then(
  'a Saga envia as compensações nesta ordem:',
  async function (this: MundoDaSaga, tabela: DataTable) {
    const esperadas = tabela.raw().map(([tipo]) => tipo)
    const enviadas = () =>
      espia
        .daOrdem(this.ordemId)
        .filter((m) => COMPENSACOES.has(m.tipo))
        .map((m) => m.tipo)
    await aguardar(
      `as compensações ${esperadas.join(', ')}`,
      async () => {
        assert.deepEqual(enviadas(), esperadas)
        return true
      },
      90_000
    )
  }
)

Then(
  'a OS termina {string} com a Saga compensada',
  async function (this: MundoDaSaga, status: string) {
    await aguardar(`a OS terminar ${status}`, async () => {
      const ordem = await this.ordem()
      assert.equal(ordem.saga.estado, 'COMPENSADA')
      assert.equal(ordem.status, status)
      assert.deepEqual(ordem.saga.compensacoesPendentes, [])
      return true
    })
  }
)

// ---------------------------------------------------------------------------
// Resiliência
// ---------------------------------------------------------------------------

When('a mensagem {string} é entregue de novo', async function (this: MundoDaSaga, tipo: string) {
  const [original] = espia.daOrdem(this.ordemId, tipo)
  assert.ok(original, `${tipo} não passou pelo barramento`)
  await reentregar(original)
  // A espiã também recebe a cópia: só segue quando ela atravessou o tópico.
  await aguardar(
    `a cópia de ${tipo} atravessar o tópico`,
    async () => espia.daOrdem(this.ordemId, tipo).filter((m) => m.id === original.id).length >= 2
  )
  // Tempo para o OS Service consumir a cópia antes de conferir o efeito.
  await esperar(5_000)
})

Then('a OS recebe um único {string}', async function (this: MundoDaSaga, tipo: string) {
  assert.equal(espia.daOrdem(this.ordemId, tipo).length, 1)
})

Then(
  'a OS continua {string} na revisão {int}',
  async function (this: MundoDaSaga, status: string, revisao: number) {
    const ordem = await this.ordem()
    assert.equal(ordem.status, status)
    assert.equal(ordem.saga.revisao, revisao)
    assert.equal(ordem.saga.estado, 'EM_ANDAMENTO')
  }
)

Then('a OS continua {string}', async function (this: MundoDaSaga, status: string) {
  assert.equal((await this.ordem()).status, status)
})

Given('que o Billing Service está fora do ar', function (this: MundoDaSaga) {
  compose('stop', 'billing')
  this.billingParado = true
})

Then(
  'o pedido {string} fica esperando na fila do Billing',
  async function (this: MundoDaSaga, tipo: string) {
    await aguardar(
      `o OS Service publicar ${tipo}`,
      async () => espia.daOrdem(this.ordemId, tipo).length > 0
    )
    await aguardar('a mensagem chegar à fila do Billing', async () => {
      return (await mensagensNaFila('oficina-billing-local')) > 0
    })
  }
)

When('o Billing Service volta', async function (this: MundoDaSaga) {
  compose('start', 'billing')
  this.billingParado = false
  const saude = `${new URL(URLS.billing).origin}/health/ready`
  await aguardar('o Billing voltar', async () => (await fetch(saude)).ok, 120_000)
})
