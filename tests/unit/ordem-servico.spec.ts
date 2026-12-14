import { test } from '@japa/runner'
import { Dinheiro } from '#shared/entities/objetos-de-valor/dinheiro'
import {
  OrdemServico,
  type ItemDiagnosticado,
} from '#modulos/ordens-servico/entities/ordem-servico'
import { StatusOS } from '#modulos/ordens-servico/entities/objetos-de-valor/status-ordem-servico'
import { PrioridadeOS } from '#modulos/ordens-servico/entities/objetos-de-valor/prioridade-os'
import { StatusDaOrdemAlterado } from '#modulos/ordens-servico/entities/eventos/status-da-ordem-alterado'
import { OrdemServicoAberta } from '#modulos/ordens-servico/entities/eventos/ordem-servico-aberta'

const ITENS: ItemDiagnosticado[] = [
  {
    tipo: 'SERVICO',
    referenciaId: 's1',
    descricao: 'Troca de óleo',
    precoUnitario: Dinheiro.deReais(120),
    quantidade: 1,
  },
  {
    tipo: 'PECA',
    referenciaId: 'p1',
    descricao: 'Óleo 5W30',
    precoUnitario: Dinheiro.deReais(45),
    quantidade: 4,
  },
]

function novaOrdem() {
  return OrdemServico.criar({
    clienteId: 'cliente-1',
    veiculoId: 'veiculo-1',
    descricaoDoProblema: '  Barulho na suspensão  ',
  })
}

/** Status percorridos, na ordem, pelos eventos de domínio emitidos. */
function transicoes(ordem: OrdemServico) {
  return ordem
    .extrairEventos()
    .filter((evento): evento is StatusDaOrdemAlterado => evento instanceof StatusDaOrdemAlterado)
    .map((evento) => `${evento.de}>${evento.para}`)
}

test.group('OrdemServico (agregado)', () => {
  test('nasce RECEBIDA, sem itens, e emite OrdemServicoAberta', ({ assert }) => {
    const ordem = novaOrdem()
    assert.equal(ordem.status.valor, StatusOS.RECEBIDA)
    assert.equal(ordem.prioridade, PrioridadeOS.NORMAL)
    assert.equal(ordem.descricaoDoProblema, 'Barulho na suspensão')
    assert.equal(ordem.orcamento().centavos, 0)
    assert.lengthOf(ordem.historico, 1)
    const [evento] = ordem.extrairEventos()
    assert.instanceOf(evento, OrdemServicoAberta)
  })

  test('o diagnóstico define os itens e o orçamento', ({ assert }) => {
    const ordem = novaOrdem()
    ordem.iniciarDiagnostico()
    ordem.registrarDiagnostico(ITENS)
    // 120 + (45 * 4) = 300
    assert.equal(ordem.orcamento().reais, 300)
    assert.lengthOf(ordem.itens, 2)
  })

  test('uma nova revisão do diagnóstico substitui os itens', ({ assert }) => {
    const ordem = novaOrdem()
    ordem.iniciarDiagnostico()
    ordem.registrarDiagnostico(ITENS)
    ordem.aguardarAprovacao()
    ordem.renegociar()
    ordem.registrarDiagnostico([ITENS[0]])
    assert.equal(ordem.orcamento().reais, 120)
    assert.equal(ordem.status.valor, StatusOS.EM_DIAGNOSTICO)
  })

  test('caminho feliz emite uma transição por passo, até ENTREGUE', ({ assert }) => {
    const ordem = novaOrdem()
    ordem.extrairEventos()
    ordem.iniciarDiagnostico()
    ordem.registrarDiagnostico(ITENS)
    ordem.aguardarAprovacao()
    ordem.aguardarPagamento()
    ordem.iniciarExecucao()
    ordem.finalizar()
    ordem.entregar()

    assert.deepEqual(transicoes(ordem), [
      'RECEBIDA>EM_DIAGNOSTICO',
      'EM_DIAGNOSTICO>AGUARDANDO_APROVACAO',
      'AGUARDANDO_APROVACAO>AGUARDANDO_PAGAMENTO',
      'AGUARDANDO_PAGAMENTO>EM_EXECUCAO',
      'EM_EXECUCAO>FINALIZADA',
      'FINALIZADA>ENTREGUE',
    ])
    assert.lengthOf(ordem.historico, 7)
  })

  test('recusa leva a OS para RECUSADA', ({ assert }) => {
    const ordem = novaOrdem()
    ordem.iniciarDiagnostico()
    ordem.registrarDiagnostico(ITENS)
    ordem.aguardarAprovacao()
    ordem.recusar()
    assert.equal(ordem.status.valor, StatusOS.RECUSADA)
    assert.isFalse(ordem.podeSerCancelada)
  })

  test('cancelamento só antes da execução', ({ assert }) => {
    const ordem = novaOrdem()
    ordem.iniciarDiagnostico()
    ordem.cancelar()
    assert.equal(ordem.status.valor, StatusOS.CANCELADA)

    const emExecucao = novaOrdem()
    emExecucao.iniciarDiagnostico()
    emExecucao.registrarDiagnostico(ITENS)
    emExecucao.aguardarAprovacao()
    emExecucao.aguardarPagamento()
    emExecucao.iniciarExecucao()
    assert.throws(() => emExecucao.cancelar(), /não pode ser cancelada/)
  })

  test('calcula a duração de execução após finalizar', ({ assert }) => {
    const ordem = novaOrdem()
    assert.isNull(ordem.duracaoExecucaoMinutos())
    ordem.iniciarDiagnostico()
    ordem.registrarDiagnostico(ITENS)
    ordem.aguardarAprovacao()
    ordem.aguardarPagamento()
    ordem.iniciarExecucao()
    ordem.finalizar()
    assert.isAtLeast(ordem.duracaoExecucaoMinutos()!, 0)
  })
})
