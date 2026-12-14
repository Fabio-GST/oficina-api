import { test } from '@japa/runner'
import { RegraDeNegocioViolada } from '#shared/entities/erros'
import {
  EstadoDaSaga,
  LIMITE_DE_REENVIOS,
  PassoDaSaga,
  PRAZOS_PADRAO,
  SagaDaOrdem,
  type ComandoDaSaga,
} from '#modulos/ordens-servico/entities/saga/saga-da-ordem'
import {
  CompensacaoDaSagaIniciada,
  PrazoDaSagaVencido,
  SagaEncerrada,
} from '#modulos/ordens-servico/entities/eventos/eventos-da-saga'

const INICIO = new Date('2026-12-14T12:00:00.000Z')
const minutos = (n: number) => new Date(INICIO.getTime() + n * 60_000)
const tipos = (comandos: ComandoDaSaga[]) => comandos.map((c) => c.tipo)

const ORCAMENTO = '11111111-1111-4111-8111-111111111111'
const OUTRO_ORCAMENTO = '22222222-2222-4222-8222-222222222222'
const PAGAMENTO = '33333333-3333-4333-8333-333333333333'

function iniciar() {
  return SagaDaOrdem.iniciar('os-1', INICIO).saga
}

/** Leva a Saga até o passo pedido pelo caminho feliz. */
function ate(passo: PassoDaSaga) {
  const saga = iniciar()
  if (passo === PassoDaSaga.DIAGNOSTICO) return saga
  saga.diagnosticoConcluido(1, INICIO)
  if (passo === PassoDaSaga.ORCAMENTO) return saga
  saga.orcamentoGerado(ORCAMENTO, 1, INICIO)
  if (passo === PassoDaSaga.APROVACAO) return saga
  saga.orcamentoAprovado(ORCAMENTO, INICIO)
  saga.cobrancaGerada(
    { orcamentoId: ORCAMENTO, pagamentoId: PAGAMENTO, link: 'https://mp/1' },
    INICIO
  )
  if (passo === PassoDaSaga.PAGAMENTO) return saga
  saga.pagamentoConfirmado(PAGAMENTO, INICIO)
  if (passo === PassoDaSaga.RESERVA) return saga
  saga.execucaoEnfileirada(3, INICIO)
  return saga
}

/** Responde às compensações em sequência e devolve os tipos enviados. */
function responderCompensacoes(saga: SagaDaOrdem, primeiros: ComandoDaSaga[]) {
  const enviados = tipos(primeiros)
  let pendentes = primeiros
  while (pendentes.length > 0) {
    pendentes = saga.compensacaoConcluida(pendentes[0].tipo as any, INICIO)
    enviados.push(...tipos(pendentes))
  }
  return enviados
}

test.group('SagaDaOrdem: caminho feliz', () => {
  test('inicia pedindo o diagnóstico, com prazo e compensação empilhada', ({ assert }) => {
    const { saga, comandos } = SagaDaOrdem.iniciar('os-1', INICIO)
    assert.deepEqual(comandos, [{ tipo: 'IniciarDiagnostico', dados: { revisao: 1 } }])
    assert.equal(saga.estado, EstadoDaSaga.EM_ANDAMENTO)
    assert.equal(saga.passo, PassoDaSaga.DIAGNOSTICO)
    assert.deepEqual(saga.prazoDoPasso, minutos(PRAZOS_PADRAO.diagnosticoMinutos))
    assert.deepEqual(saga.compensacoes, ['CancelarDiagnostico'])
    assert.equal(saga.historico[0].evento, 'SagaIniciada')
  })

  test('cada resposta leva ao próximo comando, até CONCLUIDA', ({ assert }) => {
    const saga = iniciar()
    assert.deepEqual(tipos(saga.diagnosticoConcluido(1, INICIO)), ['GerarOrcamento'])
    assert.deepEqual(saga.prazoDoPasso, minutos(PRAZOS_PADRAO.respostaMinutos))
    assert.deepEqual(saga.orcamentoGerado(ORCAMENTO, 1, INICIO), [])
    assert.equal(saga.passo, PassoDaSaga.APROVACAO)
    assert.isTrue(saga.orcamentoAprovado(ORCAMENTO, INICIO))
    saga.cobrancaGerada(
      { orcamentoId: ORCAMENTO, pagamentoId: PAGAMENTO, link: 'https://mp/1' },
      INICIO
    )
    assert.equal(saga.dados.linkDePagamento, 'https://mp/1')
    assert.deepEqual(tipos(saga.pagamentoConfirmado(PAGAMENTO, INICIO)), [
      'ReservarPecasEEnfileirar',
    ])
    assert.deepEqual(saga.execucaoEnfileirada(2, INICIO), [])
    assert.isNull(saga.prazoDoPasso)
    assert.isTrue(saga.reparoComecou)
    assert.isTrue(saga.execucaoFinalizada(INICIO))
    assert.equal(saga.estado, EstadoDaSaga.CONCLUIDA)
    assert.deepEqual(saga.compensacoes, [])
    assert.isUndefined(saga.desfecho)
  })

  test('respostas repetidas não repetem comandos', ({ assert }) => {
    const saga = ate(PassoDaSaga.EXECUCAO)
    assert.deepEqual(saga.diagnosticoConcluido(1, INICIO), [])
    assert.deepEqual(saga.orcamentoGerado(ORCAMENTO, 1, INICIO), [])
    assert.isFalse(saga.orcamentoAprovado(ORCAMENTO, INICIO))
    assert.deepEqual(saga.pagamentoConfirmado(PAGAMENTO, INICIO), [])
    assert.deepEqual(saga.execucaoEnfileirada(2, INICIO), [])
    assert.deepEqual(saga.diagnosticoFalhou('x', INICIO), [])
  })

  test('cobrança de outro orçamento é ignorada', ({ assert }) => {
    const saga = ate(PassoDaSaga.APROVACAO)
    saga.cobrancaGerada({ orcamentoId: OUTRO_ORCAMENTO, pagamentoId: PAGAMENTO, link: 'x' }, INICIO)
    assert.isUndefined(saga.dados.pagamentoId)
  })
})

