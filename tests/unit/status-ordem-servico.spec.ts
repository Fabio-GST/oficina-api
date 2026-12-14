import { test } from '@japa/runner'
import {
  StatusOrdemServico,
  StatusOS,
} from '#modulos/ordens-servico/entities/objetos-de-valor/status-ordem-servico'

test.group('StatusOrdemServico (máquina de estados)', () => {
  test('o status inicial é RECEBIDA', ({ assert }) => {
    assert.equal(StatusOrdemServico.inicial().valor, StatusOS.RECEBIDA)
  })

  test('permite a transição prevista', ({ assert }) => {
    const status = StatusOrdemServico.inicial().transitarPara(StatusOS.EM_DIAGNOSTICO)
    assert.equal(status.valor, StatusOS.EM_DIAGNOSTICO)
  })

  test('rejeita transição não prevista', ({ assert }) => {
    assert.throws(() => StatusOrdemServico.inicial().transitarPara(StatusOS.ENTREGUE))
  })

  test('percorre todo o ciclo de vida até ENTREGUE', ({ assert }) => {
    let status = StatusOrdemServico.inicial()
    const fluxo = [
      StatusOS.EM_DIAGNOSTICO,
      StatusOS.AGUARDANDO_APROVACAO,
      StatusOS.AGUARDANDO_PAGAMENTO,
      StatusOS.EM_EXECUCAO,
      StatusOS.FINALIZADA,
      StatusOS.ENTREGUE,
    ]
    for (const proximo of fluxo) {
      status = status.transitarPara(proximo)
    }
    assert.equal(status.valor, StatusOS.ENTREGUE)
  })

  test('ENTREGUE é estado final (sem transições)', ({ assert }) => {
    const status = StatusOrdemServico.criar(StatusOS.ENTREGUE)
    assert.isFalse(status.podeTransitarPara(StatusOS.FINALIZADA))
  })

  test('CANCELADA é alcançável até o pagamento e é estado final', ({ assert }) => {
    for (const status of [
      StatusOS.RECEBIDA,
      StatusOS.EM_DIAGNOSTICO,
      StatusOS.AGUARDANDO_APROVACAO,
      StatusOS.AGUARDANDO_PAGAMENTO,
    ]) {
      assert.isTrue(StatusOrdemServico.criar(status).podeTransitarPara(StatusOS.CANCELADA))
    }
    for (const status of [StatusOS.EM_EXECUCAO, StatusOS.FINALIZADA, StatusOS.ENTREGUE]) {
      assert.isFalse(StatusOrdemServico.criar(status).podeTransitarPara(StatusOS.CANCELADA))
    }
    assert.isFalse(
      StatusOrdemServico.criar(StatusOS.CANCELADA).podeTransitarPara(StatusOS.RECEBIDA)
    )
  })

  test('prioridade na fila: pagamento antes de aprovação; terminais ficam fora', ({ assert }) => {
    assert.equal(StatusOrdemServico.prioridadeNaFila(StatusOS.EM_EXECUCAO), 0)
    assert.equal(StatusOrdemServico.prioridadeNaFila(StatusOS.AGUARDANDO_PAGAMENTO), 1)
    assert.isNull(StatusOrdemServico.prioridadeNaFila(StatusOS.CANCELADA))
  })
})
