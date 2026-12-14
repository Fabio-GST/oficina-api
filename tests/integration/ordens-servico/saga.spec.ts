import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { errosDeContrato } from '#tests/helpers/contrato'
import { capturarErro } from '#tests/helpers/erros'
import {
  abrirOrdem,
  comandosPublicados,
  evento,
  ITENS,
  mensagensPublicadas,
  ordemDa,
  passos,
  prepararSaga,
  publicada,
  receber,
  relogio,
  responder,
  sagaDa,
} from '#tests/helpers/saga'
import { RecursoNaoEncontrado, RegraDeNegocioViolada } from '#shared/entities/erros'
import { StatusOS } from '#modulos/ordens-servico/entities/objetos-de-valor/status-ordem-servico'
import { EstadoDaSaga, PRAZOS_PADRAO } from '#modulos/ordens-servico/entities/saga/saga-da-ordem'
import {
  CancelarOrdemServico,
  RenegociarOrdemServico,
  VerificarPrazosDaSaga,
} from '#modulos/ordens-servico/use-cases/saga/orquestrador'
import { EntregarVeiculo } from '#modulos/ordens-servico/use-cases/gerir-status'
import { CriarOrdemServico } from '#modulos/ordens-servico/use-cases/criar-ordem-servico'

const status = async (ordemId: string) => (await ordemDa(ordemId))!.status.valor