test.group('SagaDaOrdem: falhas e compensações (ADR 0008)', () => {
  test('DiagnosticoFalhou: nada a compensar, OS CANCELADA', ({ assert }) => {
    const saga = iniciar()
    assert.deepEqual(saga.diagnosticoFalhou('  ', INICIO), [])
    assert.equal(saga.estado, EstadoDaSaga.COMPENSADA)
    assert.equal(saga.desfecho, 'CANCELADA')
    assert.equal(saga.motivo, 'Diagnóstico não realizado')
  })

  test('OrcamentoRecusado: cancela o diagnóstico, OS RECUSADA', ({ assert }) => {
    const saga = ate(PassoDaSaga.APROVACAO)
    const comandos = saga.orcamentoRecusado(ORCAMENTO, undefined, INICIO)
    assert.deepEqual(comandos, [
      { tipo: 'CancelarDiagnostico', dados: { motivo: 'Orçamento recusado pelo cliente' } },
    ])
    assert.equal(saga.estado, EstadoDaSaga.COMPENSANDO)
    assert.isUndefined(saga.desfecho)
    assert.deepEqual(saga.compensacaoConcluida('CancelarDiagnostico', INICIO), [])
    assert.equal(saga.desfecho, 'RECUSADA')
  })

  test('OrcamentoExpirado: cancela o diagnóstico, OS CANCELADA', ({ assert }) => {
    const saga = ate(PassoDaSaga.APROVACAO)
    assert.deepEqual(responderCompensacoes(saga, saga.orcamentoExpirado(ORCAMENTO, INICIO)), [
      'CancelarDiagnostico',
    ])
    assert.equal(saga.desfecho, 'CANCELADA')
  })

  test('PagamentoRecusado: cancela orçamento e diagnóstico, nessa ordem', ({ assert }) => {
    const saga = ate(PassoDaSaga.PAGAMENTO)
    const primeiros = saga.pagamentoRecusado(PAGAMENTO, 'EXPIRADO', INICIO)
    assert.deepEqual(primeiros[0].dados, {
      orcamentoId: ORCAMENTO,
      motivo: 'Pagamento não concluído (EXPIRADO)',
    })
    assert.deepEqual(responderCompensacoes(saga, primeiros), [
      'CancelarOrcamento',
      'CancelarDiagnostico',
    ])
    assert.equal(saga.desfecho, 'CANCELADA')
  })

  test('ReservaDePecasFalhou: estorna, cancela orçamento e diagnóstico', ({ assert }) => {
    const saga = ate(PassoDaSaga.RESERVA)
    const primeiros = saga.reservaFalhou(['Pastilha', 'Disco'], INICIO)
    assert.deepEqual(primeiros[0], {
      tipo: 'EstornarPagamento',
      dados: { pagamentoId: PAGAMENTO, motivo: 'Peças indisponíveis: Pastilha, Disco' },
    })
    assert.deepEqual(responderCompensacoes(saga, primeiros), [
      'EstornarPagamento',
      'CancelarOrcamento',
      'CancelarDiagnostico',
    ])
    assert.equal(saga.estado, EstadoDaSaga.COMPENSADA)
  })

  test('resposta de compensação fora de hora é ignorada', ({ assert }) => {
    const saga = ate(PassoDaSaga.PAGAMENTO)
    assert.deepEqual(saga.compensacaoConcluida('CancelarOrcamento', INICIO), [])
    saga.pagamentoRecusado(PAGAMENTO, 'RECUSADO', INICIO)
    assert.deepEqual(saga.compensacaoConcluida('CancelarDiagnostico', INICIO), [])
    assert.equal(saga.dados.aguardando, 'CancelarOrcamento')
  })

  test('falhas de outro orçamento ou pagamento são ignoradas', ({ assert }) => {
    const saga = ate(PassoDaSaga.APROVACAO)
    assert.deepEqual(saga.orcamentoRecusado(OUTRO_ORCAMENTO, 'x', INICIO), [])
    assert.deepEqual(saga.orcamentoExpirado(OUTRO_ORCAMENTO, INICIO), [])
    assert.isFalse(saga.orcamentoAprovado(OUTRO_ORCAMENTO, INICIO))
    const pagando = ate(PassoDaSaga.PAGAMENTO)
    assert.deepEqual(pagando.pagamentoRecusado(OUTRO_ORCAMENTO, 'RECUSADO', INICIO), [])
    assert.deepEqual(pagando.reservaFalhou([], INICIO), [])
    assert.isFalse(pagando.execucaoFinalizada(INICIO))
  })

  test('EstornoFalhou durante a compensação exige ação manual', ({ assert }) => {
    const saga = ate(PassoDaSaga.RESERVA)
    saga.reservaFalhou([], INICIO)
    assert.equal(saga.motivo, 'Peças indisponíveis')
    assert.isTrue(saga.falharNaCompensacao('cartão cancelado', INICIO))
    assert.equal(saga.estado, EstadoDaSaga.FALHA_NA_COMPENSACAO)
    assert.match(saga.motivo!, /falha na compensação: cartão cancelado/)
    assert.isNull(saga.prazoDoPasso)
    assert.isFalse(saga.falharNaCompensacao('de novo', INICIO))
  })

  test('motivos longos são limitados a 500 caracteres', ({ assert }) => {
    const saga = ate(PassoDaSaga.RESERVA)
    saga.reservaFalhou(
      Array.from({ length: 80 }, (_, i) => `Peça número ${i}`),
      INICIO
    )
    assert.lengthOf(saga.motivo!, 500)
    saga.falharNaCompensacao('x'.repeat(600), INICIO)
    assert.lengthOf(saga.motivo!, 500)
  })
})