test.group('Saga da OS: caminho feliz', (group) => {
  prepararSaga(group)

  test('abrir a OS grava a Saga e publica OrdemServicoAberta e IniciarDiagnostico', async ({
    assert,
  }) => {
    const ordem = await abrirOrdem()
    const mensagens = (await mensagensPublicadas()).filter(
      (m) => m.ordemServicoId === ordem.ordemId
    )
    assert.deepEqual(
      mensagens.map((m) => m.tipo),
      ['IniciarDiagnostico', 'OrdemServicoAberta']
    )
    const iniciar = await publicada('IniciarDiagnostico')
    assert.deepEqual(iniciar.dados, {
      revisao: 1,
      prioridade: 'NORMAL',
      descricaoDoProblema: 'Barulho ao frear',
      veiculo: {
        placa: (iniciar.dados as any).veiculo.placa,
        marca: 'Fiat',
        modelo: 'Uno',
        ano: 2020,
      },
    })
    assert.equal(iniciar.sagaId, ordem.sagaId)
    assert.equal(iniciar.origem, 'os')
    assert.equal((await sagaDa(ordem.ordemId))!.estado, EstadoDaSaga.EM_ANDAMENTO)
  })

  test('do diagnóstico à finalização, com todas as mensagens no contrato', async ({ assert }) => {
    const ordem = await abrirOrdem()

    await passos.diagnosticar(ordem)
    assert.equal(await status(ordem.ordemId), StatusOS.EM_DIAGNOSTICO)
    const gerar = await publicada('GerarOrcamento')
    assert.deepEqual(gerar.dados, {
      revisao: 1,
      cliente: { id: ordem.clienteId, nome: 'Maria Silva', email: 'maria@cliente.test' },
      itens: ITENS,
    })
    assert.isDefined(gerar.causadaPor)

    const orcamentoId = await passos.orcar(ordem)
    assert.equal(await status(ordem.ordemId), StatusOS.AGUARDANDO_APROVACAO)

    const pagamentoId = await passos.aprovar(ordem, orcamentoId)
    assert.equal(await status(ordem.ordemId), StatusOS.AGUARDANDO_PAGAMENTO)
    const saga = await sagaDa(ordem.ordemId)
    assert.equal(
      saga!.dados.linkDePagamento,
      'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=1'
    )

    await passos.pagar(ordem, pagamentoId)
    const reservar = await publicada('ReservarPecasEEnfileirar')
    assert.deepEqual(reservar.dados, { prioridade: 'NORMAL', itens: ITENS })

    await passos.enfileirar(ordem)
    assert.equal(await status(ordem.ordemId), StatusOS.EM_EXECUCAO)
    await responder('ExecucaoIniciada', ordem)
    await responder('ExecucaoFinalizada', ordem, { finalizadaEm: new Date().toISOString() })
    assert.equal(await status(ordem.ordemId), StatusOS.FINALIZADA)
    assert.equal((await sagaDa(ordem.ordemId))!.estado, EstadoDaSaga.CONCLUIDA)

    const entregue = await (await app.container.make(EntregarVeiculo)).executar(ordem.ordemId)
    assert.equal(entregue.status, StatusOS.ENTREGUE)

    const mensagens = await mensagensPublicadas()
    for (const mensagem of mensagens) {
      assert.deepEqual(errosDeContrato(mensagem), [], `${mensagem.tipo} fora do contrato`)
    }
    const percorridos = mensagens
      .filter((m) => m.tipo === 'StatusDaOrdemServicoAlterado')
      .map((m) => (m.dados as any).statusAtual)
    assert.deepEqual(percorridos, [
      'EM_DIAGNOSTICO',
      'AGUARDANDO_APROVACAO',
      'AGUARDANDO_PAGAMENTO',
      'EM_EXECUCAO',
      'FINALIZADA',
      'ENTREGUE',
    ])
  })

  test('cliente sem e-mail: GerarOrcamento segue sem o campo', async ({ assert }) => {
    const ordem = await abrirOrdem(null)
    await passos.diagnosticar(ordem)
    const gerar = await publicada('GerarOrcamento')
    assert.notProperty(gerar.dados.cliente, 'email')
    assert.deepEqual(errosDeContrato(gerar), [])
  })

  test('diagnóstico concluído antes do "iniciado" (fila fora de ordem)', async ({ assert }) => {
    const ordem = await abrirOrdem()
    await responder('DiagnosticoConcluido', ordem, { revisao: 1, itens: ITENS })
    assert.equal(await status(ordem.ordemId), StatusOS.EM_DIAGNOSTICO)
    await responder('DiagnosticoIniciado', ordem, { revisao: 1 })
    assert.equal(await status(ordem.ordemId), StatusOS.EM_DIAGNOSTICO)
    assert.lengthOf((await ordemDa(ordem.ordemId))!.itens, 2)
  })

  test('mensagem repetida é descartada pelo consumidor idempotente', async ({ assert }) => {
    const ordem = await abrirOrdem()
    const mensagem = evento('DiagnosticoConcluido', ordem, { revisao: 1, itens: ITENS })
    assert.equal(await receber(mensagem), 'processada')
    assert.equal(await receber(mensagem), 'duplicada')
    assert.lengthOf(
      (await comandosPublicados(ordem.ordemId)).filter((t) => t === 'GerarOrcamento'),
      1
    )
  })

  test('evento de uma Saga desconhecida é descartado', async ({ assert }) => {
    const ordem = await abrirOrdem()
    const resultado = await receber(
      evento('DiagnosticoIniciado', { ...ordem, sagaId: randomUUID() }, { revisao: 1 })
    )
    assert.equal(resultado, 'processada')
    assert.equal(await status(ordem.ordemId), StatusOS.RECEBIDA)
  })

  test('tipo que a Saga não assina é ignorado', async ({ assert }) => {
    const ordem = await abrirOrdem()
    const mensagem = { ...evento('DiagnosticoIniciado', ordem, { revisao: 1 }), tipo: 'Outro' }
    assert.equal(await receber(mensagem), 'ignorada')
  })
})