test.group('SagaDaOrdem: eventos atrasados', () => {
  test('orçamento gerado depois da desistência é cancelado', ({ assert }) => {
    const saga = ate(PassoDaSaga.ORCAMENTO)
    saga.cancelar('Cliente desistiu', INICIO)
    const comandos = saga.orcamentoGerado(ORCAMENTO, 1, INICIO)
    assert.deepEqual(comandos, [
      {
        tipo: 'CancelarOrcamento',
        dados: { orcamentoId: ORCAMENTO, motivo: 'Orçamento fora da revisão vigente' },
      },
    ])
  })

  test('pagamento confirmado depois da desistência é estornado', ({ assert }) => {
    const saga = ate(PassoDaSaga.APROVACAO)
    saga.orcamentoExpirado(ORCAMENTO, INICIO)
    const comandos = saga.pagamentoConfirmado(PAGAMENTO, INICIO)
    assert.deepEqual(tipos(comandos), ['EstornarPagamento'])
  })

  test('pagamento cujo estorno já está previsto não gera outro', ({ assert }) => {
    const saga = ate(PassoDaSaga.RESERVA)
    saga.reservaFalhou([], INICIO)
    assert.deepEqual(saga.pagamentoConfirmado(PAGAMENTO, INICIO), [])
  })

  test('pagamento já estornado pelas compensações não é estornado de novo', ({ assert }) => {
    const saga = ate(PassoDaSaga.RESERVA)
    responderCompensacoes(saga, saga.reservaFalhou([], INICIO))
    assert.deepEqual(saga.pagamentoConfirmado(PAGAMENTO, INICIO), [])
  })

  test('reserva feita depois da liberação concluída é liberada de novo', ({ assert }) => {
    const saga = ate(PassoDaSaga.RESERVA)
    responderCompensacoes(saga, saga.prazoVencido(minutos(PRAZOS_PADRAO.respostaMinutos)))
    assert.deepEqual(tipos(saga.execucaoEnfileirada(1, INICIO)), ['LiberarReservas'])
  })

  test('execução enfileirada depois da desistência libera as reservas', ({ assert }) => {
    const saga = ate(PassoDaSaga.PAGAMENTO)
    saga.pagamentoRecusado(PAGAMENTO, 'RECUSADO', INICIO)
    assert.deepEqual(tipos(saga.execucaoEnfileirada(1, INICIO)), ['LiberarReservas'])
  })

  test('enfileiramento com a liberação já prevista não gera outra', ({ assert }) => {
    const saga = ate(PassoDaSaga.RESERVA)
    saga.prazoVencido(minutos(PRAZOS_PADRAO.respostaMinutos))
    assert.deepEqual(saga.execucaoEnfileirada(1, INICIO), [])
  })

  test('diagnóstico de uma revisão antiga é ignorado', ({ assert }) => {
    const saga = iniciar()
    assert.deepEqual(saga.diagnosticoConcluido(2, INICIO), [])
    assert.equal(saga.passo, PassoDaSaga.DIAGNOSTICO)
  })
})