test.group('Saga da OS: compensações', (group) => {
  prepararSaga(group)

  test('diagnóstico falhou: OS CANCELADA sem compensação', async ({ assert }) => {
    const ordem = await abrirOrdem()
    await responder('DiagnosticoFalhou', ordem, { motivo: 'Veículo não compareceu' })
    assert.equal(await status(ordem.ordemId), StatusOS.CANCELADA)
    assert.deepEqual(await comandosPublicados(ordem.ordemId), [
      'IniciarDiagnostico',
      'OrdemServicoCancelada',
    ])
    const cancelada = await publicada('OrdemServicoCancelada')
    assert.equal(cancelada.dados.motivo, 'Veículo não compareceu')
  })

  test('orçamento recusado: cancela o diagnóstico e a OS fica RECUSADA', async ({ assert }) => {
    const ordem = await abrirOrdem()
    await passos.diagnosticar(ordem)
    const orcamentoId = await passos.orcar(ordem)
    await responder('OrcamentoRecusado', ordem, { orcamentoId, motivo: 'Muito caro' })
    // Até a compensação responder, o cliente ainda vê o último status.
    assert.equal(await status(ordem.ordemId), StatusOS.AGUARDANDO_APROVACAO)
    assert.equal((await publicada('CancelarDiagnostico')).dados.motivo, 'Muito caro')

    await responder('DiagnosticoCancelado', ordem)
    assert.equal(await status(ordem.ordemId), StatusOS.RECUSADA)
    assert.equal((await sagaDa(ordem.ordemId))!.estado, EstadoDaSaga.COMPENSADA)
  })

  test('orçamento expirado: OS CANCELADA', async ({ assert }) => {
    const ordem = await abrirOrdem()
    await passos.diagnosticar(ordem)
    const orcamentoId = await passos.orcar(ordem)
    await responder('OrcamentoExpirado', ordem, { orcamentoId })
    await responder('DiagnosticoCancelado', ordem)
    assert.equal(await status(ordem.ordemId), StatusOS.CANCELADA)
  })

  test('pagamento recusado: cancela orçamento e diagnóstico, em ordem inversa', async ({
    assert,
  }) => {
    const ordem = await abrirOrdem()
    const { orcamentoId, pagamentoId } = await passos.ateAguardarPagamento(ordem)
    await responder('PagamentoRecusado', ordem, { pagamentoId, motivo: 'RECUSADO' })
    const cancelar = await publicada('CancelarOrcamento')
    assert.equal(cancelar.dados.orcamentoId, orcamentoId)
    await responder('OrcamentoCancelado', ordem, { orcamentoId })
    await responder('DiagnosticoCancelado', ordem)

    assert.equal(await status(ordem.ordemId), StatusOS.CANCELADA)
    assert.deepEqual(await comandosPublicados(ordem.ordemId), [
      'IniciarDiagnostico',
      'GerarOrcamento',
      'CancelarOrcamento',
      'CancelarDiagnostico',
      'OrdemServicoCancelada',
    ])
  })

  test('falta de peças: estorna, cancela orçamento e diagnóstico', async ({ assert }) => {
    const ordem = await abrirOrdem()
    const { orcamentoId, pagamentoId } = await passos.ateAguardarPagamento(ordem)
    await passos.pagar(ordem, pagamentoId)
    await responder('ReservaDePecasFalhou', ordem, {
      pecasIndisponiveis: [
        {
          referenciaId: ITENS[1].referenciaId,
          descricao: 'Pastilha de freio',
          solicitada: 2,
          disponivel: 0,
        },
      ],
    })
    const estornar = await publicada('EstornarPagamento')
    assert.deepEqual(estornar.dados, {
      pagamentoId,
      motivo: 'Peças indisponíveis: Pastilha de freio',
    })
    await responder('PagamentoEstornado', ordem, { pagamentoId, valorCentavos: 43980 })
    await responder('OrcamentoCancelado', ordem, { orcamentoId })
    await responder('DiagnosticoCancelado', ordem)

    assert.equal(await status(ordem.ordemId), StatusOS.CANCELADA)
    const saga = await sagaDa(ordem.ordemId)
    assert.equal(saga!.estado, EstadoDaSaga.COMPENSADA)
    assert.deepEqual(saga!.compensacoes, [])
  })

  test('estorno recusado: Saga em FALHA_NA_COMPENSACAO para ação manual', async ({ assert }) => {
    const ordem = await abrirOrdem()
    const { pagamentoId } = await passos.ateAguardarPagamento(ordem)
    await passos.pagar(ordem, pagamentoId)
    await responder('ReservaDePecasFalhou', ordem, {
      pecasIndisponiveis: [
        {
          referenciaId: ITENS[1].referenciaId,
          descricao: 'Pastilha',
          solicitada: 2,
          disponivel: 1,
        },
      ],
    })
    await responder('EstornoFalhou', ordem, { pagamentoId, motivo: 'Prazo de estorno vencido' })

    const saga = await sagaDa(ordem.ordemId)
    assert.equal(saga!.estado, EstadoDaSaga.FALHA_NA_COMPENSACAO)
    assert.match(saga!.motivo!, /Prazo de estorno vencido/)
    assert.equal(await status(ordem.ordemId), StatusOS.AGUARDANDO_PAGAMENTO)
  })

  test('pagamento que chega depois do cancelamento é estornado', async ({ assert }) => {
    const ordem = await abrirOrdem()
    const { orcamentoId, pagamentoId } = await passos.ateAguardarPagamento(ordem)
    await (await app.container.make(CancelarOrdemServico)).executar(ordem.ordemId, 'Desistiu')
    await responder('OrcamentoCancelado', ordem, { orcamentoId })
    await responder('DiagnosticoCancelado', ordem)
    assert.equal(await status(ordem.ordemId), StatusOS.CANCELADA)

    await passos.pagar(ordem, pagamentoId)
    const estornar = await publicada('EstornarPagamento')
    assert.equal(estornar.dados.pagamentoId, pagamentoId)
    // O estorno de um pagamento atrasado que falha só é registrado.
    await responder('EstornoFalhou', ordem, { pagamentoId, motivo: 'Recusado' })
    assert.equal((await sagaDa(ordem.ordemId))!.estado, EstadoDaSaga.COMPENSADA)
  })
})

test.group('Saga da OS: decisões da oficina', (group) => {
  prepararSaga(group)

  test('renegociação cancela o orçamento e pede a revisão 2', async ({ assert }) => {
    const ordem = await abrirOrdem()
    await passos.diagnosticar(ordem)
    const orcamentoId = await passos.orcar(ordem)
    await (await app.container.make(RenegociarOrdemServico)).executar(ordem.ordemId)

    assert.equal(await status(ordem.ordemId), StatusOS.EM_DIAGNOSTICO)
    assert.equal((await publicada('CancelarOrcamento')).dados.orcamentoId, orcamentoId)
    assert.equal((await publicada('IniciarDiagnostico')).dados.revisao, 2)

    // Respostas da revisão 1 que chegarem agora não mexem na OS.
    await responder('OrcamentoCancelado', ordem, { orcamentoId })
    await responder('DiagnosticoConcluido', ordem, { revisao: 1, itens: ITENS })
    await responder('DiagnosticoConcluido', ordem, { revisao: 2, itens: [ITENS[0]] })
    assert.lengthOf((await ordemDa(ordem.ordemId))!.itens, 1)
    assert.equal((await publicada('GerarOrcamento')).dados.revisao, 2)
    await passos.orcar(ordem, 2)
    assert.equal(await status(ordem.ordemId), StatusOS.AGUARDANDO_APROVACAO)
  })

  test('renegociar ou cancelar fora de hora viola regra', async ({ assert }) => {
    const ordem = await abrirOrdem()
    const renegociar = await app.container.make(RenegociarOrdemServico)
    assert.instanceOf(
      await capturarErro(() => renegociar.executar(ordem.ordemId)),
      RegraDeNegocioViolada
    )
    assert.instanceOf(
      await capturarErro(() => renegociar.executar(randomUUID())),
      RecursoNaoEncontrado
    )
    const { pagamentoId } = await passos.ateAguardarPagamento(ordem)
    await passos.pagar(ordem, pagamentoId)
    await passos.enfileirar(ordem)
    const cancelar = await app.container.make(CancelarOrdemServico)
    assert.instanceOf(
      await capturarErro(() => cancelar.executar(ordem.ordemId)),
      RegraDeNegocioViolada
    )
  })

  test('cancelamento logo após a abertura cancela o diagnóstico', async ({ assert }) => {
    const ordem = await abrirOrdem()
    await (await app.container.make(CancelarOrdemServico)).executar(ordem.ordemId)
    assert.equal((await publicada('CancelarDiagnostico')).dados.motivo, 'Cancelada pela oficina')
    await responder('DiagnosticoCancelado', ordem)
    assert.equal(await status(ordem.ordemId), StatusOS.CANCELADA)
  })

  test('abrir OS valida cliente, veículo e posse', async ({ assert }) => {
    const ordem = await abrirOrdem()
    const outra = await abrirOrdem()
    const ordemSalva = (await ordemDa(ordem.ordemId))!
    const criar = await app.container.make(CriarOrdemServico)
    assert.instanceOf(
      await capturarErro(() =>
        criar.executar({ clienteId: randomUUID(), veiculoId: ordemSalva.veiculoId })
      ),
      RecursoNaoEncontrado
    )
    assert.instanceOf(
      await capturarErro(() =>
        criar.executar({ clienteId: ordem.clienteId, veiculoId: randomUUID() })
      ),
      RecursoNaoEncontrado
    )
    const veiculoDaOutra = (await ordemDa(outra.ordemId))!.veiculoId
    assert.instanceOf(
      await capturarErro(() =>
        criar.executar({ clienteId: ordem.clienteId, veiculoId: veiculoDaOutra })
      ),
      RegraDeNegocioViolada
    )
  })
})