test.group('SagaDaOrdem: decisões da oficina', () => {
  test('renegociar cancela o orçamento e pede nova revisão', ({ assert }) => {
    const saga = ate(PassoDaSaga.APROVACAO)
    const comandos = saga.renegociar(INICIO)
    assert.deepEqual(comandos, [
      {
        tipo: 'CancelarOrcamento',
        dados: { orcamentoId: ORCAMENTO, motivo: 'Orçamento renegociado' },
      },
      { tipo: 'IniciarDiagnostico', dados: { revisao: 2 } },
    ])
    assert.equal(saga.revisao, 2)
    assert.deepEqual(saga.compensacoes, ['CancelarDiagnostico'])
    assert.isUndefined(saga.dados.orcamentoId)
    // O orçamento cancelado responde e é ignorado; a nova revisão segue.
    assert.deepEqual(saga.compensacaoConcluida('CancelarOrcamento', INICIO), [])
    assert.deepEqual(tipos(saga.diagnosticoConcluido(2, INICIO)), ['GerarOrcamento'])
  })

  test('renegociar fora da aprovação viola regra', ({ assert }) => {
    assert.throws(() => iniciar().renegociar(INICIO), /renegociar/)
  })

  test('cancelar antes da execução compensa; depois, viola regra', ({ assert }) => {
    const saga = ate(PassoDaSaga.PAGAMENTO)
    assert.deepEqual(responderCompensacoes(saga, saga.cancelar('', INICIO)), [
      'CancelarOrcamento',
      'CancelarDiagnostico',
    ])
    assert.equal(saga.motivo, 'Cancelada pela oficina')

    assert.throws(() => ate(PassoDaSaga.EXECUCAO).cancelar('x', INICIO), RegraDeNegocioViolada)
    assert.throws(() => saga.cancelar('x', INICIO), RegraDeNegocioViolada)
  })
})

test.group('SagaDaOrdem: prazos', () => {
  test('antes do prazo nada acontece', ({ assert }) => {
    const saga = iniciar()
    assert.isFalse(saga.venceuEm(minutos(10)))
    assert.deepEqual(saga.prazoVencido(minutos(10)), [])
  })

  test('prazo vencido num passo compensa inclusive o passo sem resposta', ({ assert }) => {
    const saga = ate(PassoDaSaga.RESERVA)
    const vencimento = minutos(PRAZOS_PADRAO.respostaMinutos)
    assert.isTrue(saga.venceuEm(vencimento))
    const comandos = saga.prazoVencido(vencimento)
    assert.deepEqual(tipos(comandos), ['LiberarReservas'])
    assert.equal(saga.motivo, 'Sem resposta no passo RESERVA')
    assert.deepEqual(responderCompensacoes(saga, comandos), [
      'LiberarReservas',
      'EstornarPagamento',
      'CancelarOrcamento',
      'CancelarDiagnostico',
    ])
  })

  test('compensação sem resposta é reenviada e, esgotada, pede ação manual', ({ assert }) => {
    const saga = ate(PassoDaSaga.APROVACAO)
    saga.orcamentoExpirado(ORCAMENTO, INICIO)
    let agora = INICIO
    for (let i = 1; i <= LIMITE_DE_REENVIOS; i++) {
      agora = new Date(saga.prazoDoPasso!.getTime())
      assert.deepEqual(tipos(saga.prazoVencido(agora)), ['CancelarDiagnostico'])
      assert.equal(saga.dados.reenvios, i)
    }
    agora = new Date(saga.prazoDoPasso!.getTime())
    assert.deepEqual(saga.prazoVencido(agora), [])
    assert.equal(saga.estado, EstadoDaSaga.FALHA_NA_COMPENSACAO)
    assert.isFalse(saga.venceuEm(agora))
  })

  test('prazos configuráveis são respeitados', ({ assert }) => {
    const { saga } = SagaDaOrdem.iniciar('os-1', INICIO, {
      ...PRAZOS_PADRAO,
      diagnosticoMinutos: 5,
    })
    assert.deepEqual(saga.prazoDoPasso, minutos(5))
  })
})

test.group('SagaDaOrdem: eventos de domínio para a telemetria', () => {
  test('caminho feliz: só SagaEncerrada CONCLUIDA, com a duração total', ({ assert }) => {
    const saga = ate(PassoDaSaga.EXECUCAO)
    assert.deepEqual(saga.extrairEventos(), [])
    saga.execucaoFinalizada(minutos(90))
    const [evento, ...outros] = saga.extrairEventos()
    assert.lengthOf(outros, 0)
    assert.instanceOf(evento, SagaEncerrada)
    assert.equal(evento.nome, 'saga.encerrada')
    assert.include(evento as SagaEncerrada, {
      sagaId: saga.id,
      ordemServicoId: 'os-1',
      estado: EstadoDaSaga.CONCLUIDA,
      desfecho: null,
      motivo: null,
      duracaoMs: 90 * 60_000,
    })
    assert.deepEqual(evento.ocorridoEm, minutos(90))
  })

  test('falha: CompensacaoDaSagaIniciada no passo que falhou e, ao fim, SagaEncerrada COMPENSADA', ({
    assert,
  }) => {
    const saga = ate(PassoDaSaga.PAGAMENTO)
    const comandos = saga.pagamentoRecusado(PAGAMENTO, 'saldo', minutos(5))
    const [compensacao] = saga.extrairEventos()
    assert.instanceOf(compensacao, CompensacaoDaSagaIniciada)
    assert.include(compensacao as CompensacaoDaSagaIniciada, {
      nome: 'saga.compensacao-iniciada',
      passo: PassoDaSaga.PAGAMENTO,
      ordemServicoId: 'os-1',
    })
    assert.match((compensacao as CompensacaoDaSagaIniciada).motivo, /saldo/)

    responderCompensacoes(saga, comandos)
    const [encerrada] = saga.extrairEventos() as SagaEncerrada[]
    assert.equal(encerrada.estado, EstadoDaSaga.COMPENSADA)
    assert.equal(encerrada.desfecho, 'CANCELADA')
    assert.match(encerrada.motivo!, /saldo/)
  })

  test('falha na compensação também encerra a Saga', ({ assert }) => {
    const saga = ate(PassoDaSaga.RESERVA)
    saga.reservaFalhou([], INICIO)
    saga.extrairEventos()
    saga.falharNaCompensacao('cartão cancelado', minutos(1))
    const [encerrada] = saga.extrairEventos() as SagaEncerrada[]
    assert.equal(encerrada.estado, EstadoDaSaga.FALHA_NA_COMPENSACAO)
  })

  test('prazo vencido registra o passo parado e o atraso', ({ assert }) => {
    const saga = iniciar()
    saga.diagnosticoConcluido(1, INICIO)
    const vencimento = minutos(PRAZOS_PADRAO.respostaMinutos)
    assert.deepEqual(saga.prazoVencido(minutos(1)), [])
    assert.deepEqual(saga.extrairEventos(), [])

    saga.prazoVencido(new Date(vencimento.getTime() + 7000))
    const [prazo, compensacao] = saga.extrairEventos()
    assert.instanceOf(prazo, PrazoDaSagaVencido)
    assert.include(prazo as PrazoDaSagaVencido, {
      nome: 'saga.prazo-vencido',
      passo: PassoDaSaga.ORCAMENTO,
      estado: EstadoDaSaga.EM_ANDAMENTO,
      atrasoMs: 7000,
    })
    assert.instanceOf(compensacao, CompensacaoDaSagaIniciada)
  })
})