test.group('Saga da OS: prazos', (group) => {
  prepararSaga(group)

  test('sem resposta do diagnóstico no prazo, a OS é cancelada', async ({ assert }) => {
    const ordem = await abrirOrdem()
    const verificar = await app.container.make(VerificarPrazosDaSaga)
    assert.equal(await verificar.executar(), 0)

    relogio.avancarMinutos(PRAZOS_PADRAO.diagnosticoMinutos)
    assert.equal(await verificar.executar(), 1)
    assert.equal(
      (await publicada('CancelarDiagnostico')).dados.motivo,
      'Sem resposta no passo DIAGNOSTICO'
    )

    await responder('DiagnosticoCancelado', ordem)
    assert.equal(await status(ordem.ordemId), StatusOS.CANCELADA)
    assert.equal(await verificar.executar(), 0)
  })

  test('reserva sem resposta: libera, estorna, cancela orçamento e diagnóstico', async ({
    assert,
  }) => {
    const ordem = await abrirOrdem()
    const { orcamentoId, pagamentoId } = await passos.ateAguardarPagamento(ordem)
    await passos.pagar(ordem, pagamentoId)
    relogio.avancarMinutos(PRAZOS_PADRAO.respostaMinutos)
    await (await app.container.make(VerificarPrazosDaSaga)).executar()

    await responder('ReservasLiberadas', ordem)
    await responder('PagamentoEstornado', ordem, { pagamentoId, valorCentavos: 43980 })
    await responder('OrcamentoCancelado', ordem, { orcamentoId })
    await responder('DiagnosticoCancelado', ordem)
    assert.equal(await status(ordem.ordemId), StatusOS.CANCELADA)
    assert.includeMembers(await comandosPublicados(ordem.ordemId), [
      'LiberarReservas',
      'EstornarPagamento',
    ])
  })

  test('compensação sem resposta é reenviada no prazo', async ({ assert }) => {
    const ordem = await abrirOrdem()
    await (await app.container.make(CancelarOrdemServico)).executar(ordem.ordemId)
    const verificar = await app.container.make(VerificarPrazosDaSaga)
    relogio.avancarMinutos(PRAZOS_PADRAO.respostaMinutos)
    assert.equal(await verificar.executar(), 1)
    assert.lengthOf(
      (await comandosPublicados(ordem.ordemId)).filter((t) => t === 'CancelarDiagnostico'),
      2
    )
  })
})
